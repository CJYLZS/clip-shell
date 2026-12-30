// Pure SSH bridge to the remote Session-1 Win32 daemon (Option C).
// Zero dependencies. The local machine never runs the Win32 daemon and
// never touches the local desktop: every action goes over an SSH tunnel
// to Machine A's daemon. Missing/unreachable SSH is always an error.
import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDataDir } from './config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_CS = path.join(__dirname, 'win32-daemon.cs');
const DEFAULT_TASK_NAME = 'ClipShellDaemon';
const DEFAULT_REMOTE_DIR = '%USERPROFILE%\\.clip-shell';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sshExe() {
  return process.platform === 'win32' ? 'ssh.exe' : 'ssh';
}

// ---------- SSH config normalization ----------

function parseSshTarget(raw) {
  let s = raw.trim();
  if (/^ssh:\/\//i.test(s)) {
    s = s.replace(/^ssh:\/\//i, '');
    const slash = s.indexOf('/');
    if (slash >= 0) s = s.slice(0, slash);
  }
  let user = null;
  let hostport = s;
  const at = s.lastIndexOf('@');
  if (at > 0) {
    user = s.slice(0, at);
    hostport = s.slice(at + 1);
  }
  let host = hostport;
  let parsedPort = null;
  if (hostport.startsWith('[')) {
    const end = hostport.indexOf(']');
    if (end >= 0) {
      host = hostport.slice(0, end + 1);
      const rest = hostport.slice(end + 1);
      if (rest.startsWith(':')) {
        const p = rest.slice(1);
        if (/^\d+$/.test(p)) parsedPort = Number(p);
      }
    }
  } else {
    const colon = hostport.lastIndexOf(':');
    if (colon > 0) {
      const p = hostport.slice(colon + 1);
      if (/^\d+$/.test(p)) {
        parsedPort = Number(p);
        host = hostport.slice(0, colon);
      }
    }
  }
  const target = user ? `${user}@${host}` : host;
  return { target, parsedPort };
}

export function normalizeSshConfig(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const rawSsh = o.ssh == null ? '' : String(o.ssh).trim();
  if (!rawSsh) {
    const e = new Error(
      'SSH target is required (--ssh <user@host> or profile ssh). Local desktop fallback is disabled to avoid interfering with the local mouse/window.',
    );
    e.code = 'SSH_REQUIRED';
    throw e;
  }
  const { target, parsedPort } = parseSshTarget(rawSsh);

  let sshPort = 22;
  if (parsedPort && Number.isFinite(parsedPort) && parsedPort > 0) {
    sshPort = Math.floor(parsedPort);
  }
  if (o.sshPort !== undefined && o.sshPort !== null && o.sshPort !== '') {
    const explicit = Number(o.sshPort);
    if (Number.isFinite(explicit) && explicit > 0) {
      sshPort = Math.floor(explicit);
    }
  }

  const identityStr = o.sshIdentity == null ? '' : String(o.sshIdentity).trim();
  const remoteDirStr = o.sshRemoteDir == null ? '' : String(o.sshRemoteDir).trim();
  const taskStr = o.sshTaskName == null ? '' : String(o.sshTaskName).trim();
  const modeStr = o.sshStrictHostKeyChecking == null ? '' : String(o.sshStrictHostKeyChecking).trim();
  const ct = Number(o.sshConnectTimeoutSec);

  const sshRemoteDir = remoteDirStr || undefined;
  const config = {
    ssh: rawSsh,
    target,
    sshPort,
    sshIdentity: identityStr || undefined,
    sshRemoteDir,
    sshTaskName: taskStr || DEFAULT_TASK_NAME,
    sshConnectTimeoutSec: Number.isFinite(ct) && ct > 0 ? Math.max(1, Math.floor(ct)) : 5,
    sshStrictHostKeyChecking: modeStr || 'accept-new',
  };
  config.sshKey = `${config.target}:${config.sshPort}|${config.sshRemoteDir || 'default'}`;
  return config;
}

// ---------- Local daemon build (compile here, run remotely) ----------

export function getLocalDaemonHash() {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(DAEMON_CS)).digest('hex').slice(0, 12);
  } catch {
    return '';
  }
}

function findCsc() {
  const windir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    ...new Set([
      path.join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      path.join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
      'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe',
    ]),
  ];
  return candidates.find((c) => {
    try { return fs.existsSync(c); } catch { return false; }
  }) || null;
}

