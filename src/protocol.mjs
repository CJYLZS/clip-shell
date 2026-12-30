import crypto from 'node:crypto';

export function generateRunId() {
  return crypto.randomBytes(4).toString('hex');
}

export function posixQuote(str) {
  const s = String(str ?? '');
  return "'" + s.replace(/'/g, `'"'"'`) + "'";
}

export function buildCwdPrefix(cwd) {
  if (!cwd || String(cwd).trim() === '') return '';
  const c = String(cwd);
  if (c === '~') return 'cd "$HOME" || exit 1\n';
  if (c.startsWith('~/')) return 'cd "$HOME/"' + posixQuote(c.slice(2)) + ' || exit 1\n';
  return `cd -- ${posixQuote(c)} || exit 1\n`;
}

const DANGER_PATTERNS = [
  { re: /\brm\s+(?:-[a-zA-Z]*[rR][a-zA-Z]*\s+-[a-zA-Z]*[fF]|-[a-zA-Z]*[fF][a-zA-Z]*\s+-[a-zA-Z]*[rR]|-[a-zA-Z]*(?:[rR][a-zA-Z]*[fF]|[fF][a-zA-Z]*[rR])[a-zA-Z]*)\b/, reason: 'recursive force delete (rm -rf)' },
  { re: /\brm\s+--recursive\b/, reason: 'recursive delete (rm --recursive)' },
  { re: /\bmkfs(\.[a-z0-9]+)?\b/i, reason: 'filesystem format (mkfs)' },
  { re: /\bdd\s+[^|;&\n]*\bif=/i, reason: 'raw block write/read (dd if=)' },
  { re: /\b(shutdown|reboot|poweroff|halt)\b/i, reason: 'system power/reboot command' },
  { re: /\binit\s+[06]\b/, reason: 'system runlevel halt/reboot (init 0/6)' },
  { re: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork bomb' },
  { re: /\bformat\s+[a-zA-Z]:/i, reason: 'Windows drive format' },
  { re: /\bRemove-Item\b(?=[^\n;|]*-Recurse)(?=[^\n;|]*-Force)/i, reason: 'PowerShell recursive force delete' },
  { re: /\bchmod\s+-R\s+777\s+\/(\s|$)/, reason: 'recursive world-writable root (chmod -R 777 /)' },
  { re: /\bchown\s+-R\s+[^\n;|]+\s+\/(\s|$)/, reason: 'recursive chown on /' },
  { re: /\b(diskpart|bcdedit)\b/i, reason: 'Windows disk/boot modification' },
  { re: /\b(wipefs|fdisk|parted)\b/i, reason: 'partition table modification' },
  { re: />\s*\/dev\/(sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z])/, reason: 'direct write to block device' },
];

export function checkDangerousCommand(command) {
  const text = String(command ?? '');
  const reasons = [];
  for (const { re, reason } of DANGER_PATTERNS) {
    if (re.test(text)) reasons.push(reason);
  }
  return {
    dangerous: reasons.length > 0,
    reasons,
  };
}

/**
 * Normalize shell mode alias.
 * Supported: 'linux-osc52' | 'linux-copy' | 'powershell'
 */
export function normalizeShell(shell) {
  const s = String(shell || 'linux-osc52').toLowerCase().trim();
  if (s === 'linux-osc52' || s === 'osc52' || s === 'linux') return 'linux-osc52';
  if (s === 'linux-copy' || s === 'copy') return 'linux-copy';
  if (s === 'powershell' || s === 'pwsh' || s === 'ps') return 'powershell';
  throw new Error(`Unsupported shell mode: ${shell} (expected linux-osc52 | linux-copy | powershell)`);
}

/**
 * Build a single-line wrapped command that never contains the literal
 * start marker `===CS_RES:<runId>:` so clipboard polling cannot false-match
 * the pasted command itself.
 */
export function buildWrappedCommand({ command, runId, shell = 'linux-osc52', maxBytes = 48000, cwd = null, rawEol = false, allowNonLinux = false, truncate = 'middle' }) {
  if (!['middle', 'tail', 'head'].includes(truncate)) {
    throw new Error(`Invalid truncate mode: ${truncate} (expected middle | tail | head)`);
  }
  const mode = normalizeShell(shell);
  const id = runId || generateRunId();
  const cmdStr = String(command ?? '');
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Math.floor(Number(maxBytes)) : 48000;
  const headBytes = Math.max(128, Math.floor(limit * 0.4));
  const tailBytes = Math.max(128, limit - headBytes);

  if (mode === 'linux-osc52' || mode === 'linux-copy') {
    const normalized = rawEol === true
      ? cmdStr
      : cmdStr.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const scriptBody = buildCwdPrefix(cwd) + normalized;
    const cmdB64 = Buffer.from(scriptBody, 'utf8').toString('base64');
    const idArg = /^[A-Za-z0-9_-]+$/.test(String(id)) ? String(id) : posixQuote(String(id));
    const b64Arg = cmdB64 === '' ? `''` : cmdB64;
    // Polyglot Shell Guard: POSIX shells run `:` (true) then the /proc check,
    // while cmd.exe treats the leading `:` as a label and PowerShell fails to
    // parse it, so an accidental paste into a Windows shell executes nothing.
    // No single quotes inside the sh -c '...' body; runId/cmdB64 pass as $1/$2.
    // Decode to a temp script and execute it in child bash/sh so heredocs,
    // quotes, `set -euo pipefail`, and `exit N` never kill the interactive shell.
    // Markers are built via printf %s so literals never appear in pasted text.
    const guardPrefix = allowNonLinux === true
      ? ''
      : 'case "$(uname -s 2>/dev/null)" in Linux*) ;; *) exit 0 ;; esac; ';
    let truncBody;
    if (truncate === 'tail') {
      truncBody = `printf "... [TRUNCATED %d bytes; showing tail %d bytes; full log: %s] ...\\n" "$__cs_sz" ${limit} "$__cs_f"; tail -c ${limit} "$__cs_f";`;
    } else if (truncate === 'head') {
      truncBody = `head -c ${limit} "$__cs_f"; printf "\\n... [TRUNCATED %d bytes; showing head %d bytes; full log: %s] ...\\n" "$__cs_sz" ${limit} "$__cs_f";`;
    } else {
      truncBody = `head -c ${headBytes} "$__cs_f"; printf "\\n... [TRUNCATED %d bytes; full log: %s] ...\\n" "$__cs_sz" "$__cs_f"; tail -c ${tailBytes} "$__cs_f";`;
    }
    const bodyFragment = `if [ "\${__cs_sz:-0}" -gt ${limit} ]; then ${truncBody} else cat "$__cs_f"; rm -f "$__cs_f"; fi;`;
    const commonPrefix = `${guardPrefix}__cs_id="$1"; __cs_s="/tmp/cs_\${__cs_id}.sh"; __cs_f="/tmp/cs_\${__cs_id}.log"; printf "%s" "$2" | base64 -d >"$__cs_s"; if command -v bash >/dev/null 2>&1; then bash "$__cs_s"; else sh "$__cs_s"; fi >"$__cs_f" 2>&1; __cs_ec=$?; rm -f "$__cs_s"; __cs_sz=$(wc -c <"$__cs_f" | tr -d " "); `;
    let inner;
    if (mode === 'linux-osc52') {
      inner = commonPrefix +
        `__cs_p=$({ printf "%s%s:%d===\\n" "===CS_RES:" "$__cs_id" "$__cs_ec"; ${bodyFragment} printf "\\n%s%s===" "===CS_END:" "$__cs_id"; } | base64 | tr -d "\\r\\n"); ` +
        `if [ -n "\${TMUX:-}" ]; then printf "\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\" "$__cs_p"; else printf "\\033]52;c;%s\\007" "$__cs_p"; fi;`;
    } else {
      inner = commonPrefix +
        `printf "\\n%s%s:%d===\\n" "===CS_RES:" "$__cs_id" "$__cs_ec"; ${bodyFragment} printf "\\n%s%s===\\n" "===CS_END:" "$__cs_id";`;
    }
    const wrapped = `: && [ -d /proc ] && sh -c '${inner}' _ ${idArg} ${b64Arg}`;
    return {
      runId: id,
      shell: mode,
      wrapped,
      startMarker: `===CS_RES:${id}:`,
      endMarker: `===CS_END:${id}===`,
    };
  }

  // powershell
  const cmdB64 = Buffer.from(cmdStr, 'utf8').toString('base64');
  const wrapped = [
    `$__cs_id='${id}'`,
    `$__cs_ec=0`,
    `$global:LASTEXITCODE=0`,
    `try { $__cs_c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cmdB64}')); $__cs_o=(Invoke-Expression $__cs_c 2>&1 | Out-String); if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { $__cs_ec=[int]$LASTEXITCODE } elseif (-not $?) { $__cs_ec=1 } } catch { $__cs_o=($_ | Out-String); $__cs_ec=1 }`,
    `$__cs_o=$__cs_o.TrimEnd("\`r","\`n")`,
    `$__cs_bytes=[Text.Encoding]::UTF8.GetBytes($__cs_o)`,
    `if ($__cs_bytes.Length -gt ${limit}) { $__cs_f=Join-Path $env:TEMP ('cs_'+$__cs_id+'.log'); [IO.File]::WriteAllBytes($__cs_f,$__cs_bytes); $__cs_o=[Text.Encoding]::UTF8.GetString($__cs_bytes,0,${headBytes})+"\`n... [TRUNCATED "+$__cs_bytes.Length+" bytes; full log: "+$__cs_f+"] ...\`n"+[Text.Encoding]::UTF8.GetString($__cs_bytes,$__cs_bytes.Length-${tailBytes},${tailBytes}) }`,
    `$__cs_msg=('{0}{1}:{2}===' -f '===CS_RES:',$__cs_id,$__cs_ec)+"\`n"+$__cs_o+"\`n"+('{0}{1}===' -f '===CS_END:',$__cs_id)`,
    `Set-Clipboard -Value $__cs_msg`,
    `Remove-Variable __cs_id,__cs_ec,__cs_c,__cs_o,__cs_bytes,__cs_f,__cs_msg -ErrorAction SilentlyContinue`,
  ].join('; ');

  return {
    runId: id,
    shell: mode,
    wrapped,
    startMarker: `===CS_RES:${id}:`,
    endMarker: `===CS_END:${id}===`,
  };
}

// Paste-tail delay tuning for multi-hop nested RDP: a large payload is
// still streaming into the remote terminal long after Shift+Insert, so a
// fixed short enterDelayMs fires Enter into a half-pasted command and it
// is swallowed (command sits unexecuted on the prompt). Short payloads
// keep the configured base delay untouched (fast path); longer ones widen
// linearly (~300ms per additional KB past 512 bytes), capped at 5000ms.
export const ENTER_DELAY_THRESHOLD_BYTES = 1024;
export const ENTER_DELAY_PER_KB_MS = 300;
export const ENTER_DELAY_MAX_MS = 5000;

export function computeEnterDelayMs(baseEnterDelayMs, payloadBytes) {
  const baseRaw = Number(baseEnterDelayMs);
  const base = Number.isFinite(baseRaw) && baseRaw >= 0 ? Math.floor(baseRaw) : 50;
  const bytesRaw = Number(payloadBytes);
  const bytes = Number.isFinite(bytesRaw) && bytesRaw > 0 ? Math.floor(bytesRaw) : 0;
  if (bytes <= ENTER_DELAY_THRESHOLD_BYTES) return base;
  const extra = Math.ceil((bytes - ENTER_DELAY_THRESHOLD_BYTES) / 1024) * ENTER_DELAY_PER_KB_MS;
  return Math.min(ENTER_DELAY_MAX_MS, base + extra);
}

export const computeEffectiveEnterDelayMs = computeEnterDelayMs;
export const dynamicEnterDelayMs = computeEnterDelayMs;

export function formatOutput(text, { maxChars = 16000, truncate = 'middle' } = {}) {
  const s = String(text ?? '');
  const originalChars = s.length;
  if (!['middle', 'tail', 'head'].includes(truncate)) {
    throw new Error(`Invalid truncate mode: ${truncate} (expected middle | tail | head)`);
  }
  if (maxChars <= 0 || !Number.isFinite(maxChars) || originalChars <= maxChars) {
    return { text: s, truncated: false, originalChars };
  }
  const limit = Math.floor(Number(maxChars));
  if (limit <= 0) {
    return { text: s, truncated: false, originalChars };
  }
  const omitted = originalChars - limit;
  const banner = `\n... [TRUNCATED ${omitted} chars of ${originalChars}] ...\n`;
  let out;
  if (truncate === 'tail') {
    out = banner + s.slice(originalChars - limit);
  } else if (truncate === 'head') {
    out = s.slice(0, limit) + banner;
  } else {
    const headLen = Math.floor(limit * 0.4);
    const tailLen = limit - headLen;
    out = s.slice(0, headLen) + banner + s.slice(originalChars - tailLen);
  }
  return { text: out, truncated: true, originalChars };
}

export function isLocalWindowsShellWindow(win) {
  const name = String(win?.processName ?? '').toLowerCase();
  const stripped = name.endsWith('.exe') ? name.slice(0, -4) : name;
  return stripped === 'cmd' || stripped === 'powershell' || stripped === 'pwsh';
}

/**
 * Parse clipboard text for a matching clip-shell result envelope.
 * Accepts normal multiline output, empty output, negative/positive exit codes,
 * and CRLF or LF line endings.
 */
export function parseResultPayload(rawText, runId) {
  if (typeof rawText !== 'string' || !runId) {
    return { matched: false, exitCode: null, output: '' };
  }
  const escapedId = String(runId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match start header, optional body (may be empty), and end footer.
  const re = new RegExp(`===CS_RES:${escapedId}:(-?\\d+)===\\r?\\n([\\s\\S]*?)===CS_END:${escapedId}===`);
  const match = rawText.match(re);
  if (!match) {
    return { matched: false, exitCode: null, output: '' };
  }
  const exitCode = Number.parseInt(match[1], 10);
  let output = match[2];
  // Strip single trailing newline that separates body from ===CS_END:...===
  if (output.endsWith('\r\n')) output = output.slice(0, -2);
  else if (output.endsWith('\n')) output = output.slice(0, -1);
  return {
    matched: true,
    exitCode,
    output,
  };
}
