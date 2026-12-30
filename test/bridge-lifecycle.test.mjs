import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertRemoteDaemonHash,
  buildStopStaleDaemonScript,
  cancelRemoteDaemonBridge,
  daemonRequest,
  normalizeSshConfig,
} from '../src/ssh-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DAEMON_CS = path.join(REPO_ROOT, 'src', 'win32-daemon.cs');
const SSH_BRIDGE = path.join(REPO_ROOT, 'src', 'ssh-bridge.mjs');
const BIN_CLI = path.join(REPO_ROOT, 'bin', 'clip-shell.mjs');

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function closeServer(server) {
  return new Promise((resolve) => {
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch { /* ignore */ }
    server.close(() => resolve());
  });
}

function runNodeScript(scriptPath, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [scriptPath], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let done = false;
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e && e.message || e), elapsedMs: Date.now() - started });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, elapsedMs: Date.now() - started });
    });
  });
}

test('daemonRequest sockets are not pooled: a child process exits promptly after one request (daemon stop hang regression)', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  // Keep the server side of the connection open for 30s unless the client
  // asks for close: with the old pooled global-agent socket the child
  // would linger until this timeout instead of exiting right away.
  server.keepAliveTimeout = 30000;
  await listen(server);
  const port = server.address().port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-lifecycle-'));
  try {
    const bridgeUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'ssh-bridge.mjs')).href;
    const scriptPath = path.join(tmpDir, 'child.mjs');
    fs.writeFileSync(scriptPath, [
      `import { daemonRequest } from ${JSON.stringify(bridgeUrl)};`,
      `const r = await daemonRequest({ port: ${port}, token: 'tok', method: 'GET', urlPath: '/health', timeoutMs: 3000 });`,
      `console.log('r:' + r.status + ':' + (r.json && r.json.ok));`,
      '',
    ].join('\n'));
    // No process.exit in the child: it must drain the event loop by itself.
    const result = await runNodeScript(scriptPath, 10000);
    assert.equal(result.code, 0, `child should exit 0 on its own (stderr=${result.stderr})`);
    assert.match(result.stdout, /r:200:true/);
    assert.ok(result.elapsedMs < 6000, `child took ${result.elapsedMs}ms; pooled socket would hang ~30s`);
  } finally {
    await closeServer(server);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('cancelRemoteDaemonBridge: no tunnel -> ok:false without throwing or probing', async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-cancel-'));
  const prev = process.env.CLIP_SHELL_HOME;
  process.env.CLIP_SHELL_HOME = tmpHome;
  try {
    const res = await cancelRemoteDaemonBridge({ ssh: 'user@127.0.0.1', sshPort: 22 });
    assert.equal(res.ok, false);
    assert.equal(res.cancelled, false);
    assert.equal(res.reason, 'no-tunnel');
    const bad = await cancelRemoteDaemonBridge({});
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'no-ssh-config');
  } finally {
    if (prev === undefined) delete process.env.CLIP_SHELL_HOME;
    else process.env.CLIP_SHELL_HOME = prev;
    try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('cancelRemoteDaemonBridge POSTs /cancel over the existing tunnel (200 and old-daemon 404)', async () => {
  let mode = 'ok';
  const seenPaths = [];
  const server = http.createServer((req, res) => {
    seenPaths.push(req.url);
    res.writeHead(mode === 'ok' ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(mode === 'ok'
      ? { ok: true, cancelled: true, bridgeBusy: true }
      : { ok: false, code: 'NOT_FOUND' }));
  });
  await listen(server);
  const port = server.address().port;
  const cfg = normalizeSshConfig({ ssh: 'user@127.0.0.1', sshPort: 22 });
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-cancel2-'));
  const prev = process.env.CLIP_SHELL_HOME;
  process.env.CLIP_SHELL_HOME = tmpHome;
  try {
    const tunnelsDir = path.join(tmpHome, 'tunnels');
    fs.mkdirSync(tunnelsDir, { recursive: true });
    // Replicates ssh-bridge tunnelId(): sha256(sshKey) first 12 hex chars.
    const id = crypto.createHash('sha256').update(cfg.sshKey).digest('hex').slice(0, 12);
    fs.writeFileSync(path.join(tunnelsDir, `${id}.json`), JSON.stringify({
      sshKey: cfg.sshKey,
      tunnelPid: process.pid,
      localPort: port,
      remotePort: 9999,
      token: 'tok',
    }));

    const okRes = await cancelRemoteDaemonBridge(cfg, { timeoutMs: 3000 });
    assert.deepEqual(okRes, { ok: true, cancelled: true, bridgeBusy: true });

    mode = 'notfound';
    const oldRes = await cancelRemoteDaemonBridge(cfg, { timeoutMs: 3000 });
    assert.equal(oldRes.ok, false, 'old daemon without /cancel degrades gracefully');
    assert.equal(oldRes.cancelled, false);
    assert.deepEqual(seenPaths, ['/cancel', '/cancel'], 'both attempts POST /cancel on the existing tunnel port');
  } finally {
    if (prev === undefined) delete process.env.CLIP_SHELL_HOME;
    else process.env.CLIP_SHELL_HOME = prev;
    await closeServer(server);
    try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('assertRemoteDaemonHash throws REMOTE_SETUP_FAILED on mismatch (no false success against old binary)', () => {
  assert.equal(assertRemoteDaemonHash('abc123abc123', 'abc123abc123'), true);
  assert.throws(
    () => assertRemoteDaemonHash('old000old000', 'new111new111'),
    (e) => e.code === 'REMOTE_SETUP_FAILED' && /hash mismatch/.test(e.message) && e.expectedHash === 'new111new111' && e.actualHash === 'old000old000',
  );
  assert.throws(
    () => assertRemoteDaemonHash(undefined, 'new111new111'),
    (e) => e.code === 'REMOTE_SETUP_FAILED',
  );
});

test('buildStopStaleDaemonScript kills only our exe processes and removes stale daemon.json', () => {
  const script = buildStopStaleDaemonScript(String.raw`C:\Users\alice\.clip-shell`, 'newhash00001');
  assert.match(script, /ExpandEnvironmentVariables/);
  assert.match(script, /daemon\.json/);
  assert.match(script, /clip-shell-win32-\*\.exe/);
  assert.match(script, /Stop-Process/);
  assert.match(script, /Remove-Item/);
  assert.ok(script.includes(String.raw`C:\Users\alice\.clip-shell`), 'script must target the given remote dir');
});

test('setupRemoteDaemon order: graceful /shutdown, SSH stop-stale, schtasks /run, then strict hash check', () => {
  const src = fs.readFileSync(SSH_BRIDGE, 'utf8');
  const setupStart = src.indexOf('export async function setupRemoteDaemon');
  assert.ok(setupStart > 0, 'setupRemoteDaemon must exist');
  const setupBody = src.slice(setupStart);
  const idxShutdown = setupBody.indexOf("urlPath: '/shutdown'");
  const idxStopStale = setupBody.indexOf('buildStopStaleDaemonScript(remoteDir, hash)');
  const idxRun = setupBody.indexOf('& schtasks /run');
  const idxAssert = setupBody.indexOf('assertRemoteDaemonHash(health.json.hash, hash)');
  assert.ok(idxShutdown > 0, 'graceful /shutdown over existing tunnel missing');
  assert.ok(idxStopStale > idxShutdown, 'SSH stop-stale must follow the graceful attempt');
  assert.ok(idxRun > idxStopStale, 'schtasks /run must happen AFTER the old daemon is stopped');
  assert.ok(idxAssert > idxRun, 'health hash must be verified after the new daemon starts');
  assert.ok(setupBody.includes('hash: health.json.hash'), 'reported hash must come from /health, not local files');
});

test('ssh-bridge lifecycle fixes in source: agent:false, Connection close, taskkill tunnel reaping', () => {
  const src = fs.readFileSync(SSH_BRIDGE, 'utf8');
  assert.ok(src.includes('agent: false'), 'daemonRequest must not pool sockets');
  assert.ok(src.includes("Connection: 'close'"), 'daemonRequest must ask the daemon to close');
  assert.ok(src.includes('taskkill.exe'), 'killPid must reap tunnels with taskkill on Windows');
  assert.ok(src.includes("urlPath: '/cancel'"), 'cancel helper must POST /cancel');
});

test('bin wires SIGINT/SIGTERM to a best-effort remote /cancel', () => {
  const bin = fs.readFileSync(BIN_CLI, 'utf8');
  assert.ok(bin.includes("process.once('SIGINT'"), 'SIGINT handler missing');
  assert.ok(bin.includes("process.once('SIGTERM'"), 'SIGTERM handler missing');
  assert.ok(bin.includes('cancelRemoteBridge'), 'signal handler must send /cancel');
});

test('win32-daemon.cs: /cancel preempts the bridge wait; read-only actions bypass the UI thread', () => {
  const cs = fs.readFileSync(DAEMON_CS, 'utf8');
  assert.ok(cs.includes('urlPath == "/cancel"'), '/cancel endpoint missing');
  assert.ok(cs.includes('SignalBridgeCancel'), 'cancel signalling missing');
  assert.ok(cs.includes('BridgeCancel.Wait'), 'paste/enter delays must be cancellable');
  assert.ok(cs.includes('BridgeCancel.IsSet'), 'wait loop must poll the cancel event');
  assert.ok(cs.includes('bypassUiThread'), 'read-only bypass missing');
  assert.ok(cs.includes('actionName == "send-keys"'), 'send-keys preemption missing');
  const cancelIdx = cs.indexOf('urlPath == "/cancel"');
  const actionIdx = cs.indexOf('urlPath == "/action"');
  assert.ok(cancelIdx > 0 && actionIdx > cancelIdx, '/cancel must be handled before /action dispatch');
  // Dynamic Enter-delay floor mirrors the JS formula (512B / 300ms-per-KB / 5000 cap).
  assert.ok(cs.includes('EffectiveEnterDelayMs'), 'daemon-side effective enter delay missing');
  assert.ok(cs.includes('payloadBytes <= 1024'), 'daemon threshold must match the client 1024-byte threshold');
  assert.ok(cs.includes('* 300L'), 'daemon per-KB step must match the client 300ms');
  assert.ok(cs.includes('5000L'), 'daemon cap must match the client 5000ms cap');
  assert.ok(cs.includes('resp["bridgeBusy"]'), 'health must expose bridgeBusy');
});

test('win32-daemon.cs InputAbiPad keeps sizeof(INPUT) == 40 on x64 (28 on x86); no mouse code', () => {
  const cs = fs.readFileSync(DAEMON_CS, 'utf8');
  for (const bad of ['MOUSEINPUT', 'SetCursorPos', 'MOUSEEVENTF_', 'MOUSEEVENTF']) {
    assert.equal(cs.includes(bad), false, `win32-daemon.cs must not contain ${bad}`);
  }
  assert.ok(cs.includes('Marshal.SizeOf(typeof(Native.INPUT))'), 'SendInput must pass the real INPUT size');

  const padMatch = cs.match(/struct InputAbiPad\s*\{([\s\S]*?)\}/);
  assert.ok(padMatch, 'InputAbiPad struct must exist (removed MOUSEINPUT broke 64-bit INPUT size)');
  const fieldTypes = [...padMatch[1].matchAll(/public\s+(\w+)\s+_\w+\s*;/g)].map((m) => m[1]);
  assert.deepEqual(fieldTypes, ['int', 'int', 'uint', 'uint', 'uint', 'IntPtr']);

  // Sequential-layout size of the pad (the INPUT union's largest arm).
  function layoutSize(types, ptrBytes) {
    const sizeOf = (t) => (t === 'IntPtr' ? ptrBytes : t === 'short' || t === 'ushort' ? 2 : t === 'byte' ? 1 : 4);
    let offset = 0;
    let maxAlign = 1;
    for (const t of types) {
      const size = sizeOf(t);
      const align = size;
      maxAlign = Math.max(maxAlign, align);
      offset = Math.ceil(offset / align) * align + size;
    }
    return { size: Math.ceil(offset / maxAlign) * maxAlign, align: maxAlign };
  }
  function inputSize(ptrBytes) {
    // INPUT = uint type + union pad arm, union aligned to its largest member.
    const union = layoutSize(fieldTypes, ptrBytes);
    const afterType = 4;
    const unionOffset = Math.ceil(afterType / union.align) * union.align;
    return unionOffset + union.size;
  }
  assert.equal(inputSize(8), 40, 'sizeof(INPUT) must be 40 on x64 or SendInput silently fails');
  assert.equal(inputSize(4), 28, 'sizeof(INPUT) must be 28 on x86');
});
