import fs from 'node:fs';
import path from 'node:path';
import { appendHistory, getProfile, loadConfig, makeCapturePath, readHistory } from './config.mjs';
import {
  buildWrappedCommand,
  checkDangerousCommand,
  computeEffectiveEnterDelayMs,
  computeEnterDelayMs,
  dynamicEnterDelayMs,
  generateRunId,
  isLocalWindowsShellWindow,
  normalizeShell,
  parseResultPayload,
} from './protocol.mjs';

export { computeEffectiveEnterDelayMs, computeEnterDelayMs, dynamicEnterDelayMs };
import { normalizeSshConfig } from './ssh-bridge.mjs';
import {
  cancelRemoteBridge,
  captureWindow,
  execBridge,
  getClipboard,
  listWindows as winListWindows,
  resolveWindow,
  sendKeys,
  setClipboard,
} from './win32.mjs';

export const ALLOWED_PASTE_MODES = new Set(['shift-insert', 'ctrl-v', 'ctrl-shift-v']);

const SSH_FIELDS = ['ssh', 'sshPort', 'sshIdentity', 'sshRemoteDir', 'sshTaskName', 'sshConnectTimeoutSec', 'sshStrictHostKeyChecking'];

function firstDefined(...values) {
  for (const v of values) {
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

export function resolveSshConfig(opts = {}, profile = null) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const nested = o.sshConfig && typeof o.sshConfig === 'object' ? o.sshConfig : {};
  const merged = {};
  for (const field of SSH_FIELDS) {
    merged[field] = firstDefined(o[field], nested[field], profile ? profile[field] : undefined);
  }
  return normalizeSshConfig(merged);
}

function resolveProfileForOpts(opts = {}) {
  if (opts.profile) return getProfile(opts.profile);
  const spec = parseTargetSpec(opts);
  if (spec.kind === 'profile') return getProfile(spec.profileName);
  return getProfile(null);
}

export function parseCopyKeys(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

export function lastLines(text, count = 20) {
  const lines = String(text ?? '').split('\n');
  return lines.slice(-Math.max(0, count)).join('\n');
}

function writeOutFileAtomic(outFile, output) {
  const abs = path.resolve(String(outFile));
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.tmp-${process.pid}-${generateRunId()}`);
  try {
    fs.writeFileSync(tmp, String(output ?? ''), 'utf8');
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}

export async function listWindows(opts = {}) {
  const profile = resolveProfileForOpts(opts);
  const sshConfig = resolveSshConfig(opts, profile);
  return winListWindows({ sshConfig, filter: opts.filter });
}

/**
 * Classify a target specification without touching any window.
 * Precedence: explicit hwnd > explicit profile > explicit window > target
 * (hwnd:<n> | profile name | window pattern) > default profile.
 */
export function parseTargetSpec(opts = {}) {
  if (opts.hwnd !== undefined && opts.hwnd !== null && String(opts.hwnd).trim() !== '') {
    return { kind: 'hwnd', hwnd: opts.hwnd, profileName: opts.profile ? String(opts.profile) : null };
  }
  if (opts.profile) {
    return { kind: 'profile', profileName: String(opts.profile) };
  }
  if (opts.window) {
    return { kind: 'window', window: String(opts.window) };
  }
  if (opts.target !== undefined && opts.target !== null && String(opts.target).trim() !== '') {
    const raw = String(opts.target);
    const trimmed = raw.trim();
    const m = trimmed.match(/^hwnd:(\d+)$/i);
    if (m) {
      return { kind: 'hwnd', hwnd: Number(m[1]) };
    }
    let profiles = {};
    try {
      profiles = loadConfig().profiles || {};
    } catch {
      profiles = {};
    }
    if (Object.prototype.hasOwnProperty.call(profiles, trimmed)) {
      return { kind: 'profile', profileName: trimmed };
    }
    return { kind: 'window', window: raw };
  }
  return { kind: 'default' };
}

export async function resolveTarget(opts = {}) {
  const spec = parseTargetSpec(opts);
  let profile = null;
  if (opts.profile) {
    profile = getProfile(opts.profile);
  } else if (spec.kind === 'profile') {
    profile = getProfile(spec.profileName);
  } else if (spec.kind === 'default') {
    profile = getProfile(null);
  }

  let hwnd;
  let windowPattern;
  if (opts.hwnd !== undefined && opts.hwnd !== null && String(opts.hwnd).trim() !== '') {
    hwnd = opts.hwnd;
  } else if (spec.kind === 'hwnd') {
    hwnd = spec.hwnd;
  } else if (opts.window) {
    windowPattern = opts.window;
  } else if (spec.kind === 'window') {
    windowPattern = spec.window;
  } else if (profile) {
    hwnd = profile.hwnd;
    windowPattern = profile.window;
  }

  const sshConfig = resolveSshConfig(opts, profile);
  const pasteMode = String(opts.paste ?? opts.pasteMode ?? profile?.paste ?? 'shift-insert').toLowerCase();
  if (!ALLOWED_PASTE_MODES.has(pasteMode)) {
    const e = new Error(`Invalid paste mode "${pasteMode}" (expected shift-insert|ctrl-v|ctrl-shift-v)`);
    e.code = 'USAGE_ERROR';
    throw e;
  }

  const target = await resolveWindow({ sshConfig, hwnd, window: windowPattern });
  return {
    target,
    profile,
    spec,
    sshConfig,
    shell: normalizeShell(opts.shell ?? profile?.shell ?? 'linux-osc52'),
    pasteMode,
    pasteDelayMs: Number(opts.pasteDelayMs ?? profile?.pasteDelayMs ?? 350),
    enterDelayMs: Number(opts.enterDelayMs ?? profile?.enterDelayMs ?? 50),
    cwd: opts.cwd ?? profile?.cwd ?? null,
    allowNonLinux: Boolean(opts.allowNonLinux ?? profile?.allowNonLinux ?? false),
    forceWindow: Boolean(opts.forceWindow ?? false),
    copyKeys: parseCopyKeys(opts.copyKeys ?? profile?.copyKeys ?? null),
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

  const resolveTargetFn = typeof opts._resolveTarget === 'function' ? opts._resolveTarget : resolveTarget;
  const ctx = await resolveTargetFn(opts);
  if (ctx.pasteMode !== undefined && ctx.pasteMode !== null && !ALLOWED_PASTE_MODES.has(String(ctx.pasteMode).toLowerCase())) {
    const e = new Error(`Invalid paste mode "${ctx.pasteMode}" (expected shift-insert|ctrl-v|ctrl-shift-v)`);
    e.code = 'USAGE_ERROR';
    throw e;
  }
  const isLocalFn = typeof opts.isLocalWindowsShellWindow === 'function' ? opts.isLocalWindowsShellWindow : isLocalWindowsShellWindow;
  if (ctx.shell !== 'powershell' && !ctx.forceWindow && isLocalFn(ctx.target)) {
    const blocked = {
      ok: false,
      blocked: true,
      code: 'LOCAL_WINDOWS_SHELL_BLOCKED',
      window: ctx.target,
      error: `Refusing to run a ${ctx.shell} command in local Windows shell window "${ctx.target?.title ?? ''}" (${ctx.target?.processName ?? ''}); the command would execute in the wrong shell.`,
      hint: 'Select the RustDesk/RDP window or pass --force-window if intentional.',
    };
    appendHistory({
      action: 'exec',
      status: 'blocked',
      shell: ctx.shell,
      hwnd: ctx.target?.hwnd,
      title: ctx.target?.title,
      command,
      code: 'LOCAL_WINDOWS_SHELL_BLOCKED',
      profile: opts.profile ?? null,
    });
    return blocked;
  }
  const runId = generateRunId();
  const maxBytes = Number(opts.maxBytes ?? 48000);
  const timeoutMs = Number(opts.timeoutSec ?? 20) * 1000;
  const wrappedInfo = buildWrappedCommand({
    command,
    runId,
    shell: ctx.shell,
    maxBytes,
    cwd: ctx.cwd ?? null,
    rawEol: opts.rawEol === true,
    allowNonLinux: Boolean(ctx.allowNonLinux),
    truncate: opts.truncate ?? 'middle',
  });

  const copyKeys = ctx.shell === 'linux-copy'
    ? (ctx.copyKeys && ctx.copyKeys.length > 0 ? ctx.copyKeys : ['ctrl+shift+a', 'ctrl+shift+c'])
    : null;

  // Dynamic paste-tail delay: multi-KB payloads (ops python heredocs) are
  // still streaming through nested RDP hops when a fixed short enterDelay
  // fires, and the early Enter is swallowed. Widen per payload size.
  const payloadBytes = Buffer.byteLength(wrappedInfo.wrapped, 'utf8');
  const effectiveEnterDelayMs = computeEnterDelayMs(ctx.enterDelayMs, payloadBytes);

  const captureOnTimeout = opts.captureOnTimeout !== false;
  const timeoutCapturePath = captureOnTimeout ? makeCapturePath('timeout') : null;

  // Cancellation: when the caller's AbortSignal fires (bin wires SIGINT /
  // SIGTERM to one), tell the remote daemon to abandon its clipboard wait
  // via /cancel so it frees the serialized UI thread immediately instead
  // of blocking keys/capture/windows until the exec timeout.
  const abortSignal = opts.signal && typeof opts.signal.addEventListener === 'function' ? opts.signal : null;
  let onAbort = null;
  if (abortSignal) {
    onAbort = () => {
      try {
        Promise.resolve(cancelRemoteBridge({ sshConfig: ctx.sshConfig }, { timeoutMs: 2000 })).catch(() => { /* best effort */ });
      } catch { /* best effort */ }
    };
    if (abortSignal.aborted) onAbort();
    else {
      try { abortSignal.addEventListener('abort', onAbort, { once: true }); } catch { /* ignore */ }
    }
  }

  const execBridgeFn = typeof opts._execBridge === 'function' ? opts._execBridge : execBridge;
  let bridgeRes;
  try {
    bridgeRes = await execBridgeFn({
      sshConfig: ctx.sshConfig,
      hwnd: ctx.target.hwnd,
      payloadText: wrappedInfo.wrapped,
      pasteMode: ctx.pasteMode,
      pasteDelayMs: ctx.pasteDelayMs,
      enterDelayMs: effectiveEnterDelayMs,
      pressEnter,
      waitMode: pressEnter ? 'clipboard-marker' : 'none',
      startMarker: wrappedInfo.startMarker,
      endMarker: wrappedInfo.endMarker,
      timeoutMs,
      pollMs: 150,
      copyKeys,
      restoreClipboard: opts.restoreClipboard !== false,
      timeoutCapturePath,
      signal: abortSignal || undefined,
    });
  } finally {
    if (abortSignal && onAbort) {
      try { abortSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
    }
  }

  if (!pressEnter && bridgeRes.ok) {
    const res = {
      ok: true,
      pastedOnly: true,
      runId,
      shell: ctx.shell,
      pasteMode: ctx.pasteMode,
      window: ctx.target,
      elapsedMs: bridgeRes.elapsedMs,
      enterDelayMs: effectiveEnterDelayMs,
      payloadBytes,
      ...(bridgeRes.clipboardCleaned !== undefined && bridgeRes.clipboardCleaned !== null ? { clipboardCleaned: bridgeRes.clipboardCleaned } : {}),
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
      enterDelayMs: effectiveEnterDelayMs,
      payloadBytes,
      screenshotPath: bridgeRes.screenshotPath ?? null,
      lastClipboardPreview: bridgeRes.lastClipboardPreview ?? '',
      ...(bridgeRes.clipboardCleaned !== undefined && bridgeRes.clipboardCleaned !== null ? { clipboardCleaned: bridgeRes.clipboardCleaned } : {}),
      hint: timedOut
        ? 'Check screenshotPath: verify the remote terminal is focused, paste hotkey matches (--paste shift-insert | ctrl-v | ctrl-shift-v), and OSC 52 is enabled (or try --shell linux-copy).'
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
      ...(bridgeRes.clipboardCleaned !== undefined && bridgeRes.clipboardCleaned !== null ? { clipboardCleaned: bridgeRes.clipboardCleaned } : {}),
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

  let outFileInfo = null;
  if (opts.outFile) {
    const absOut = writeOutFileAtomic(opts.outFile, parsed.output);
    outFileInfo = {
      outFile: absOut,
      outBytes: Buffer.byteLength(parsed.output, 'utf8'),
      tailLines: lastLines(parsed.output, 20),
    };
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
    enterDelayMs: effectiveEnterDelayMs,
    payloadBytes,
    ...(outFileInfo ? outFileInfo : {}),
    ...(bridgeRes.clipboardCleaned !== undefined && bridgeRes.clipboardCleaned !== null ? { clipboardCleaned: bridgeRes.clipboardCleaned } : {}),
    ...(bridgeRes.clipboardSource ? { clipboardSource: bridgeRes.clipboardSource } : {}),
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
  let targetProfile = null;
  try {
    const spec = parseTargetSpec(opts);
    if (spec.kind === 'profile') targetProfile = getProfile(spec.profileName);
  } catch {
    targetProfile = null;
  }
  const shell = normalizeShell(
    opts.shell ?? targetProfile?.shell ?? (opts.profile ? getProfile(opts.profile)?.shell : getProfile(null)?.shell) ?? 'linux-osc52',
  );
  const command = shell === 'powershell'
    ? 'Write-Output "CS_PROBE_OK host=$env:COMPUTERNAME user=$env:USERNAME ps=$($PSVersionTable.PSVersion)"'
    : 'echo "CS_PROBE_OK host=$(hostname) user=$(id -un) shell=${SHELL:-sh} tmux=${TMUX:+yes}"';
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
    sshConfig: ctx.sshConfig,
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
  const res = await sendKeys({
    sshConfig: ctx.sshConfig,
    hwnd: ctx.target.hwnd,
    keys: keyList,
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

export async function clipboardGet(opts = {}) {
  const profile = resolveProfileForOpts(opts);
  const sshConfig = resolveSshConfig(opts, profile);
  const text = await getClipboard({ sshConfig });
  return { ok: true, text };
}

export async function clipboardSet(text, opts = {}) {
  const profile = resolveProfileForOpts(opts);
  const sshConfig = resolveSshConfig(opts, profile);
  await setClipboard(text, { sshConfig });
  return { ok: true, length: String(text ?? '').length };
}

export function history(limit = 20) {
  return { ok: true, entries: readHistory(limit) };
}
