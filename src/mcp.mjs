import fs from 'node:fs';
import {
  capture,
  clipboardGet,
  clipboardSet,
  execCommand,
  keys,
  listWindows,
  probe,
} from './runner.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = {
  name: 'remote-ops',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'remote_ops_windows',
    description: 'List visible Windows top-level windows (HWND, PID, processName, bounds, title) to locate a RustDesk or RDP window.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional case-insensitive substring filter on title or process name.' },
      },
    },
  },
  {
    name: 'remote_ops_probe',
    description: 'Test the bidirectional clipboard bridge against the target RustDesk/RDP terminal window and return host/user/shell info.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: { type: 'string', description: 'Configured profile name (optional if default profile exists).' },
        window: { type: 'string', description: 'Case-insensitive substring or /regex/ matching window title or process.' },
        hwnd: { type: 'integer', description: 'Exact window handle (HWND).' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy', 'powershell'] },
        paste: { type: 'string', enum: ['shift-insert', 'ctrl-v', 'ctrl-shift-v', 'right-click'] },
        preExec: { type: 'string', description: 'Optional host command run before pasting (e.g. raising a nested RDP window).' },
        preExecTimeoutMs: { type: 'number', description: 'Timeout in ms for preExec hook (default 8000).' },
        skipPreExec: { type: 'boolean', description: 'Set true to skip the configured profile preExec hook.' },
        clipboardReadCmd: { type: 'string', description: 'Optional host command to read the remote Session-1 clipboard as fallback if RustDesk reverse clipboard drops.' },
        skipClipboardReadCmd: { type: 'boolean', description: 'Set true to skip the configured profile clipboardReadCmd fallback.' },
        timeoutSec: { type: 'number', description: 'Timeout in seconds (default 10).' },
      },
    },
  },
  {
    name: 'remote_ops_exec',
    description: 'Execute a command inside a nested RDP/RustDesk terminal using bidirectional clipboard markers (returns exact exit code and stdout/stderr). Blocks dangerous commands unless allowDangerous=true or pressEnter=false. On timeout, returns a window screenshot.',
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string', description: 'Shell command to execute inside the remote terminal.' },
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        shell: { type: 'string', enum: ['linux-osc52', 'linux-copy', 'powershell'] },
        paste: { type: 'string', enum: ['shift-insert', 'ctrl-v', 'ctrl-shift-v', 'right-click'] },
        focusClick: { type: 'string', description: 'Optional relative click ratio inside window before paste, e.g. "0.5,0.5".' },
        preExec: { type: 'string', description: 'Optional host command run before pasting (e.g. raising a nested RDP window).' },
        preExecTimeoutMs: { type: 'number', description: 'Timeout in ms for preExec hook (default 8000).' },
        skipPreExec: { type: 'boolean', description: 'Set true to skip the configured profile preExec hook.' },
        clipboardReadCmd: { type: 'string', description: 'Optional host command to read the remote Session-1 clipboard as fallback if RustDesk reverse clipboard drops.' },
        skipClipboardReadCmd: { type: 'boolean', description: 'Set true to skip the configured profile clipboardReadCmd fallback.' },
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
    name: 'remote_ops_capture',
    description: 'Capture a PNG screenshot of the target RustDesk/RDP window (DPI-aware) and return it as an image content block.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: { type: 'string' },
        window: { type: 'string' },
        hwnd: { type: 'integer' },
        outPath: { type: 'string', description: 'Optional destination PNG path.' },
        noFocus: { type: 'boolean', description: 'Use PrintWindow without stealing focus (default false).' },
      },
    },
  },
  {
    name: 'remote_ops_keys',
    description: 'Send hardware-scancode key chords (e.g. "ctrl+c", "enter", "ctrl+c,enter") or Unicode text ("text:ls") to the target window after verifying focus.',
    inputSchema: {
      type: 'object',
      required: ['keys'],
      properties: {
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
        focusClick: { type: 'string' },
        delayMs: { type: 'number' },
      },
    },
  },
  {
    name: 'remote_ops_clipboard',
    description: 'Read or write the local Windows clipboard (synced bidirectionally with RustDesk/RDP).',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['get', 'set'] },
        text: { type: 'string', description: 'Text to write when action is "set".' },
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
    case 'remote_ops_windows': {
      const wins = await listWindows({ filter: args.filter });
      return { content: [textContent({ ok: true, windows: wins })] };
    }
    case 'remote_ops_probe': {
      const res = await probe(args);
      const content = [textContent(res)];
      if (res.screenshotPath) {
        const img = imageContentIfExists(res.screenshotPath);
        if (img) content.push(img);
      }
      return { content, isError: !res.ok };
    }
    case 'remote_ops_exec': {
      const res = await execCommand(args);
      const content = [textContent(res)];
      if (res.screenshotPath) {
        const img = imageContentIfExists(res.screenshotPath);
        if (img) content.push(img);
      }
      return { content, isError: !res.ok };
    }
    case 'remote_ops_capture': {
      const res = await capture(args);
      const content = [textContent(res)];
      const img = imageContentIfExists(res.outPath);
      if (img) content.push(img);
      return { content };
    }
    case 'remote_ops_keys': {
      const res = await keys(args);
      return { content: [textContent(res)] };
    }
    case 'remote_ops_clipboard': {
      if (args.action === 'get') {
        const res = await clipboardGet();
        return { content: [textContent(res)] };
      }
      if (args.action === 'set') {
        const res = await clipboardSet(args.text ?? '');
        return { content: [textContent(res)] };
      }
      throw new Error(`Invalid clipboard action: ${args.action}`);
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
        process.stderr.write(`[remote-ops-mcp] invalid JSON: ${err.message}\n`);
        writeMsg({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      handleRpcMessage(parsed)
        .then((resp) => {
          if (resp) writeMsg(resp);
        })
        .catch((err) => {
          process.stderr.write(`[remote-ops-mcp] unhandled error: ${err.stack || err.message}\n`);
        });
    }
  });
  process.stdin.on('end', () => {
    process.exit(0);
  });
}

export { TOOLS };
