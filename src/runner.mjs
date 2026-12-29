import { exec } from 'node:child_process';
import { appendHistory, getProfile, makeCapturePath, readHistory } from './config.mjs';
import {
  buildWrappedCommand,
  checkDangerousCommand,
  generateRunId,
  normalizeShell,
  parseResultPayload,
} from './protocol.mjs';
import {
  captureWindow,
  execBridge,
  getClipboard,
  listWindows as winListWindows,
  resolveWindow,
  sendKeys,
  setClipboard,
} from './win32.mjs';

export function parseFocusClick(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && raw !== null && 'x' in raw && 'y' in raw) {
    return { x: Number(raw.x), y: Number(raw.y) };
  }
  const parts = String(raw).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new Error(`Invalid focus-click ratio "${raw}" (expected x,y e.g. 0.5,0.5)`);
  }
  return { x: parts[0], y: parts[1] };
}

export function parseCopyKeys(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

export async function listWindows({ filter } = {}) {
  return winListWindows({ filter });
}

export function runPreExec(command, { timeoutMs = 8000 } = {}) {
  const cmd = String(command ?? '').trim();
  const limitMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 8000;
  const startedAt = Date.now();
  return new Promise((resolve) => {
    exec(
      cmd,
      { timeout: limitMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const elapsedMs = Date.now() - startedAt;
        const outStr = String(stdout ?? '').trim();
        const errStr = String(stderr ?? '').trim();
        if (!err) {
          return resolve({ ok: true, stdout: outStr, stderr: errStr, elapsedMs });
        }
        const timedOut = Boolean(err.killed && err.signal);
        const exitCode = typeof err.code === 'number' ? err.code : null;
        return resolve({
          ok: false,
          code: 'PRE_EXEC_FAILED',
          error: timedOut
            ? `preExec timed out after ${limitMs}ms`
            : (errStr || outStr || err.message || `preExec failed (exit=${exitCode})`),
          stdout: outStr,
          stderr: errStr,
          exitCode,
          timedOut,
          elapsedMs,
        });
      },
    );
  });
}

export async function resolveTarget(opts = {}) {
  const profile = opts.profile ? getProfile(opts.profile) : (!opts.hwnd && !opts.window ? getProfile(null) : null);
  const hwnd = opts.hwnd ?? (opts.window ? undefined : profile?.hwnd);
  const windowPattern = opts.window ?? profile?.window;
  const target = await resolveWindow({ hwnd, window: windowPattern });
  return {
    target,
    profile,
    shell: normalizeShell(opts.shell ?? profile?.shell ?? 'linux-osc52'),
    pasteMode: String(opts.paste ?? opts.pasteMode ?? profile?.paste ?? 'shift-insert').toLowerCase(),
    pasteDelayMs: Number(opts.pasteDelayMs ?? profile?.pasteDelayMs ?? 450),
    focusClick: parseFocusClick(opts.focusClick ?? profile?.focusClick ?? null),
    copyKeys: parseCopyKeys(opts.copyKeys ?? profile?.copyKeys ?? null),
    preExec: (opts.noPreExec || opts.skipPreExec) ? null : (opts.preExec ?? profile?.preExec ?? null),
    preExecTimeoutMs: Number(opts.preExecTimeoutMs ?? profile?.preExecTimeoutMs ?? 8000),
    clipboardReadCmd: (opts.noClipboardReadCmd || opts.skipClipboardReadCmd) ? null : (opts.clipboardReadCmd ?? profile?.clipboardReadCmd ?? null),
  };
}

export async function execCommand(opts = {}) {
  const command = String(opts.command ?? '');
  if (!command.trim()) {
    throw new Error('Command text is required');
  }
  const pressEnter = opts.pressEnter !== false;
  const allowDangerous = Boolean(opts.allowDangerous);
  const safety = checkDangerousCommand(command);

  if (safety.dangerous && !allowDangerous && pressEnter) {
    const blocked = {
      ok: false,
      blocked: true,
      code: 'DANGEROUS_COMMAND_BLOCKED',
      reasons: safety.reasons,
      command,
      hint: 'Re-run with --no-enter to paste without executing for human review, or --allow-dangerous only after explicit approval.',
    };
    appendHistory({
      action: 'exec',
      status: 'blocked',
      command,
      reasons: safety.reasons,
      profile: opts.profile ?? null,
    });
    return blocked;
  }

  const ctx = await resolveTarget(opts);
  let preExecMs = null;
  if (ctx.preExec && String(ctx.preExec).trim()) {
    const pre = await runPreExec(ctx.preExec, { timeoutMs: ctx.preExecTimeoutMs });
    preExecMs = pre.elapsedMs;
    if (!pre.ok) {
      const res = {
        ok: false,
        code: 'PRE_EXEC_FAILED',
        error: pre.error,
        preExecStdout: pre.stdout,
        preExecStderr: pre.stderr,
        elapsedMs: pre.elapsedMs,
        window: ctx.target,
        hint: 'Pre-exec hook failed before pasting. Check SSH/tunnel or run with --no-pre-exec to bypass.',
      };
      appendHistory({
        action: 'exec',
        status: 'error',
        shell: ctx.shell,
        hwnd: ctx.target.hwnd,
        title: ctx.target.title,
        command,
        code: 'PRE_EXEC_FAILED',
        elapsedMs: pre.elapsedMs,
      });
      return res;
    }
  }
  const runId = generateRunId();
  const maxBytes = Number(opts.maxBytes ?? 48000);
  const timeoutMs = Number(opts.timeoutSec ?? 20) * 1000;
  const wrappedInfo = buildWrappedCommand({
    command,
    runId,
    shell: ctx.shell,
    maxBytes,
  });

  const copyKeys = ctx.shell === 'linux-copy'
    ? (ctx.copyKeys && ctx.copyKeys.length > 0 ? ctx.copyKeys : ['ctrl+shift+a', 'ctrl+shift+c'])
    : null;

  const captureOnTimeout = opts.captureOnTimeout !== false;
  const timeoutCapturePath = captureOnTimeout ? makeCapturePath('timeout') : null;

  const bridgeRes = await execBridge({
    hwnd: ctx.target.hwnd,
    payloadText: wrappedInfo.wrapped,
    pasteMode: ctx.pasteMode,
    pasteDelayMs: ctx.pasteDelayMs,
    focusClick: ctx.focusClick,
    pressEnter,
    waitMode: pressEnter ? 'clipboard-marker' : 'none',
    startMarker: wrappedInfo.startMarker,
    endMarker: wrappedInfo.endMarker,
    timeoutMs,
    pollMs: 150,
    copyKeys,
    clipboardReadCmd: ctx.clipboardReadCmd,
    restoreClipboard: opts.restoreClipboard !== false,
    timeoutCapturePath,
  });

  if (!pressEnter && bridgeRes.ok) {
    const res = {
      ok: true,
      pastedOnly: true,
      runId,
      shell: ctx.shell,
      pasteMode: ctx.pasteMode,
      window: ctx.target,
      elapsedMs: bridgeRes.elapsedMs,
      ...(preExecMs !== null ? { preExecMs } : {}),
      dangerous: safety.dangerous,
      reasons: safety.reasons,
    };
    appendHistory({
      action: 'exec',
      status: 'pasted_only',
      runId,
      shell: ctx.shell,
      hwnd: ctx.target.hwnd,
      title: ctx.target.title,
      command,
      elapsedMs: bridgeRes.elapsedMs,
    });
    return res;
  }

  if (!bridgeRes.ok) {
    const timedOut = Boolean(bridgeRes.timedOut);
    const res = {
      ok: false,
      timedOut,
      code: bridgeRes.code || (timedOut ? 'TIMEOUT' : 'EXEC_FAILED'),
      error: bridgeRes.error || 'Execution bridge failed',
      runId,
      shell: ctx.shell,
      pasteMode: ctx.pasteMode,
      window: ctx.target,
      elapsedMs: bridgeRes.elapsedMs ?? 0,
      screenshotPath: bridgeRes.screenshotPath ?? null,
      lastClipboardPreview: bridgeRes.lastClipboardPreview ?? '',
      hint: timedOut
        ? 'Check screenshotPath: verify the remote terminal is focused, paste hotkey matches (--paste shift-insert | ctrl-v | ctrl-shift-v | right-click), and OSC 52 is enabled (or try --shell linux-copy).'
        : 'Ensure the target RustDesk/RDP window is visible, unlocked, and able to receive focus.',
    };
    appendHistory({
      action: 'exec',
      status: timedOut ? 'timeout' : 'error',
      runId,
      shell: ctx.shell,
      hwnd: ctx.target.hwnd,
      title: ctx.target.title,
      command,
      code: res.code,
      elapsedMs: res.elapsedMs,
      screenshotPath: res.screenshotPath,
    });
    return res;
  }

  const parsed = parseResultPayload(bridgeRes.rawClipboard, runId);
  if (!parsed.matched) {
    const res = {
      ok: false,
      code: 'PARSE_FAILED',
      error: 'Clipboard received markers but payload failed to parse',
      runId,
      shell: ctx.shell,
      window: ctx.target,
      elapsedMs: bridgeRes.elapsedMs,
      rawPreview: String(bridgeRes.rawClipboard || '').slice(0, 300),
    };
    appendHistory({
      action: 'exec',
      status: 'error',
      runId,
      command,
      code: 'PARSE_FAILED',
    });
    return res;
  }

  const res = {
    ok: parsed.exitCode === 0,
    exitCode: parsed.exitCode,
    output: parsed.output,
    runId,
    shell: ctx.shell,
    pasteMode: ctx.pasteMode,
    window: ctx.target,
    elapsedMs: bridgeRes.elapsedMs,
    ...(bridgeRes.clipboardSource ? { clipboardSource: bridgeRes.clipboardSource } : {}),
    ...(preExecMs !== null ? { preExecMs } : {}),
  };
  appendHistory({
    action: 'exec',
    status: parsed.exitCode === 0 ? 'ok' : 'nonzero',
    runId,
    shell: ctx.shell,
    hwnd: ctx.target.hwnd,
    title: ctx.target.title,
    command,
    exitCode: parsed.exitCode,
    elapsedMs: bridgeRes.elapsedMs,
    outputBytes: Buffer.byteLength(parsed.output, 'utf8'),
  });
  return res;
}

export async function probe(opts = {}) {
  const shell = normalizeShell(opts.shell ?? (opts.profile ? getProfile(opts.profile)?.shell : getProfile(null)?.shell) ?? 'linux-osc52');
  const command = shell === 'powershell'
    ? 'Write-Output "RO_PROBE_OK host=$env:COMPUTERNAME user=$env:USERNAME ps=$($PSVersionTable.PSVersion)"'
    : 'echo "RO_PROBE_OK host=$(hostname) user=$(id -un) shell=${SHELL:-sh} tmux=${TMUX:+yes}"';
  return execCommand({
    ...opts,
    shell,
    command,
    timeoutSec: opts.timeoutSec ?? 10,
  });
}

export async function capture(opts = {}) {
  const ctx = await resolveTarget(opts);
  const outPath = opts.outPath || makeCapturePath('window');
  const res = await captureWindow({
    hwnd: ctx.target.hwnd,
    outPath,
    noFocus: Boolean(opts.noFocus),
  });
  return {
    ok: true,
    outPath: res.outPath,
    window: ctx.target,
    noFocus: Boolean(opts.noFocus),
  };
}

export async function keys(opts = {}) {
  const ctx = await resolveTarget(opts);
  const keyList = Array.isArray(opts.keys)
    ? opts.keys
    : String(opts.keys || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (keyList.length === 0) {
    throw new Error('At least one key spec is required');
  }
  const focusClick = opts.focusClick ? parseFocusClick(opts.focusClick) : null;
  const res = await sendKeys({
    hwnd: ctx.target.hwnd,
    keys: keyList,
    focusClick,
    delayMs: opts.delayMs ?? 80,
  });
  appendHistory({
    action: 'keys',
    status: 'ok',
    hwnd: ctx.target.hwnd,
    title: ctx.target.title,
    keys: keyList,
  });
  return {
    ok: true,
    sent: res.sent,
    keys: keyList,
    window: ctx.target,
  };
}

export async function clipboardGet() {
  const text = await getClipboard();
  return { ok: true, text };
}

export async function clipboardSet(text) {
  await setClipboard(text);
  return { ok: true, length: String(text ?? '').length };
}

export function history(limit = 20) {
  return { ok: true, entries: readHistory(limit) };
}
