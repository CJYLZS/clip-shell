import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  captureWindow,
  compileLocalDaemonExe,
  getClipboard,
  getDaemonStatus,
  getLocalDaemonHash,
  listWindows,
  normalizeSshConfig,
  setClipboard,
  stopDaemon,
} from '../src/win32.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DAEMON_CS = path.join(REPO_ROOT, 'src', 'win32-daemon.cs');
const PS1 = path.join(REPO_ROOT, 'src', 'win32.ps1');

// Isolated CLIP_SHELL_HOME for compiled exe + tunnel state (never the live profile).
const tmpWinHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-ssh-e2e-'));
const prevHome = process.env.CLIP_SHELL_HOME;
process.env.CLIP_SHELL_HOME = tmpWinHome;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, { timeoutMs = 15000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const v = await check();
      if (v) return v;
    } catch (e) {
      lastError = e;
    }
    await sleep(intervalMs);
  }
  if (lastError) throw lastError;
  return null;
}

function runWsl(script, { timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('wsl.exe', ['-d', 'Ubuntu-24.04', '--exec', 'bash', '-c', script], { windowsHide: true });
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
    }, timeoutMs);
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (e) => finish(reject, e));
    child.on('close', (code) => {
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      if (code === 0) return finish(resolve, { stdout, stderr });
      const e = new Error(`wsl bash exited ${code}: ${stderr.trim().slice(0, 600)}`);
      e.stdout = stdout;
      e.stderr = stderr;
      return finish(reject, e);
    });
  });
}

