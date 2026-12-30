import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_BIN = path.resolve(__dirname, '..', 'bin', 'clip-shell-mcp.mjs');

test('MCP stdio server handles initialize, tools/list, and clip_shell_windows', async () => {
  const child = spawn(process.execPath, [MCP_BIN], {
    stdio: ['pipe', 'pipe', 'pipe'],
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
      'clip_shell_exec',
      'clip_shell_keys',
      'clip_shell_probe',
      'clip_shell_windows',
    ]);

    const call = await send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'clip_shell_windows', arguments: {} },
    });
    assert.equal(call.result.isError, undefined);
    const parsed = JSON.parse(call.result.content[0].text);
    assert.equal(parsed.ok, true);
    assert.ok(Array.isArray(parsed.windows));
    assert.ok(parsed.windows.length > 0);
  } finally {
    child.stdin.end();
    rl.close();
    child.kill();
  }
});
