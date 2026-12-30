import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_BIN = path.resolve(__dirname, '..', 'bin', 'clip-shell-mcp.mjs');
const CLI_BIN = path.resolve(__dirname, '..', 'bin', 'clip-shell.mjs');

function runCli(args, { env = {}, input } = {}) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
    env: { ...process.env, ...env },
    input,
  });
}

function isolatedEnv() {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-mcp-test-'));
  return {
    tmpHome,
    env: { CLIP_SHELL_HOME: tmpHome },
    cleanup() {
      try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

test('MCP stdio server handles initialize, tools/list, and clip_shell_windows failure without SSH', async () => {
  const { tmpHome, cleanup } = isolatedEnv();
  const child = spawn(process.execPath, [MCP_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CLIP_SHELL_HOME: tmpHome },
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });

  const send = (payload) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout waiting for id=${payload.id}`)), 15000);
      if (payload.id !== undefined) {
        pending.set(payload.id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
      }
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      if (payload.id === undefined) {
        clearTimeout(timer);
        resolve(null);
      }
    });

  try {
    const init = await send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0.0.1' } },
    });
    assert.equal(init.result.protocolVersion, '2024-11-05');
    assert.equal(init.result.serverInfo.name, 'clip-shell');

    await send({ jsonrpc: '2.0', method: 'notifications/initialized' });

    const list = await send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'clip_shell_capture',
      'clip_shell_clipboard',
      'clip_shell_edit',
      'clip_shell_exec',
      'clip_shell_keys',
      'clip_shell_ls',
      'clip_shell_probe',
      'clip_shell_pull',
      'clip_shell_push',
      'clip_shell_read',
      'clip_shell_search',
      'clip_shell_windows',
      'clip_shell_write',
    ]);

    const schemasBlob = JSON.stringify(list.result.tools);
    for (const bad of ['focusClick', 'focusClickMode', 'preExec', 'preExecTimeoutMs', 'skipPreExec', 'clipboardReadCmd', 'skipClipboardReadCmd', 'right-click']) {
      assert.equal(schemasBlob.includes(bad), false, `tool schemas must not contain ${bad}`);
    }
    for (const good of ['"ssh"', '"sshPort"', '"sshIdentity"', '"sshRemoteDir"', '"sshTaskName"', '"sshConnectTimeoutSec"']) {
      assert.ok(schemasBlob.includes(good), `tool schemas must contain ${good}`);
    }

    const winTool = list.result.tools.find((t) => t.name === 'clip_shell_windows');
    assert.ok(winTool.inputSchema.properties.target, 'windows tool exposes target props');
    assert.ok(winTool.inputSchema.properties.ssh, 'windows tool exposes ssh');
    assert.ok(winTool.inputSchema.properties.profile, 'windows tool exposes profile');
    const clipTool = list.result.tools.find((t) => t.name === 'clip_shell_clipboard');
    assert.ok(clipTool.inputSchema.properties.ssh, 'clipboard tool exposes ssh');
    assert.ok(clipTool.inputSchema.properties.profile, 'clipboard tool exposes profile');

    const call = await send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'clip_shell_windows', arguments: {} },
    });
    assert.equal(call.result.isError, true);
    const parsed = JSON.parse(call.result.content[0].text);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.code, 'SSH_REQUIRED');
  } finally {
    child.stdin.end();
    rl.close();
    child.kill();
    cleanup();
  }
});

test('CLI help variants print usage and exit 0', () => {
  const general = runCli(['help']);
  assert.equal(general.status, 0, `help stdout=${general.stdout} stderr=${general.stderr}`);
  assert.match(general.stdout, /Usage:/);
  assert.match(general.stdout, /clip-shell exec/);
  assert.match(general.stdout, /remote setup/);

  const shortHelp = runCli(['-h']);
  assert.equal(shortHelp.status, 0);
  assert.match(shortHelp.stdout, /Usage:/);

  const helpExec = runCli(['help', 'exec']);
  assert.equal(helpExec.status, 0, `help exec stdout=${helpExec.stdout} stderr=${helpExec.stderr}`);
  assert.match(helpExec.stdout, /clip-shell exec/);
  assert.match(helpExec.stdout, /--cmd/);
  assert.match(helpExec.stdout, /--ssh/);

  const helpRemote = runCli(['help', 'remote']);
  assert.equal(helpRemote.status, 0, `help remote stdout=${helpRemote.stdout} stderr=${helpRemote.stderr}`);
  assert.match(helpRemote.stdout, /remote setup/);
  assert.match(helpRemote.stdout, /--ssh/);

  const helpEdit = runCli(['help', 'edit']);
  assert.equal(helpEdit.status, 0);
  assert.match(helpEdit.stdout, /clip-shell edit/);
  assert.match(helpEdit.stdout, /--expected-version/);

  const execHelp = runCli(['exec', '--help']);
  assert.equal(execHelp.status, 0);
  assert.match(execHelp.stdout, /--cmd/);

  const helpLs = runCli(['help', 'ls']);
  assert.equal(helpLs.status, 0);
  assert.match(helpLs.stdout, /clip-shell ls/);
});

test('CLI exec rejects conflicting command sources with exit 2', () => {
  const r = runCli(['exec', '--cmd', 'echo hi', '--base64', 'ZWNobyBoaQ==']);
  assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /exactly one/);
});

test('CLI exec rejects invalid --truncate and invalid --base64 with exit 2', () => {
  const trunc = runCli(['exec', '--cmd', 'echo hi', '--truncate', 'bogus']);
  assert.equal(trunc.status, 2, `stdout=${trunc.stdout} stderr=${trunc.stderr}`);
  assert.match(`${trunc.stdout}\n${trunc.stderr}`, /truncate/i);

  const b64 = runCli(['exec', '--base64', '!!!not-base64!!!']);
  assert.equal(b64.status, 2, `stdout=${b64.stdout} stderr=${b64.stderr}`);
  assert.match(`${b64.stdout}\n${b64.stderr}`, /base64/i);
});

test('CLI exec --paste right-click exits 2 with USAGE_ERROR', () => {
  const r = runCli(['exec', '--cmd', 'echo hi', '--paste', 'right-click']);
  assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(`${r.stdout}\n${r.stderr}`, /USAGE_ERROR/);
  assert.match(`${r.stdout}\n${r.stderr}`, /paste/i);
});

test('CLI windows without SSH exits 2 with SSH_REQUIRED and starts nothing', () => {
  const { tmpHome, env, cleanup } = isolatedEnv();
  try {
    const r = runCli(['windows'], { env });
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SSH_REQUIRED/);
  } finally {
    cleanup();
    assert.equal(fs.existsSync(tmpHome), false);
  }
});

test('CLI daemon status without SSH exits 2 with SSH_REQUIRED', () => {
  const { env, cleanup } = isolatedEnv();
  try {
    const r = runCli(['daemon', 'status', '--json'], { env });
    assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(`${r.stdout}\n${r.stderr}`, /SSH_REQUIRED/);
  } finally {
    cleanup();
  }
});
