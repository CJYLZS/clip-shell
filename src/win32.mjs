import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PS_SCRIPT = path.join(__dirname, 'win32.ps1');

function invokeWin32(request, { timeoutMs = 60000 } = {}) {
  const id = crypto.randomBytes(6).toString('hex');
  const reqFile = path.join(os.tmpdir(), `ro-req-${id}.json`);
  const resFile = path.join(os.tmpdir(), `ro-res-${id}.json`);
  fs.writeFileSync(reqFile, JSON.stringify(request), 'utf8');

  return new Promise((resolve, reject) => {
    const args = [
      '-STA',
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      PS_SCRIPT,
      '-ReqFile',
      reqFile,
      '-ResFile',
      resFile,
    ];
    execFile(
      'powershell.exe',
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          if (fs.existsSync(resFile)) {
            const raw = fs.readFileSync(resFile, 'utf8');
            const parsed = JSON.parse(raw);
            return resolve(parsed);
          }
          if (err) {
            return reject(new Error(`win32.ps1 failed: ${stderr || stdout || err.message}`));
          }
          return reject(new Error(`win32.ps1 produced no response file. stdout=${stdout} stderr=${stderr}`));
        } catch (parseErr) {
          return reject(new Error(`Failed to parse win32 response: ${parseErr.message}`));
        } finally {
          for (const f of [reqFile, resFile]) {
            try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch { /* ignore */ }
          }
        }
      },
    );
  });
}

export async function listWindows({ filter } = {}) {
  const res = await invokeWin32({ action: 'list-windows' });
  if (!res.ok) {
    const e = new Error(res.error || 'Failed to list windows');
    e.code = res.code || 'WIN32_ERROR';
    throw e;
  }
  let wins = Array.isArray(res.windows) ? res.windows : (res.windows ? [res.windows] : []);
  if (filter) {
    const q = String(filter).toLowerCase();
    wins = wins.filter(
      (w) => String(w.title || '').toLowerCase().includes(q) || String(w.processName || '').toLowerCase().includes(q),
    );
  }
  return wins;
}

export async function resolveWindow({ hwnd, window } = {}) {
  const wins = await listWindows();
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

export async function getClipboard() {
  const res = await invokeWin32({ action: 'clipboard-get' });
  if (!res.ok) {
    const e = new Error(res.error || 'Failed to read clipboard');
    e.code = res.code || 'WIN32_ERROR';
    throw e;
  }
  return String(res.text ?? '');
}

export async function setClipboard(text) {
  const res = await invokeWin32({ action: 'clipboard-set', text: String(text ?? '') });
  if (!res.ok) {
    const e = new Error(res.error || 'Failed to write clipboard');
    e.code = res.code || 'WIN32_ERROR';
    throw e;
  }
  return true;
}

export async function captureWindow({ hwnd, outPath, noFocus = false }) {
  const res = await invokeWin32({
    action: 'capture',
    hwnd: Number(hwnd),
    outPath: path.resolve(outPath),
    noFocus: Boolean(noFocus),
  });
  if (!res.ok) {
    const e = new Error(res.error || 'Failed to capture window');
    e.code = res.code || 'WIN32_ERROR';
    throw e;
  }
  return { outPath: res.outPath };
}

export async function sendKeys({ hwnd, keys, focusClick = null, delayMs = 80 }) {
  const res = await invokeWin32({
    action: 'send-keys',
    hwnd: Number(hwnd),
    keys: Array.isArray(keys) ? keys : [keys],
    focusClick,
    delayMs: Number(delayMs),
  });
  if (!res.ok) {
    const e = new Error(res.error || 'Failed to send keys');
    e.code = res.code || 'WIN32_ERROR';
    throw e;
  }
  return { sent: res.sent };
}

export async function execBridge({
  hwnd,
  payloadText,
  pasteMode = 'shift-insert',
  pasteDelayMs = 450,
  focusClick = null,
  pressEnter = true,
  waitMode = 'clipboard-marker',
  startMarker = '',
  endMarker = '',
  timeoutMs = 20000,
  pollMs = 150,
  copyKeys = null,
  copyIntervalMs = 1200,
  clipboardReadCmd = null,
  restoreClipboard = true,
  timeoutCapturePath = null,
}) {
  const psTimeout = Math.max(30000, Number(timeoutMs) + Number(pasteDelayMs) + 15000);
  return invokeWin32(
    {
      action: 'exec-bridge',
      hwnd: Number(hwnd),
      payloadText: String(payloadText ?? ''),
      pasteMode,
      pasteDelayMs: Number(pasteDelayMs),
      focusClick,
      pressEnter: Boolean(pressEnter),
      waitMode,
      startMarker,
      endMarker,
      timeoutMs: Number(timeoutMs),
      pollMs: Number(pollMs),
      copyKeys: copyKeys && copyKeys.length > 0 ? copyKeys : null,
      copyIntervalMs: Number(copyIntervalMs),
      clipboardReadCmd: clipboardReadCmd ? String(clipboardReadCmd) : null,
      restoreClipboard: Boolean(restoreClipboard),
      timeoutCapturePath: timeoutCapturePath ? path.resolve(timeoutCapturePath) : null,
    },
    { timeoutMs: psTimeout },
  );
}