function execFileAsync(file, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(file, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

function cleanupOldExes(binDir, keepName) {
  let names = [];
  try { names = fs.readdirSync(binDir); } catch { return; }
  for (const n of names) {
    if (n === keepName) continue;
    if (/^clip-shell-win32-[0-9a-f]+\.exe$/i.test(n) || /^clip-shell-win32-.*\.tmp-/.test(n)) {
      try { fs.unlinkSync(path.join(binDir, n)); } catch { /* locked files ignored */ }
    }
  }
}

export async function compileLocalDaemonExe() {
  const hash = getLocalDaemonHash();
  if (!hash) {
    const e = new Error(`Cannot hash daemon source at ${DAEMON_CS}`);
    e.code = 'COMPILE_FAILED';
    throw e;
  }
  const binDir = path.join(getDataDir(), 'bin');
  const exePath = path.join(binDir, `clip-shell-win32-${hash}.exe`);
  if (fs.existsSync(exePath)) {
    return { exePath, hash };
  }
  const csc = findCsc();
  if (!csc) {
    const e = new Error('csc.exe not found (expected under %WINDIR%\\Microsoft.NET\\Framework64\\v4.0.30319)');
    e.code = 'COMPILE_FAILED';
    throw e;
  }
  fs.mkdirSync(binDir, { recursive: true });
  const tmpExe = path.join(
    binDir,
    `clip-shell-win32-${hash}.exe.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  const refs = ['System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll'];
  const args = [
    '/nologo',
    '/target:winexe',
    '/optimize+',
    `/out:${tmpExe}`,
    ...refs.map((r) => `/r:${r}`),
    DAEMON_CS,
  ];
  try {
    await execFileAsync(csc, args, { timeout: 120000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    try { fs.unlinkSync(tmpExe); } catch { /* ignore */ }
    const detail = String(err.stderr || err.stdout || err.message || '').trim().slice(0, 800);
    const e = new Error(`Failed to compile win32-daemon.cs with ${csc}: ${detail}`);
    e.code = 'COMPILE_FAILED';
    throw e;
  }
  if (!fs.existsSync(tmpExe)) {
    const e = new Error(`csc.exe produced no output at ${tmpExe}`);
    e.code = 'COMPILE_FAILED';
    throw e;
  }
  try {
    fs.renameSync(tmpExe, exePath);
  } catch {
    try { fs.unlinkSync(tmpExe); } catch { /* ignore */ }
    if (!fs.existsSync(exePath)) {
      const e = new Error(`Failed to move compiled daemon into place at ${exePath}`);
      e.code = 'COMPILE_FAILED';
      throw e;
    }
  }
  cleanupOldExes(binDir, path.basename(exePath));
  return { exePath, hash };
}

// ---------- Small helpers ----------

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

function killPid(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return;
  if (process.platform === 'win32') {
    // libuv signal delivery to another Windows process is unreliable for
    // SIGTERM (the ssh tunnel can survive it and keep sockets/ports held,
    // which in turn kept `daemon stop` hanging). taskkill /T /F is the
    // dependable local way to reap a tunnel child recorded in tunnel JSON.
    try {
      execFileSync('taskkill.exe', ['/PID', String(n), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
        stdio: 'ignore',
      });
      return;
    } catch { /* pid already gone or taskkill missing: fall through */ }
    try { process.kill(n, 'SIGKILL'); } catch { /* already gone */ }
    return;
  }
  try { process.kill(n, 'SIGTERM'); } catch { /* already gone */ }
}

export function daemonRequest({ port, token, method = 'GET', urlPath = '/health', bodyObj = null, timeoutMs = 10000, signal = undefined }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      reject(err);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      resolve(value);
    };
    const onAbort = () => {
      const e = new Error('daemon request aborted');
      e.code = 'ABORTED';
      // Destroying the local socket only detaches us; the remote daemon
      // abandons its wait when the client also sends /cancel (see
      // cancelRemoteDaemonBridge / bin signal handling).
      try { req.destroy(e); } catch { /* ignore */ }
      fail(e);
    };
    const cleanupSignal = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
      }
    };
    if (signal && signal.aborted) {
      onAbort();
      return;
    }
    const body = bodyObj == null ? null : JSON.stringify(bodyObj);
    const headers = { Authorization: `Bearer ${token}`, Connection: 'close' };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    // agent:false -> one-off agent, socket is never pooled. The default
    // global agent pools keep-alive sockets to the (possibly still
    // shutting-down) daemon; those pooled sockets kept the CLI event loop
    // alive long after `daemon stop` printed success. Connection: close
    // makes the daemon close its side right after the response too.
    const req = http.request(
      { hostname: '127.0.0.1', port: Number(port), path: urlPath, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { /* non-JSON body */ }
          succeed({ status: res.statusCode, json, raw });
        });
        res.on('error', fail);
      },
    );
    if (signal && typeof signal.addEventListener === 'function') {
      try { signal.addEventListener('abort', onAbort, { once: true }); } catch { /* ignore */ }
    }
    req.setTimeout(timeoutMs, () => {
      const e = new Error(`daemon request timeout after ${timeoutMs}ms`);
      e.code = 'DAEMON_TIMEOUT';
      req.destroy(e);
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function atomicWriteFileSync(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

// ---------- Tunnel state files ----------

function tunnelId(cfg) {
  return crypto.createHash('sha256').update(cfg.sshKey).digest('hex').slice(0, 12);
}

function tunnelPath(cfg) {
  return path.join(getDataDir(), 'tunnels', `${tunnelId(cfg)}.json`);
}

function readTunnelJson(cfg) {
  try {
    const raw = fs.readFileSync(tunnelPath(cfg), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function removeTunnelJson(cfg) {
  try { fs.unlinkSync(tunnelPath(cfg)); } catch { /* ignore */ }
}

function stopLocalTunnel(cfg) {
  const t = readTunnelJson(cfg);
  if (t && t.tunnelPid) killPid(t.tunnelPid);
  removeTunnelJson(cfg);
}

// ---------- SSH process helpers ----------

function sshUnreachableError(cfg, detail) {
  const clean = detail ? String(detail).trim().replace(/\s+/g, ' ').slice(0, 500) : '';
  const e = new Error(`SSH unreachable: ${cfg.target}:${cfg.sshPort}${clean ? ` - ${clean}` : ''}`);
  e.code = 'SSH_UNREACHABLE';
  return e;
}

function remoteDaemonUnavailableError(cfg) {
  const e = new Error(
    `Remote daemon unavailable at ${cfg.target}:${cfg.sshPort}. Run \`clip-shell remote setup\` and ensure Session 1 is logged in on the remote host.`,
  );
  e.code = 'REMOTE_DAEMON_UNAVAILABLE';
  return e;
}

function baseSshArgs(cfg) {
  const args = [
    '-o', 'BatchMode=yes',
    '-o', `ConnectTimeout=${cfg.sshConnectTimeoutSec}`,
    '-o', `StrictHostKeyChecking=${cfg.sshStrictHostKeyChecking}`,
  ];
  if (cfg.sshStrictHostKeyChecking === 'no') {
    args.push('-o', 'UserKnownHostsFile=NUL');
  }
  args.push('-p', String(cfg.sshPort));
  if (cfg.sshIdentity) args.push('-i', cfg.sshIdentity);
  return args;
}

// Runs ssh with an optional remote command and optional stdin payload.
// Never rejects: spawn failures come back as { code: -1, error }.
function runSsh(cfg, remoteCmd, { input = null, timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const args = [...baseSshArgs(cfg), cfg.target];
    if (remoteCmd != null && remoteCmd !== '') args.push(remoteCmd);
    let child;
    try {
      child = spawn(sshExe(), args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: '', error: e });
      return;
    }
    const outChunks = [];
    const errChunks = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const collected = () => ({
      stdout: Buffer.concat(outChunks).toString('utf8'),
      stderr: Buffer.concat(errChunks).toString('utf8'),
    });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', (e) => finish({ code: -1, ...collected(), error: e }));
    child.on('close', (code) => finish({ code: code == null ? -1 : code, ...collected() }));
    if (child.stdin) {
      child.stdin.on('error', () => { /* peer may close early */ });
      try {
        if (input != null) child.stdin.end(input);
        else child.stdin.end();
      } catch { /* ignore */ }
    }
  });
}

function posixSingleQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function psSingleQuote(s) {
  return `'${String(s).replace(/'/g, `''`)}'`;
}

function buildPosixProbeCmd(cfg) {
  const dir = String(cfg.sshRemoteDir).replace(/\/+$/, '');
  const file = `${dir}/daemon.json`;
  const inner = `cat ${posixSingleQuote(file)}`;
  return `sh -c ${posixSingleQuote(inner)}`;
}

function buildWindowsProbeCmd(cfg, { autoStart }) {
  const dirRaw = cfg.sshRemoteDir || DEFAULT_REMOTE_DIR;
  const poll = autoStart
    ? `if (-not $alive) { & schtasks /run /tn ${psSingleQuote(cfg.sshTaskName)} | Out-Null; `
      + `for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 250; $d = Read-Daemon; `
      + `if ($null -ne $d -and $d.pid -and (Get-Process -Id $d.pid -ErrorAction SilentlyContinue)) { $alive = $true; break } } }`
    : '';
  const script = `$dir = [Environment]::ExpandEnvironmentVariables(${psSingleQuote(dirRaw)}); `
    + `$p = Join-Path $dir 'daemon.json'; `
    + `function Read-Daemon { try { return (Get-Content -Raw -LiteralPath $p | ConvertFrom-Json) } catch { return $null } }; `
    + `$d = Read-Daemon; $alive = $false; `
    + `if ($null -ne $d -and $d.pid) { $alive = [bool](Get-Process -Id $d.pid -ErrorAction SilentlyContinue) }; `
    + `${poll} `
    + `if ($alive -and $null -ne $d) { $d | ConvertTo-Json -Compress }`;
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`;
}

function parseDaemonJsonStdout(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function probeRemoteDaemonJson(cfg, { autoStart }) {
  const isPosix = Boolean(cfg.sshRemoteDir && cfg.sshRemoteDir.startsWith('/'));
  const remoteCmd = isPosix ? buildPosixProbeCmd(cfg) : buildWindowsProbeCmd(cfg, { autoStart });
  const timeoutMs = Math.max(30000, (cfg.sshConnectTimeoutSec + 20) * 1000);
  const res = await runSsh(cfg, remoteCmd, { timeoutMs });
  if (res.error || res.code === 255) {
    const detail = res.stderr || (res.error ? res.error.message : '') || res.stdout || '';
    throw sshUnreachableError(cfg, detail);
  }
  const info = parseDaemonJsonStdout(res.stdout);
  if (!info || !info.port || !info.token) {
    throw remoteDaemonUnavailableError(cfg);
  }
  return info;
}

// ---------- Tunnel lifecycle ----------

const ensureInFlight = new Map();

export async function ensureRemoteTunnel(sshConfig, { autoStart = true } = {}) {
  const cfg = normalizeSshConfig(sshConfig);
  const inFlight = ensureInFlight.get(cfg.sshKey);
  if (inFlight) return inFlight;
  const work = (async () => {
    const existing = readTunnelJson(cfg);
    if (existing && existing.tunnelPid && isPidAlive(existing.tunnelPid) && existing.localPort && existing.token) {
      return { ...existing };
    }

    const remote = await probeRemoteDaemonJson(cfg, { autoStart: Boolean(autoStart) });
    const remotePort = Number(remote.port);
    const token = String(remote.token);

    const localPort = await pickFreePort();
    const tunnelArgs = [
      '-N',
      '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      '-p', String(cfg.sshPort),
      '-o', 'BatchMode=yes',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', `ConnectTimeout=${cfg.sshConnectTimeoutSec}`,
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', `StrictHostKeyChecking=${cfg.sshStrictHostKeyChecking}`,
    ];
    if (cfg.sshStrictHostKeyChecking === 'no') {
      tunnelArgs.push('-o', 'UserKnownHostsFile=NUL');
    }
    if (cfg.sshIdentity) tunnelArgs.push('-i', cfg.sshIdentity);
    tunnelArgs.push(cfg.target);

    let child;
    try {
      child = spawn(sshExe(), tunnelArgs, {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      });
    } catch (e) {
      throw sshUnreachableError(cfg, e.message);
    }
    child.on('error', () => { /* surfaced via health polling below */ });
    const tunnelPid = child.pid;
    child.unref();

    const deadline = Date.now() + 6000;
    let healthy = false;
    while (Date.now() < deadline) {
      if (!tunnelPid || !isPidAlive(tunnelPid)) break;
      try {
        const r = await daemonRequest({ port: localPort, token, method: 'GET', urlPath: '/health', timeoutMs: 1000 });
        if (r.status === 200 && r.json && r.json.ok === true) {
          healthy = true;
          break;
        }
      } catch { /* tunnel still coming up */ }
      await sleep(200);
    }
    if (!healthy) {
      if (tunnelPid) killPid(tunnelPid);
      throw sshUnreachableError(cfg, `tunnel to ${cfg.target}:${cfg.sshPort} never became healthy`);
    }

    const tunnel = {
      sshKey: cfg.sshKey,
      target: cfg.target,
      sshPort: cfg.sshPort,
      tunnelPid,
      localPort,
      remotePort,
      remotePid: remote.pid,
      token,
      hash: remote.hash,
      startedAt: new Date().toISOString(),
    };
    atomicWriteFileSync(tunnelPath(cfg), `${JSON.stringify(tunnel, null, 2)}\n`);
    return tunnel;
  })();
  ensureInFlight.set(cfg.sshKey, work);
  try {
    return await work;
  } finally {
    ensureInFlight.delete(cfg.sshKey);
  }
}

// ---------- Remote daemon calls ----------

async function daemonActionViaTunnel(tunnel, request, timeoutMs, signal = undefined) {
  const r = await daemonRequest({
    port: tunnel.localPort,
    token: tunnel.token,
    method: 'POST',
    urlPath: '/action',
    bodyObj: request,
    timeoutMs,
    signal,
  });
  if (r.status === 401) {
    const e = new Error('daemon unauthorized (stale token)');
    e.code = 'DAEMON_STALE';
    throw e;
  }
  if (r.status === 503 && r.json && r.json.code === 'SHUTTING_DOWN') {
    const e = new Error('daemon is shutting down');
    e.code = 'DAEMON_STALE';
    throw e;
  }
  if (r.json && typeof r.json.ok === 'boolean') return r.json;
  const e = new Error(`daemon bad response status=${r.status} body=${String(r.raw || '').slice(0, 300)}`);
  e.code = 'DAEMON_BAD_RESPONSE';
  throw e;
}

function isRetryableTunnelError(err) {
  return Boolean(err && (err.code === 'ECONNREFUSED' || err.code === 'DAEMON_STALE'));
}

export async function callRemoteDaemon(sshConfig, request, { timeoutMs = 60000, signal = undefined } = {}) {
  const cfg = normalizeSshConfig(sshConfig);
  const tunnel = await ensureRemoteTunnel(cfg);
  try {
    return await daemonActionViaTunnel(tunnel, request, timeoutMs, signal);
  } catch (err) {
    // Only pre-execution failures are retried: connection refused and stale
    // identity mean the request never ran. Mid-flight timeouts/errors (the
    // payload may already have executed) are never retried.
    if (!isRetryableTunnelError(err)) throw err;
    if (signal && signal.aborted) throw err;
    stopLocalTunnel(cfg);
    const tunnel2 = await ensureRemoteTunnel(cfg);
    return daemonActionViaTunnel(tunnel2, request, timeoutMs, signal);
  }
}

// Best-effort /cancel over the *existing* tunnel (never cold-probes, never
// throws): used on SIGINT/SIGTERM abort so a local cancel/kill does not
// leave the remote daemon holding its serialized UI thread until the exec
// timeout, blocking keys/capture/windows behind it. Returns a small
// status object describing what happened.
export async function cancelRemoteDaemonBridge(sshConfig, { timeoutMs = 2000 } = {}) {
  let cfg;
  try {
    cfg = normalizeSshConfig(sshConfig);
  } catch (err) {
    return { ok: false, cancelled: false, reason: 'no-ssh-config', error: err.message };
  }
  const tunnel = readTunnelJson(cfg);
  if (!tunnel || !tunnel.localPort || !tunnel.token) {
    return { ok: false, cancelled: false, reason: 'no-tunnel' };
  }
  if (tunnel.tunnelPid && !isPidAlive(tunnel.tunnelPid)) {
    return { ok: false, cancelled: false, reason: 'tunnel-dead' };
  }
  try {
    const r = await daemonRequest({
      port: tunnel.localPort,
      token: tunnel.token,
      method: 'POST',
      urlPath: '/cancel',
      timeoutMs,
    });
    if (r.status === 200 && r.json && r.json.ok === true) {
      return { ok: true, cancelled: Boolean(r.json.cancelled), bridgeBusy: Boolean(r.json.bridgeBusy) };
    }
    // Older daemons without /cancel answer 404: not an error for callers,
    // the stuck wait simply runs to its own timeout as before.
    return { ok: false, cancelled: false, reason: `cancel-status-${r.status}` };
  } catch (err) {
    return { ok: false, cancelled: false, reason: 'cancel-failed', error: err.message };
  }
}

// ---------- Status / lifecycle ----------

export async function getRemoteDaemonStatus(sshConfig) {
  const cfg = normalizeSshConfig(sshConfig);
  const tunnel = readTunnelJson(cfg);
  const localHash = getLocalDaemonHash() || undefined;
  const tunnelRunning = Boolean(tunnel && tunnel.tunnelPid && isPidAlive(tunnel.tunnelPid));
  let running = false;
  let hash = tunnel ? tunnel.hash : undefined;
  let uptimeMs;
  if (tunnelRunning && tunnel.localPort && tunnel.token) {
    try {
      const r = await daemonRequest({ port: tunnel.localPort, token: tunnel.token, method: 'GET', urlPath: '/health', timeoutMs: 2000 });
      if (r.status === 200 && r.json && r.json.ok === true) {
        running = true;
        if (r.json.hash) hash = r.json.hash;
        if (Number.isFinite(r.json.uptimeMs)) uptimeMs = r.json.uptimeMs;
      }
    } catch { /* tunnel alive but daemon not answering */ }
  }
  return {
    running,
    tunnelRunning,
    ssh: cfg.target,
    sshPort: cfg.sshPort,
    localPort: tunnel ? tunnel.localPort : undefined,
    remotePort: tunnel ? tunnel.remotePort : undefined,
    remotePid: tunnel ? tunnel.remotePid : undefined,
    tunnelPid: tunnel ? tunnel.tunnelPid : undefined,
    hash,
    localHash,
    hashMismatch: Boolean(hash && localHash && hash !== localHash),
    uptimeMs,
  };
}

export async function startRemoteDaemon(sshConfig) {
  await ensureRemoteTunnel(sshConfig, { autoStart: true });
  return getRemoteDaemonStatus(sshConfig);
}

export async function stopRemoteDaemon(sshConfig, { stopRemote = false } = {}) {
  const cfg = normalizeSshConfig(sshConfig);
  const tunnel = readTunnelJson(cfg);
  if (stopRemote && tunnel && tunnel.localPort && tunnel.token && tunnel.tunnelPid && isPidAlive(tunnel.tunnelPid)) {
    try {
      await daemonRequest({ port: tunnel.localPort, token: tunnel.token, method: 'POST', urlPath: '/shutdown', timeoutMs: 2500 });
    } catch { /* daemon may already be gone */ }
  }
  stopLocalTunnel(cfg);
  return getRemoteDaemonStatus(cfg);
}

export async function restartRemoteDaemon(sshConfig, { restartRemote = false } = {}) {
  await stopRemoteDaemon(sshConfig, { stopRemote: Boolean(restartRemote) });
  return startRemoteDaemon(sshConfig);
}

// ---------- Remote setup (compile + upload + scheduled task) ----------

function remotePowerShellCmd(script) {
  return `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`;
}

function setupFailedError(cfg, what, detail) {
  const clean = detail ? String(detail).trim().replace(/\s+/g, ' ').slice(0, 500) : '';
  const e = new Error(`Remote setup failed (${what}) at ${cfg.target}:${cfg.sshPort}${clean ? ` - ${clean}` : ''}`);
  e.code = 'REMOTE_SETUP_FAILED';
  return e;
}

async function runRemoteChecked(cfg, remoteCmd, what, { input = null, timeoutMs = 60000 } = {}) {
  const res = await runSsh(cfg, remoteCmd, { input, timeoutMs });
  if (res.error || res.code === 255) {
    throw sshUnreachableError(cfg, res.stderr || (res.error ? res.error.message : '') || res.stdout || '');
  }
  if (res.code !== 0) {
    throw setupFailedError(cfg, what, res.stderr || res.stdout || `exit ${res.code}`);
  }
  return res;
}

async function uploadBytesViaSsh(cfg, remotePath, bytes) {
  const script = `$data = [Console]::In.ReadToEnd(); [IO.File]::WriteAllBytes(${psSingleQuote(remotePath)}, [Convert]::FromBase64String($data))`;
  await runRemoteChecked(cfg, remotePowerShellCmd(script), `upload ${remotePath}`, {
    input: Buffer.from(bytes).toString('base64'),
    timeoutMs: 120000,
  });
}

// PowerShell that stops any already-running remote daemon recorded in
// daemon.json (verified by exe name so a reused PID is never killed) plus
// any orphaned clip-shell-win32-*.exe under <remoteDir>\bin, then removes
// the stale daemon.json. Must run BEFORE `schtasks /run` of the new exe:
// otherwise the old process survives, keeps answering /health with the old
// pid/hash, and setup falsely "succeeds" against the old binary.
export function buildStopStaleDaemonScript(remoteDir, expectedHash) {
  const dirExpr = psSingleQuote(String(remoteDir));
  return [
    `$dir = [Environment]::ExpandEnvironmentVariables(${dirExpr}); `,
    `$binDir = Join-Path $dir 'bin'; `,
    `$p = Join-Path $dir 'daemon.json'; `,
    `function Stop-Ours($pidToStop) { `,
    `try { $proc = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$pidToStop) -ErrorAction SilentlyContinue } catch { $proc = $null }; `,
    `if ($null -eq $proc) { return $false }; `,
    `$isOurs = $false; `,
    `if ($proc.Name -like 'clip-shell-win32-*.exe') { $isOurs = $true }; `,
    `if ($proc.ExecutablePath -and $proc.ExecutablePath.StartsWith($binDir, [StringComparison]::OrdinalIgnoreCase)) { $isOurs = $true }; `,
    `if (-not $isOurs) { return $false }; `,
    `Stop-Process -Id ([int]$pidToStop) -Force -ErrorAction SilentlyContinue; `,
    `for ($i = 0; $i -lt 20; $i++) { if (-not (Get-Process -Id ([int]$pidToStop) -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 }; `,
    `return $true }; `,
    `$d = $null; try { $d = Get-Content -Raw -LiteralPath $p | ConvertFrom-Json } catch { $d = $null }; `,
    `if ($null -ne $d -and $d.pid) { [void](Stop-Ours $d.pid) }; `,
    `try { Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | `,
    `Where-Object { $_.Name -like 'clip-shell-win32-*.exe' -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($binDir, [StringComparison]::OrdinalIgnoreCase) } | `,
    `ForEach-Object { [void](Stop-Ours $_.ProcessId) } } catch { }; `,
    `try { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue } } catch { }`,
  ].join('');
}

export function assertRemoteDaemonHash(actualHash, expectedHash) {
  if (!actualHash || actualHash !== expectedHash) {
    const e = new Error(
      `Remote daemon hash mismatch after setup: expected ${expectedHash} but /health reported ${actualHash || '(none)'}; `
      + 'the old daemon may still be running -- re-run `clip-shell remote setup` or check the scheduled task on the remote host.',
    );
    e.code = 'REMOTE_SETUP_FAILED';
    e.expectedHash = expectedHash;
    e.actualHash = actualHash || null;
    throw e;
  }
  return true;
}

export async function setupRemoteDaemon(sshConfig) {
  const cfg = normalizeSshConfig(sshConfig);
  const { exePath, hash } = await compileLocalDaemonExe();

  // Verify SSH connectivity before touching the remote host.
  const probe = await runSsh(cfg, 'echo clip-shell-probe', { timeoutMs: 30000 });
  if (probe.error || probe.code === 255 || !String(probe.stdout || '').includes('clip-shell-probe')) {
    throw sshUnreachableError(cfg, probe.stderr || (probe.error ? probe.error.message : '') || probe.stdout || '');
  }

  const remoteDirRaw = (cfg.sshRemoteDir || DEFAULT_REMOTE_DIR).replace(/[\\/]+$/, '');
  const expandRes = await runRemoteChecked(
    cfg,
    remotePowerShellCmd(`[Environment]::ExpandEnvironmentVariables(${psSingleQuote(remoteDirRaw)})`),
    'resolve remote directory',
  );
  const remoteDir = String(expandRes.stdout || '').trim().replace(/[\\/]+$/, '');
  if (!remoteDir) {
    throw setupFailedError(cfg, 'resolve remote directory', 'expanded remote directory was empty');
  }
  const remoteBinDir = `${remoteDir}\\bin`;
  const remoteExe = `${remoteBinDir}\\clip-shell-win32-${hash}.exe`;
  const startCmdPath = `${remoteDir}\\start-daemon.cmd`;

  await runRemoteChecked(
    cfg,
    remotePowerShellCmd(`New-Item -ItemType Directory -Force -Path ${psSingleQuote(remoteBinDir)} | Out-Null`),
    'create remote bin directory',
  );

  const localSize = fs.statSync(exePath).size;
  const lenRes = await runRemoteChecked(
    cfg,
    remotePowerShellCmd(`if (Test-Path -LiteralPath ${psSingleQuote(remoteExe)}) { (Get-Item -LiteralPath ${psSingleQuote(remoteExe)}).Length }`),
    'check remote exe',
  );
  const remoteSize = Number.parseInt(String(lenRes.stdout || '').trim(), 10);
  if (remoteSize !== localSize) {
    await uploadBytesViaSsh(cfg, remoteExe, fs.readFileSync(exePath));
  }

  const cmdContent = `@echo off\r\n"${remoteExe}" --data-dir "${remoteDir}" --hash ${hash} --idle-ms 0\r\n`;
  await uploadBytesViaSsh(cfg, startCmdPath, Buffer.from(cmdContent, 'utf8'));

  await runRemoteChecked(
    cfg,
    remotePowerShellCmd(
      `$tr = '"' + ${psSingleQuote(startCmdPath)} + '"'; & schtasks /create /tn ${psSingleQuote(cfg.sshTaskName)} /tr $tr /sc onlogon /it /f`,
    ),
    'create scheduled task',
  );

  // Hot-swap any already-running old daemon BEFORE starting the new exe:
  // schtasks /run alone does not replace a live old process, and the old
  // daemon would keep answering /health with the old pid/hash. Graceful
  // /shutdown over the existing tunnel first (the new daemon also cancels
  // a stuck bridge on /shutdown), then an SSH-side kill of the
  // daemon.json-recorded clip-shell-win32-*.exe pid (covers a busy UI
  // thread that cannot process the exit message) plus daemon.json cleanup.
  const existingTunnel = readTunnelJson(cfg);
  if (existingTunnel && existingTunnel.localPort && existingTunnel.token
    && existingTunnel.tunnelPid && isPidAlive(existingTunnel.tunnelPid)) {
    try {
      await daemonRequest({ port: existingTunnel.localPort, token: existingTunnel.token, method: 'POST', urlPath: '/shutdown', timeoutMs: 2000 });
    } catch { /* daemon may be busy/dead: SSH kill below is authoritative */ }
  }
  // Force a fresh tunnel so ensureRemoteTunnel cold-probes the new daemon
  // instead of reusing a stale fast-path entry.
  stopLocalTunnel(cfg);

  await runRemoteChecked(
    cfg,
    remotePowerShellCmd(buildStopStaleDaemonScript(remoteDir, hash)),
    'stop stale remote daemon',
  );

  await runRemoteChecked(
    cfg,
    remotePowerShellCmd(`& schtasks /run /tn ${psSingleQuote(cfg.sshTaskName)}`),
    'run scheduled task',
  );

  const tunnel = await ensureRemoteTunnel(cfg, { autoStart: true });

  const health = await daemonRequest({ port: tunnel.localPort, token: tunnel.token, method: 'GET', urlPath: '/health', timeoutMs: 2000 });
  if (!(health.status === 200 && health.json && health.json.ok === true)) {
    throw remoteDaemonUnavailableError(cfg);
  }
  // Never report success against a stale binary: the answering daemon must
  // be the exe we just uploaded (hash from /health, not from local files).
  assertRemoteDaemonHash(health.json.hash, hash);

  return {
    ok: true,
    ssh: cfg.target,
    sshPort: cfg.sshPort,
    remoteExe,
    taskName: cfg.sshTaskName,
    pid: health.json.pid !== undefined ? health.json.pid : tunnel.remotePid,
    port: tunnel.remotePort,
    hash: health.json.hash,
  };
}
