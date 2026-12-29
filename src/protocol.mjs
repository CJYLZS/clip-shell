import crypto from 'node:crypto';

export function generateRunId() {
  return crypto.randomBytes(4).toString('hex');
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
 * start marker `===RO_RES:<runId>:` so clipboard polling cannot false-match
 * the pasted command itself.
 */
export function buildWrappedCommand({ command, runId, shell = 'linux-osc52', maxBytes = 48000 }) {
  const mode = normalizeShell(shell);
  const id = runId || generateRunId();
  const cmdStr = String(command ?? '');
  const limit = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Math.floor(Number(maxBytes)) : 48000;
  const headBytes = Math.max(128, Math.floor(limit * 0.4));
  const tailBytes = Math.max(128, limit - headBytes);

  if (mode === 'linux-osc52') {
    const normalized = cmdStr.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const cmdB64 = Buffer.from(normalized, 'utf8').toString('base64');
    // Note: decode to temp script and execute in a subshell so heredocs, quotes,
    // `set -euo pipefail`, and `exit N` never break or kill the interactive SSH shell.
    // Construct markers via printf %s so literals never appear in pasted command text.
    const wrapped = [
      `__ro_id='${id}'`,
      `__ro_s="/tmp/ro_\${__ro_id}.sh"`,
      `__ro_f="/tmp/ro_\${__ro_id}.log"`,
      `printf '%s' '${cmdB64}' | base64 -d >"$__ro_s"`,
      `( . "$__ro_s" ) >"$__ro_f" 2>&1`,
      `__ro_ec=$?`,
      `rm -f "$__ro_s"`,
      `__ro_sz=$(wc -c <"$__ro_f" | tr -d ' ')`,
      `__ro_p=$({ printf '%s%s:%d===\\n' '===RO_RES:' "$__ro_id" "$__ro_ec"; if [ "\${__ro_sz:-0}" -gt ${limit} ]; then head -c ${headBytes} "$__ro_f"; printf '\\n... [TRUNCATED %d bytes; full log: %s] ...\\n' "$__ro_sz" "$__ro_f"; tail -c ${tailBytes} "$__ro_f"; else cat "$__ro_f"; rm -f "$__ro_f"; fi; printf '\\n%s%s===' '===RO_END:' "$__ro_id"; } | base64 | tr -d '\\r\\n')`,
      `if [ -n "\${TMUX:-}" ]; then printf '\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\' "$__ro_p"; else printf '\\033]52;c;%s\\007' "$__ro_p"; fi`,
      `unset __ro_id __ro_s __ro_f __ro_ec __ro_sz __ro_p`,
    ].join('; ');
    return {
      runId: id,
      shell: mode,
      wrapped,
      startMarker: `===RO_RES:${id}:`,
      endMarker: `===RO_END:${id}===`,
    };
  }

  if (mode === 'linux-copy') {
    const normalized = cmdStr.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const cmdB64 = Buffer.from(normalized, 'utf8').toString('base64');
    const wrapped = [
      `__ro_id='${id}'`,
      `__ro_s="/tmp/ro_\${__ro_id}.sh"`,
      `__ro_f="/tmp/ro_\${__ro_id}.log"`,
      `printf '%s' '${cmdB64}' | base64 -d >"$__ro_s"`,
      `( . "$__ro_s" ) >"$__ro_f" 2>&1`,
      `__ro_ec=$?`,
      `rm -f "$__ro_s"`,
      `__ro_sz=$(wc -c <"$__ro_f" | tr -d ' ')`,
      `{ printf '\\n%s%s:%d===\\n' '===RO_RES:' "$__ro_id" "$__ro_ec"; if [ "\${__ro_sz:-0}" -gt ${limit} ]; then head -c ${headBytes} "$__ro_f"; printf '\\n... [TRUNCATED %d bytes; full log: %s] ...\\n' "$__ro_sz" "$__ro_f"; tail -c ${tailBytes} "$__ro_f"; else cat "$__ro_f"; rm -f "$__ro_f"; fi; printf '\\n%s%s===\\n' '===RO_END:' "$__ro_id"; }`,
      `unset __ro_id __ro_s __ro_f __ro_ec __ro_sz`,
    ].join('; ');
    return {
      runId: id,
      shell: mode,
      wrapped,
      startMarker: `===RO_RES:${id}:`,
      endMarker: `===RO_END:${id}===`,
    };
  }

  // powershell
  const cmdB64 = Buffer.from(cmdStr, 'utf8').toString('base64');
  const wrapped = [
    `$__ro_id='${id}'`,
    `$__ro_ec=0`,
    `$global:LASTEXITCODE=0`,
    `try { $__ro_c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cmdB64}')); $__ro_o=(Invoke-Expression $__ro_c 2>&1 | Out-String); if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) { $__ro_ec=[int]$LASTEXITCODE } elseif (-not $?) { $__ro_ec=1 } } catch { $__ro_o=($_ | Out-String); $__ro_ec=1 }`,
    `$__ro_o=$__ro_o.TrimEnd("\`r","\`n")`,
    `$__ro_bytes=[Text.Encoding]::UTF8.GetBytes($__ro_o)`,
    `if ($__ro_bytes.Length -gt ${limit}) { $__ro_f=Join-Path $env:TEMP ('ro_'+$__ro_id+'.log'); [IO.File]::WriteAllBytes($__ro_f,$__ro_bytes); $__ro_o=[Text.Encoding]::UTF8.GetString($__ro_bytes,0,${headBytes})+"\`n... [TRUNCATED "+$__ro_bytes.Length+" bytes; full log: "+$__ro_f+"] ...\`n"+[Text.Encoding]::UTF8.GetString($__ro_bytes,$__ro_bytes.Length-${tailBytes},${tailBytes}) }`,
    `$__ro_msg=('{0}{1}:{2}===' -f '===RO_RES:',$__ro_id,$__ro_ec)+"\`n"+$__ro_o+"\`n"+('{0}{1}===' -f '===RO_END:',$__ro_id)`,
    `Set-Clipboard -Value $__ro_msg`,
    `Remove-Variable __ro_id,__ro_ec,__ro_c,__ro_o,__ro_bytes,__ro_f,__ro_msg -ErrorAction SilentlyContinue`,
  ].join('; ');

  return {
    runId: id,
    shell: mode,
    wrapped,
    startMarker: `===RO_RES:${id}:`,
    endMarker: `===RO_END:${id}===`,
  };
}

/**
 * Parse clipboard text for a matching remote-ops result envelope.
 * Accepts normal multiline output, empty output, negative/positive exit codes,
 * and CRLF or LF line endings.
 */
export function parseResultPayload(rawText, runId) {
  if (typeof rawText !== 'string' || !runId) {
    return { matched: false, exitCode: null, output: '' };
  }
  const escapedId = String(runId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match start header, optional body (may be empty), and end footer.
  const re = new RegExp(`===RO_RES:${escapedId}:(-?\\d+)===\\r?\\n([\\s\\S]*?)===RO_END:${escapedId}===`);
  const match = rawText.match(re);
  if (!match) {
    return { matched: false, exitCode: null, output: '' };
  }
  const exitCode = Number.parseInt(match[1], 10);
  let output = match[2];
  // Strip single trailing newline that separates body from ===RO_END:...===
  if (output.endsWith('\r\n')) output = output.slice(0, -2);
  else if (output.endsWith('\n')) output = output.slice(0, -1);
  return {
    matched: true,
    exitCode,
    output,
  };
}