function readKeyViaWsl(wslPath) {
  const r = spawnSync('wsl.exe', ['-d', 'Ubuntu-24.04', '--exec', 'cat', wslPath], {
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  assert.equal(r.status, 0, `wsl cat ${wslPath} failed: ${String(r.stderr || '')}`);
  return r.stdout; // Buffer
}

function directDaemonRequest({ port, token }, method, urlPath, bodyObj = null, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const body = bodyObj == null ? null : JSON.stringify(bodyObj);
    const headers = { Authorization: `Bearer ${token}` };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({ hostname: '127.0.0.1', port: Number(port), path: urlPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.setTimeout(timeoutMs, () => {
      const e = new Error(`direct daemon request timeout after ${timeoutMs}ms`);
      e.code = 'DAEMON_TIMEOUT';
      req.destroy(e);
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function directAction(info, actionReq) {
  const r = await directDaemonRequest(info, 'POST', '/action', actionReq);
  assert.equal(r.status, 200, `direct action ${actionReq.action} status=${r.status} body=${r.raw}`);
  return r.json;
}

// Harness state (populated in before(), torn down in after()).
let winDaemonChild = null;
let winDaemonInfo = null; // { pid, port, token, hash }
let reverseTunnelChild = null;
let wslId = null;
let wslSshPort = null;
let wslUser = null;
let hostIp = null;
let sshConfig = null;
let savedClipboard = '';
let clipboardSaved = false;

async function startReverseTunnel(candidateIp, { remoteDaemonPort, winDaemonPort, clientKeyWin }) {
  const child = spawn('ssh.exe', [
    '-N',
    '-R', `127.0.0.1:${remoteDaemonPort}:127.0.0.1:${winDaemonPort}`,
    '-p', String(wslSshPort),
    '-i', clientKeyWin,
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=3',
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=NUL',
    `${wslUser}@${candidateIp}`,
  ], { windowsHide: true, stdio: 'ignore' });
  child.on('error', () => { /* surfaced via exit/spawn state */ });
  await sleep(1500);
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
    try { child.kill(); } catch { /* ignore */ }
    return null;
  }
  return child;
}

before(async () => {
  const hash = getLocalDaemonHash();
  assert.match(hash, /^[0-9a-f]{12}$/);

  const { exePath } = await compileLocalDaemonExe();
  assert.ok(fs.existsSync(exePath), `compiled daemon exe missing at ${exePath}`);
  assert.equal(path.basename(exePath), `clip-shell-win32-${hash}.exe`);

  const winDaemonDir = path.join(tmpWinHome, 'remote-daemon');
  fs.mkdirSync(winDaemonDir, { recursive: true });
  winDaemonChild = spawn(exePath, ['--data-dir', winDaemonDir, '--hash', hash, '--idle-ms', '60000'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  winDaemonChild.on('error', () => { /* surfaced via daemon.json wait */ });

  const daemonJsonPath = path.join(winDaemonDir, 'daemon.json');
  winDaemonInfo = await waitFor(() => {
    try {
      const parsed = JSON.parse(fs.readFileSync(daemonJsonPath, 'utf8'));
      return parsed && parsed.port && parsed.token && parsed.pid ? parsed : null;
    } catch {
      return null;
    }
  }, { timeoutMs: 20000, intervalMs: 150 });
  assert.ok(winDaemonInfo, 'temp Windows daemon did not write daemon.json');

  // Save host clipboard via the temp daemon itself (restored in after()).
  try {
    const res = await directAction(winDaemonInfo, { action: 'clipboard-get' });
    savedClipboard = String(res.text ?? '');
    clipboardSaved = true;
  } catch {
    clipboardSaved = false;
  }

  // Ephemeral WSL sshd (unprivileged, temp dir, throwaway keys).
  const setupScript = [
    'set -e',
    'ID="/tmp/cs-sshd-$$-$RANDOM"',
    'mkdir -p "$ID"',
    'PORT=$(python3 -c \u0027import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()\u0027)',
    'RPORT=$(python3 -c \u0027import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()\u0027)',
    'ssh-keygen -t ed25519 -f "$ID/ssh_host_ed25519_key" -N \u0027\u0027 -q',
    'ssh-keygen -t ed25519 -f "$ID/id_test" -N \u0027\u0027 -q',
    'cp "$ID/id_test.pub" "$ID/authorized_keys"',
    'chmod 600 "$ID/authorized_keys" "$ID/id_test" "$ID/ssh_host_ed25519_key"',
    'mkdir -p /run/sshd 2>/dev/null || true',
    'printf "Port %s\\nListenAddress 127.0.0.1\\nHostKey %s/ssh_host_ed25519_key\\nAuthorizedKeysFile %s/authorized_keys\\nPidFile %s/sshd.pid\\nUsePAM no\\nPermitTTY no\\nAllowTcpForwarding yes\\nPasswordAuthentication no\\nStrictModes no\\nPermitRootLogin no\\n" "$PORT" "$ID" "$ID" "$ID" > "$ID/sshd_config"',
    '/usr/sbin/sshd -t -f "$ID/sshd_config"',
    '/usr/sbin/sshd -D -e -f "$ID/sshd_config" >"$ID/sshd.out" 2>"$ID/sshd.log" &',
    'sleep 1',
    'kill -0 "$(cat "$ID/sshd.pid")"',
    'printf "ID=%s\\nPORT=%s\\nRPORT=%s\\nUSER=%s\\n" "$ID" "$PORT" "$RPORT" "$(whoami)"',
  ].join('\n');
  const setup = await runWsl(setupScript, { timeoutMs: 90000 });
  const kv = {};
  for (const line of setup.stdout.split(/\r?\n/)) {
    const m = line.match(/^([A-Z]+)=(.*)$/);
    if (m) kv[m[1]] = m[2].trim();
  }
  wslId = kv.ID;
  wslSshPort = Number(kv.PORT);
  const remoteDaemonPort = Number(kv.RPORT);
  wslUser = kv.USER;
  assert.ok(wslId && wslSshPort && remoteDaemonPort && wslUser, `bad sshd setup output: ${setup.stdout}`);

  // Copy client key to Windows temp with restrictive ACLs for ssh.exe.
  const keyBytes = readKeyViaWsl(`${wslId}/id_test`);
  const clientKeyWin = path.join(tmpWinHome, 'id_test_e2e');
  fs.writeFileSync(clientKeyWin, keyBytes);
  // Best effort: TMP ACLs are normally owner-only already, which ssh.exe
  // accepts. (icacls itself fails silently on some hosts; never block on it.)
  try {
    spawnSync('icacls', [clientKeyWin, '/inheritance:r', '/grant:r', `${process.env.USERNAME || ''}:F`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
  } catch { /* best effort */ }

  // Reverse tunnel: WSL sshd loopback -> Windows temp daemon loopback.
  // Try wslrelay loopback first, then the WSL eth0 address.
  const ipOut = await runWsl('hostname -I', { timeoutMs: 30000 });
  const eth0Candidates = ipOut.stdout.trim().split(/\s+/).filter(Boolean).slice(0, 3);
  const candidates = ['127.0.0.1', ...eth0Candidates.filter((ip) => ip !== '127.0.0.1')];
  for (const candidate of candidates) {
    reverseTunnelChild = await startReverseTunnel(candidate, {
      remoteDaemonPort,
      winDaemonPort: Number(winDaemonInfo.port),
      clientKeyWin,
    });
    if (reverseTunnelChild) {
      hostIp = candidate;
      break;
    }
  }
  assert.ok(reverseTunnelChild, `reverse tunnel failed via all candidates: ${candidates.join(', ')}`);
  await sleep(500);

  const fakeDaemonJson = JSON.stringify({
    pid: 1,
    port: remoteDaemonPort,
    token: winDaemonInfo.token,
    hash: winDaemonInfo.hash,
  });
  await runWsl(`printf '%s' '${fakeDaemonJson}' > ${wslId}/daemon.json`, { timeoutMs: 30000 });

  sshConfig = {
    ssh: `${wslUser}@${hostIp}`,
    sshPort: wslSshPort,
    sshIdentity: clientKeyWin,
    sshRemoteDir: wslId,
    sshStrictHostKeyChecking: 'no',
  };
});

after(async () => {
  try {
    if (sshConfig) {
      try { await stopDaemon(sshConfig); } catch { /* best effort */ }
    }
    if (clipboardSaved && winDaemonInfo) {
      try {
        await directAction(winDaemonInfo, { action: 'clipboard-set', text: savedClipboard, excludeFromHistory: false });
      } catch { /* best effort */ }
    }
    if (winDaemonInfo) {
      try { await directDaemonRequest(winDaemonInfo, 'POST', '/shutdown', null, 3000); } catch { /* best effort */ }
      await waitFor(() => {
        try {
          process.kill(Number(winDaemonInfo.pid), 0);
          return false;
        } catch {
          return true;
        }
      }, { timeoutMs: 5000, intervalMs: 150 }).catch(() => null);
    }
  } finally {
    try { if (winDaemonChild && winDaemonChild.exitCode === null) winDaemonChild.kill(); } catch { /* ignore */ }
    try { if (reverseTunnelChild && reverseTunnelChild.exitCode === null) reverseTunnelChild.kill(); } catch { /* ignore */ }
    if (wslId) {
      try {
        await runWsl(`P=$(cat ${wslId}/sshd.pid 2>/dev/null || true); if [ -n "$P" ]; then kill "$P" 2>/dev/null || true; fi; sleep 1; if [ -n "$P" ]; then kill -9 "$P" 2>/dev/null || true; fi; rm -rf ${wslId}; true`, { timeoutMs: 30000 });
      } catch { /* best effort */ }
    }
    if (prevHome === undefined) delete process.env.CLIP_SHELL_HOME;
    else process.env.CLIP_SHELL_HOME = prevHome;
    try { fs.rmSync(tmpWinHome, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

test('static: win32.ps1 gone and daemon source has no mouse/clipboard-cmd leftovers', () => {
  assert.equal(fs.existsSync(PS1), false, 'src/win32.ps1 must not exist');
  assert.ok(fs.existsSync(DAEMON_CS), 'src/win32-daemon.cs must exist');
  const cs = fs.readFileSync(DAEMON_CS, 'utf8');
  for (const bad of ['SetCursorPos', 'MOUSEINPUT', 'MOUSEEVENTF_', 'ClickAt', 'InvokeFocusClick', 'LastHotHwnd', 'clipboardReadCmd', 'RunCommandCaptureUtf8']) {
    assert.equal(cs.includes(bad), false, `win32-daemon.cs must not contain ${bad}`);
  }
  // 64-bit INPUT ABI pad (regression guard for the removed MOUSEINPUT arm);
  // the exact 40-byte layout math is verified in bridge-lifecycle.test.mjs.
  assert.ok(cs.includes('struct InputAbiPad'), 'win32-daemon.cs must keep InputAbiPad so sizeof(INPUT)==40 on x64');
});

test('listWindows over ephemeral SSH: cold tunnel setup then warm call < 500ms', async () => {
  const first = await listWindows({ sshConfig });
  assert.ok(Array.isArray(first) && first.length > 0, `expected windows, got: ${JSON.stringify(first)}`);

  const t0 = Date.now();
  const second = await listWindows({ sshConfig });
  const elapsedMs = Date.now() - t0;
  assert.ok(Array.isArray(second) && second.length > 0);
  assert.ok(elapsedMs < 500, `warm listWindows should be < 500ms, was ${elapsedMs}ms`);
});

test('clipboard UTF-8 round-trip over ephemeral SSH (including Chinese)', async () => {
  const sample = 'clip-shell ssh-e2e 中文测试 UTF-8 ✓ こんにちは';
  await setClipboard(sample, { sshConfig });
  assert.equal(await getClipboard({ sshConfig }), sample);
});

test('captureWindow returns a real PNG via base64 over ephemeral SSH', async () => {
  const wins = await listWindows({ sshConfig });
  const targetWin = wins.find((w) => Number(w.width) > 0 && Number(w.height) > 0) || wins[0];
  assert.ok(targetWin, 'need at least one visible window to capture');
  const outPath = path.join(tmpWinHome, 'e2e-capture.png');
  const res = await captureWindow({ sshConfig, hwnd: targetWin.hwnd, outPath, noFocus: true });
  assert.equal(res.outPath, path.resolve(outPath));
  const bytes = fs.readFileSync(res.outPath);
  assert.ok(bytes.length > 8, `capture too small: ${bytes.length} bytes`);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'capture must start with PNG magic');
});

test('getDaemonStatus reports running tunnel; stopDaemon removes local tunnel only', async () => {
  const status = await getDaemonStatus(sshConfig);
  assert.equal(status.running, true, JSON.stringify(status));
  assert.equal(status.tunnelRunning, true, JSON.stringify(status));
  assert.equal(status.ssh, `${wslUser}@${hostIp}`);

  normalizeSshConfig(sshConfig); // parses cleanly; tunnel state keyed by this config
  const stopped = await stopDaemon(sshConfig);
  assert.equal(stopped.running, false);
  assert.equal(stopped.tunnelRunning, false);

  const tunnelsDir = path.join(tmpWinHome, 'tunnels');
  const remaining = fs.existsSync(tunnelsDir) ? fs.readdirSync(tunnelsDir) : [];
  assert.deepEqual(remaining, [], 'tunnel JSON must be removed by stopDaemon');
});

test('missing SSH throws SSH_REQUIRED without touching anything', async () => {
  await assert.rejects(listWindows({ sshConfig: {} }), (e) => e.code === 'SSH_REQUIRED');
  await assert.rejects(getClipboard({}), (e) => e.code === 'SSH_REQUIRED');
});

test('unreachable SSH port throws SSH_UNREACHABLE immediately', async () => {
  const bad = {
    ssh: `${wslUser}@127.0.0.1`,
    sshPort: 1,
    sshIdentity: sshConfig.sshIdentity,
    sshRemoteDir: '/tmp/cs-sshd-nope',
    sshStrictHostKeyChecking: 'no',
    sshConnectTimeoutSec: 3,
  };
  await assert.rejects(listWindows({ sshConfig: bad }), (e) => e.code === 'SSH_UNREACHABLE');
});
