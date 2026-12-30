// Pure SSH-backed Win32 action facade (Option C).
// Every action is forwarded over an SSH tunnel to the daemon running in
// Session 1 on Machine A. There is no local execution path: without a
// valid SSH target these calls fail with SSH_REQUIRED instead of ever
// touching the local desktop.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  callRemoteDaemon,
  cancelRemoteDaemonBridge,
  compileLocalDaemonExe,
  getLocalDaemonHash,
  getRemoteDaemonStatus,
  normalizeSshConfig,
  restartRemoteDaemon,
  setupRemoteDaemon,
  startRemoteDaemon,
  stopRemoteDaemon,
} from './ssh-bridge.mjs';

export {
  cancelRemoteDaemonBridge,
  compileLocalDaemonExe,
  getLocalDaemonHash,
  normalizeSshConfig,
  setupRemoteDaemon,
};

// Short alias used by runner/bin: ask the remote daemon to abandon a stuck
// exec-bridge clipboard wait (POST /cancel over the existing tunnel).
export async function cancelRemoteBridge({ sshConfig } = {}, opts = {}) {
  return cancelRemoteDaemonBridge(sshConfig, opts);
}
export { getRemoteDaemonStatus as getDaemonStatus };
export { restartRemoteDaemon as restartDaemon };
export { startRemoteDaemon as startDaemon };
export { stopRemoteDaemon as stopDaemon };

function win32Error(res, fallbackMessage) {
  const e = new Error((res && res.error) || fallbackMessage);
  e.code = (res && res.code) || 'WIN32_ERROR';
  return e;
}

