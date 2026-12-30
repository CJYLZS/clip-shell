import fs from 'node:fs';
import {
  remoteEdit,
  remoteLs,
  remotePull,
  remotePush,
  remoteRead,
  remoteSearch,
  remoteWrite,
} from './ops.mjs';
import { formatOutput } from './protocol.mjs';
import {
  capture,
  clipboardGet,
  clipboardSet,
  execCommand,
  keys,
  listWindows,
  probe,
} from './runner.mjs';

const TARGET_PROPS = {
  target: {
    type: 'string',
    description: 'Target spec: hwnd:<n>, a configured profile name, or a window pattern (RustDesk id, title substring, or /regex/).',
  },
  ssh: { type: 'string', description: 'SSH target for Machine A (user@host). Overrides the profile SSH target; required when no profile/default provides one.' },
  sshPort: { type: 'integer', description: 'SSH port (default 22, or parsed from ssh user@host:port).' },
  sshIdentity: { type: 'string', description: 'Path to the SSH identity (private key) file.' },
  sshRemoteDir: { type: 'string', description: 'Remote daemon data directory (default %USERPROFILE%\\.clip-shell).' },
  sshTaskName: { type: 'string', description: 'Remote scheduled task name (default ClipShellDaemon).' },
  sshConnectTimeoutSec: { type: 'number', description: 'SSH ConnectTimeout in seconds (default 5).' },
};

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'clip-shell',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'clip_shell_windows',
    description: 'List visible Windows top-level windows (HWND, PID, processName, bounds, title) to locate a RustDesk or RDP window.',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string', description: 'Configured profile name (optional if default profile exists).' },
        filter: { type: 'string', description: 'Optional case-insensitive substring filter on title or process name.' },
      },
    },
  },
  {
    name: 'clip_shell_probe',
    description: 'Test the bidirectional clipboard bridge against the target RustDesk/RDP terminal window and return host/user/shell info.',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string', description: 'Configured profile name (optional if default profile exists).' },
        window: { type: 'string', description: 'Case-insensitive substring or /regex/ matching window title or process.' },
        hwnd: { type: 'integer', description: 'Exact window handle (HWND).' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy', 'powershell'] },
        paste: { type: 'string', enum: ['shift-insert', 'ctrl-v', 'ctrl-shift-v'] },
        timeoutSec: { type: 'number', description: 'Timeout in seconds (default 10).' },
      },
    },
  },
  {
    name: 'clip_shell_exec',
    description: 'Execute a command inside a nested RDP/RustDesk terminal using bidirectional clipboard markers (returns exact exit code and stdout/stderr). Blocks dangerous commands unless allowDangerous=true or pressEnter=false. On timeout, returns a window screenshot.',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPS,
        command: { type: 'string', description: 'Shell command to execute inside the remote terminal. Omit when base64 is provided.' },
        base64: { type: 'string', description: 'Base64-encoded UTF-8 command; used only when command is omitted (providing both is an error).' },
        cwd: { type: 'string', description: 'Remote working directory to cd into before running (supports ~ and ~/sub).' },
        rawEol: { type: 'boolean', description: 'Preserve CR/LF bytes in the command instead of normalizing to LF (default false).' },
        truncate: { type: 'string', enum: ['middle', 'tail', 'head'], description: 'Output truncation mode when maxChars formatting is applied (default middle).' },
        maxChars: { type: 'integer', description: 'When set, format output to at most this many chars using truncate mode.' },
        allowNonLinux: { type: 'boolean', description: 'Skip the Linux-only guard inside the wrapped command (default false).' },
        forceWindow: { type: 'boolean', description: 'Allow targeting a local Windows shell window (default false; local shells are blocked for Linux shells).' },
        enterDelayMs: { type: 'number', description: 'Delay in ms before pressing Enter after paste (default 50).' },
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy', 'powershell'] },
        paste: { type: 'string', enum: ['shift-insert', 'ctrl-v', 'ctrl-shift-v'] },
        timeoutSec: { type: 'number', description: 'Timeout in seconds (default 20).' },
        maxBytes: { type: 'integer', description: 'Max captured output bytes before head/tail truncation (default 48000).' },
        pressEnter: { type: 'boolean', description: 'Set false to paste without pressing Enter for human review.' },
        allowDangerous: { type: 'boolean', description: 'Override dangerous-command guardrail (only with explicit approval).' },
        restoreClipboard: { type: 'boolean', description: 'Restore previous clipboard contents afterwards (default true).' },
        captureOnTimeout: { type: 'boolean', description: 'Capture target window screenshot on timeout (default true).' },
      },
    },
  },
  {
    name: 'clip_shell_capture',
    description: 'Capture a PNG screenshot of the target RustDesk/RDP window (DPI-aware) and return it as an image content block.',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        outPath: { type: 'string', description: 'Optional destination PNG path.' },
        noFocus: { type: 'boolean', description: 'Use PrintWindow without stealing focus (default false).' },
      },
    },
  },
  {
    name: 'clip_shell_keys',
    description: 'Send hardware-scancode key chords (e.g. "ctrl+c", "enter", "ctrl+c,enter") or Unicode text ("text:ls") to the target window after verifying focus.',
    inputSchema: {
      type: 'object',
      required: ['keys'],
      properties: {
        ...TARGET_PROPS,
        keys: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
          description: 'Single key spec, comma-separated specs, or array of specs.',
        },
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        delayMs: { type: 'number' },
      },
    },
  },
  {
    name: 'clip_shell_clipboard',
    description: 'Read or write the remote Session-1 Windows clipboard on Machine A (via the SSH tunnel; synced bidirectionally with RustDesk/RDP).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string', description: 'Configured profile name (optional if default profile exists).' },
        action: { type: 'string', enum: ['get', 'set'] },
        text: { type: 'string', description: 'Text to write when action is "set".' },
      },
    },
  },
  {
    name: 'clip_shell_ls',
    description: 'List a remote Linux directory (directories first, dotfiles hidden unless all=true).',
    inputSchema: {
      type: 'object',
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string', description: 'Remote working directory for relative paths.' },
        path: { type: 'string', description: 'Remote path (default "."). Supports ~, ~/sub, relative and absolute.' },
        all: { type: 'boolean', description: 'Include dotfiles (default false).' },
        limit: { type: 'integer', description: 'Max entries to return (default 500).' },
      },
    },
  },
  {
    name: 'clip_shell_read',
    description: 'Read a remote Linux file as numbered lines with a sha256 version tag for optimistic editing.',
    inputSchema: {
      type: 'object',
      required: ['path'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        path: { type: 'string' },
        start: { type: 'integer', description: 'First line (1-based, default 1).' },
        end: { type: 'integer', description: 'Last line inclusive (default start+199).' },
        maxChars: { type: 'integer', description: 'Bound the returned content length (default 16000).' },
      },
    },
  },
  {
    name: 'clip_shell_write',
    description: 'Write a remote Linux file atomically (sibling temp + rename), with optional createOnly/expectedVersion guards.',
    inputSchema: {
      type: 'object',
      required: ['path', 'content'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        path: { type: 'string' },
        content: { type: 'string' },
        createOnly: { type: 'boolean' },
        expectedVersion: { type: 'string', description: '12-hex sha256 version from clip_shell_read; mismatch fails with FS_STALE_VERSION.' },
        rawEol: { type: 'boolean', description: 'Preserve CRLF instead of normalizing to LF (default false).' },
        mkdirp: { type: 'boolean', description: 'Create parent directories (default true).' },
      },
    },
  },
  {
    name: 'clip_shell_edit',
    description: 'Atomically apply validated text edits to a remote Linux file (all-or-nothing) and return a unified diff.',
    inputSchema: {
      type: 'object',
      required: ['path', 'edits'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        path: { type: 'string' },
        edits: { description: 'Array of {target,replacement,replaceAll?}, or {edits:[...]}, or a single edit object.' },
        expectedVersion: { type: 'string' },
      },
    },
  },
  {
    name: 'clip_shell_search',
    description: 'Search remote Linux files (ripgrep preferred, grep fallback). Zero matches is a successful empty result.',
    inputSchema: {
      type: 'object',
      required: ['pattern'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        pattern: { type: 'string' },
        path: { type: 'string', description: 'Remote file or directory to search (default ".").' },
        glob: { type: 'string', description: 'Optional filename glob (e.g. "*.txt").' },
        fixed: { type: 'boolean', description: 'Treat pattern as a fixed string (default false).' },
        ignoreCase: { type: 'boolean', description: 'Case-insensitive match (default false).' },
        maxResults: { type: 'integer', description: 'Max matches to return (default 100).' },
        timeoutSec: { type: 'number', description: 'Remote search timeout in seconds (default 30).' },
      },
    },
  },
  {
    name: 'clip_shell_pull',
    description: 'Pull a remote Linux file to a local path in verified chunks (sha256 checked, atomic local write).',
    inputSchema: {
      type: 'object',
      required: ['remotePath', 'localPath'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        remotePath: { type: 'string' },
        localPath: { type: 'string' },
        maxTransferBytes: { type: 'integer', description: 'Size limit in bytes (default 2097152).' },
        chunkBytes: { type: 'integer', description: 'Chunk size in bytes (default 24576).' },
      },
    },
  },
  {
    name: 'clip_shell_push',
    description: 'Push a local file to a remote Linux path in verified chunks (atomic remote rename).',
    inputSchema: {
      type: 'object',
      required: ['localPath', 'remotePath'],
      properties: {
        ...TARGET_PROPS,
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy'] },
        cwd: { type: 'string' },
        localPath: { type: 'string' },
        remotePath: { type: 'string' },
        createOnly: { type: 'boolean' },
        expectedVersion: { type: 'string' },
        mkdirp: { type: 'boolean', description: 'Create remote parent directories (default true).' },
        maxTransferBytes: { type: 'integer', description: 'Size limit in bytes (default 2097152).' },
        chunkBytes: { type: 'integer', description: 'Chunk size in bytes (default 24576).' },
      },
    },
  },
];