function atomicWriteBytes(absPath, bytes) {
  const dir = path.dirname(absPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(absPath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, absPath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export async function listWindows({ sshConfig, filter } = {}) {
  const res = await callRemoteDaemon(sshConfig, { action: 'list-windows' });
  if (!res.ok) throw win32Error(res, 'Failed to list windows');
  let wins = Array.isArray(res.windows) ? res.windows : (res.windows ? [res.windows] : []);
  if (filter) {
    const q = String(filter).toLowerCase();
    wins = wins.filter(
      (w) => String(w.title || '').toLowerCase().includes(q) || String(w.processName || '').toLowerCase().includes(q),
    );
  }
  return wins;
}

export async function resolveWindow({ sshConfig, hwnd, window } = {}) {
  const wins = await listWindows({ sshConfig });
  if (hwnd !== undefined && hwnd !== null && String(hwnd).trim() !== '') {
    const target = Number(hwnd);
    if (!Number.isFinite(target)) {
      const e = new Error(`Invalid hwnd: ${hwnd}`);
      e.code = 'INVALID_HWND';
      throw e;
    }
    const found = wins.find((w) => Number(w.hwnd) === target);
    if (!found) {
      const e = new Error(`Window with hwnd=${target} not found among visible windows`);
      e.code = 'WINDOW_NOT_FOUND';
      throw e;
    }
    return found;
  }

  const pattern = String(window || '').trim();
  if (!pattern) {
    const e = new Error('Target window selector required (--hwnd, --window, or configured --profile)');
    e.code = 'WINDOW_SELECTOR_REQUIRED';
    throw e;
  }

  let regex = null;
  if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
    const last = pattern.lastIndexOf('/');
    try {
      regex = new RegExp(pattern.slice(1, last), pattern.slice(last + 1) || 'i');
    } catch {
      regex = null;
    }
  }

  const q = pattern.toLowerCase();
  const matches = wins.filter((w) => {
    const title = String(w.title || '');
    const proc = String(w.processName || '');
    if (regex) return regex.test(title) || regex.test(proc);
    return title.toLowerCase().includes(q) || proc.toLowerCase().includes(q);
  });

  if (matches.length === 0) {
    const e = new Error(`WINDOW_NOT_FOUND: no visible window matches "${pattern}"`);
    e.code = 'WINDOW_NOT_FOUND';
    throw e;
  }
  if (matches.length > 1) {
    const summary = matches.map((w) => `hwnd=${w.hwnd} [${w.processName}] "${w.title}"`).join('; ');
    const e = new Error(`WINDOW_AMBIGUOUS: ${matches.length} windows match "${pattern}": ${summary}`);
    e.code = 'WINDOW_AMBIGUOUS';
    e.candidates = matches;
    throw e;
  }
  return matches[0];
}

export async function getClipboard({ sshConfig } = {}) {
  const res = await callRemoteDaemon(sshConfig, { action: 'clipboard-get' });
  if (!res.ok) throw win32Error(res, 'Failed to read clipboard');
  return String(res.text ?? '');
}

export async function setClipboard(text, { sshConfig, excludeFromHistory = false } = {}) {
  const res = await callRemoteDaemon(sshConfig, {
    action: 'clipboard-set',
    text: String(text ?? ''),
    excludeFromHistory: Boolean(excludeFromHistory),
  });
  if (!res.ok) throw win32Error(res, 'Failed to write clipboard');
  return true;
}

export async function captureWindow({ sshConfig, hwnd, outPath, noFocus = false }) {
  const res = await callRemoteDaemon(sshConfig, {
    action: 'capture',
    hwnd: Number(hwnd),
    noFocus: Boolean(noFocus),
    returnBase64: true,
  });
  if (!res.ok) throw win32Error(res, 'Failed to capture window');
  if (!res.pngBase64) {
    const e = new Error('Remote capture returned no pngBase64 data');
    e.code = 'WIN32_ERROR';
    throw e;
  }
  const absPath = path.resolve(outPath);
  atomicWriteBytes(absPath, Buffer.from(String(res.pngBase64), 'base64'));
  return { outPath: absPath };
}

export async function sendKeys({ sshConfig, hwnd, keys, delayMs = 80 }) {
  const res = await callRemoteDaemon(sshConfig, {
    action: 'send-keys',
    hwnd: Number(hwnd),
    keys: Array.isArray(keys) ? keys : [keys],
    delayMs: Number(delayMs),
  });
  if (!res.ok) throw win32Error(res, 'Failed to send keys');
  return { sent: res.sent };
}

export async function execBridge({
  sshConfig,
  hwnd,
  payloadText,
  pasteMode = 'shift-insert',
  pasteDelayMs = 350,
  enterDelayMs = 50,
  pressEnter = true,
  waitMode = 'clipboard-marker',
  startMarker = '',
  endMarker = '',
  timeoutMs = 20000,
  pollMs = 150,
  copyKeys = null,
  copyIntervalMs = 1200,
  restoreClipboard = true,
  timeoutCapturePath = null,
  signal = undefined,
}) {
  const rpcTimeoutMs = Math.max(30000, Number(timeoutMs) + Number(pasteDelayMs) + Number(enterDelayMs) + 15000);
  const res = await callRemoteDaemon(
    sshConfig,
    {
      action: 'exec-bridge',
      hwnd: Number(hwnd),
      payloadText: String(payloadText ?? ''),
      pasteMode,
      pasteDelayMs: Number(pasteDelayMs),
      enterDelayMs: Number(enterDelayMs),
      pressEnter: Boolean(pressEnter),
      waitMode,
      startMarker,
      endMarker,
      timeoutMs: Number(timeoutMs),
      pollMs: Number(pollMs),
      copyKeys: copyKeys && copyKeys.length > 0 ? copyKeys : null,
      copyIntervalMs: Number(copyIntervalMs),
      restoreClipboard: Boolean(restoreClipboard),
      returnTimeoutCaptureBase64: Boolean(timeoutCapturePath),
    },
    { timeoutMs: rpcTimeoutMs, signal },
  );
  if (timeoutCapturePath && res && res.timedOut && res.screenshotBase64) {
    const absPath = path.resolve(timeoutCapturePath);
    atomicWriteBytes(absPath, Buffer.from(String(res.screenshotBase64), 'base64'));
    res.screenshotPath = absPath;
  }
  if (res && typeof res === 'object') {
    delete res.screenshotBase64;
  }
  return res;
}