function textContent(obj) {
  return { type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) };
}

function imageContentIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const data = fs.readFileSync(filePath).toString('base64');
    return { type: 'image', data, mimeType: 'image/png' };
  } catch {
    return null;
  }
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'clip_shell_windows': {
      const wins = await listWindows(args);
      return { content: [textContent({ ok: true, windows: wins })] };
    }
    case 'clip_shell_probe': {
      const res = await probe(args);
      const content = [textContent(res)];
      if (res.screenshotPath) {
        const img = imageContentIfExists(res.screenshotPath);
        if (img) content.push(img);
      }
      return { content, isError: !res.ok };
    }
    case 'clip_shell_exec': {
      const { base64, maxChars, truncate, ...rest } = args;
      let command = rest.command;
      if (base64 !== undefined && command !== undefined) {
        const e = new Error('Provide only one of command/base64');
        e.code = 'INVALID_ARGUMENTS';
        throw e;
      }
      if (base64 !== undefined) {
        const cleaned = String(base64).replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 === 1) {
          const e = new Error('Invalid base64 value: not valid base64');
          e.code = 'INVALID_ARGUMENTS';
          throw e;
        }
        command = Buffer.from(cleaned, 'base64').toString('utf8');
      }
      const res = await execCommand({
        ...rest,
        command,
        ...(truncate !== undefined ? { truncate } : {}),
      });
      let outRes = res;
      if ((maxChars !== undefined || truncate !== undefined) && typeof res.output === 'string') {
        const formatted = formatOutput(res.output, {
          maxChars: maxChars !== undefined ? Number(maxChars) : 16000,
          truncate: truncate || 'middle',
        });
        outRes = { ...res, output: formatted.text, truncated: formatted.truncated, originalChars: formatted.originalChars };
      }
      const content = [textContent(outRes)];
      if (outRes.screenshotPath) {
        const img = imageContentIfExists(outRes.screenshotPath);
        if (img) content.push(img);
      }
      return { content, isError: !outRes.ok };
    }
    case 'clip_shell_capture': {
      const res = await capture(args);
      const content = [textContent(res)];
      const img = imageContentIfExists(res.outPath);
      if (img) content.push(img);
      return { content };
    }
    case 'clip_shell_keys': {
      const res = await keys(args);
      return { content: [textContent(res)] };
    }
    case 'clip_shell_clipboard': {
      if (args.action === 'get') {
        const res = await clipboardGet(args);
        return { content: [textContent(res)] };
      }
      if (args.action === 'set') {
        const res = await clipboardSet(args.text ?? '', args);
        return { content: [textContent(res)] };
      }
      throw new Error(`Invalid clipboard action: ${args.action}`);
    }
    case 'clip_shell_ls': {
      const res = await remoteLs(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_read': {
      const res = await remoteRead(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_write': {
      const res = await remoteWrite(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_edit': {
      const res = await remoteEdit(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_search': {
      const res = await remoteSearch(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_pull': {
      const res = await remotePull(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    case 'clip_shell_push': {
      const res = await remotePush(args);
      return { content: [textContent(res)], isError: !res.ok };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  // Notifications have no id
  if (id === undefined || id === null) {
    return null;
  }

  try {
    switch (method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        };
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      case 'tools/call': {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const result = await handleToolCall(toolName, toolArgs);
          return { jsonrpc: '2.0', id, result };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [textContent({ ok: false, code: err.code || 'TOOL_ERROR', error: err.message })],
              isError: true,
            },
          };
        }
      }
      default:
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' },
    };
  }
}

export function startMcpStdio() {
  let buffer = '';
  const writeMsg = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        process.stderr.write(`[clip-shell-mcp] invalid JSON: ${err.message}\n`);
        writeMsg({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      handleRpcMessage(parsed)
        .then((resp) => {
          if (resp) writeMsg(resp);
        })
        .catch((err) => {
          process.stderr.write(`[clip-shell-mcp] unhandled error: ${err.stack || err.message}\n`);
        });
    }
  });
  process.stdin.on('end', () => {
    process.exit(0);
  });
}

export { TOOLS };
