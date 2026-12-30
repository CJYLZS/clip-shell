import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendHistory,
  deleteProfile,
  getProfile,
  loadConfig,
  readHistory,
  setProfile,
  useProfile,
} from '../src/config.mjs';
import {
  buildCwdPrefix,
  buildWrappedCommand,
  checkDangerousCommand,
  formatOutput,
  generateRunId,
  isLocalWindowsShellWindow,
  normalizeShell,
  parseResultPayload,
  posixQuote,
} from '../src/protocol.mjs';

test('generateRunId returns 8 hex characters', () => {
  const id = generateRunId();
  assert.match(id, /^[0-9a-f]{8}$/);
});

test('normalizeShell handles aliases and rejects invalid modes', () => {
  assert.equal(normalizeShell('osc52'), 'linux-osc52');
  assert.equal(normalizeShell('linux'), 'linux-osc52');
  assert.equal(normalizeShell('copy'), 'linux-copy');
  assert.equal(normalizeShell('pwsh'), 'powershell');
  assert.throws(() => normalizeShell('fish-invalid'), /Unsupported shell mode/);
});

test('buildWrappedCommand never contains literal startMarker (no clipboard self-match)', () => {
  for (const shell of ['linux-osc52', 'linux-copy', 'powershell']) {
    const res = buildWrappedCommand({
      command: 'echo "你好 世界" && uname -a',
      runId: 'deadbeef',
      shell,
    });
    assert.equal(res.runId, 'deadbeef');
    assert.equal(res.startMarker, '===CS_RES:deadbeef:');
    assert.equal(res.endMarker, '===CS_END:deadbeef===');
    assert.equal(res.wrapped.includes('\n'), false, `${shell} command must be single-line`);
    assert.equal(res.wrapped.includes(res.startMarker), false, `${shell} must not embed literal startMarker`);
    assert.equal(res.wrapped.includes(res.endMarker), false, `${shell} must not embed literal endMarker`);
  }
});

test('buildWrappedCommand normalizes CRLF, uses child-shell isolation, and preserves heredoc/quotes/UTF-8', () => {
  const script = "\uFEFFset -euo pipefail\r\ncat <<'EOF'\r\nhello 'world' \"中文\" $VAR `tick` \\\r\nEOF\r\nexit 42\r\n";
  for (const shell of ['linux-osc52', 'linux-copy']) {
    const res = buildWrappedCommand({ command: script, runId: 'cafebabe', shell });
    assert.ok(res.wrapped.includes('bash "$__cs_s"'), `${shell} should execute script in child bash/sh`);
    assert.ok(res.wrapped.includes('printf "%s" "$2" | base64 -d >"$__cs_s"'), `${shell} should decode base64 payload into temp script`);
    const m = res.wrapped.match(/_ cafebabe ([A-Za-z0-9+/=]+)$/);
    assert.ok(m, `${shell} should pass base64 payload as $2 to sh -c`);
    const decoded = Buffer.from(m[1], 'base64').toString('utf8');
    assert.equal(decoded.includes('\r'), false, `${shell} must normalize CRLF to LF`);
    assert.equal(decoded.startsWith('\uFEFF'), false, `${shell} must strip UTF-8 BOM`);
    assert.ok(decoded.includes("hello 'world' \"中文\" $VAR `tick` \\"));
    assert.ok(decoded.includes('exit 42'));
  }
});

test('parseResultPayload handles normal, multiline, UTF-8, empty, non-zero, and unrelated text', () => {
  const ok = parseResultPayload('===CS_RES:a1b2c3d4:0===\nline1\n你好世界\n===CS_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(ok, { matched: true, exitCode: 0, output: 'line1\n你好世界' });

  const crlf = parseResultPayload('noise\r\n===CS_RES:a1b2c3d4:127===\r\ncmd not found\r\n===CS_END:a1b2c3d4===\r\ntail', 'a1b2c3d4');
  assert.deepEqual(crlf, { matched: true, exitCode: 127, output: 'cmd not found' });

  const empty = parseResultPayload('===CS_RES:a1b2c3d4:0===\n\n===CS_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(empty, { matched: true, exitCode: 0, output: '' });

  const emptyCompact = parseResultPayload('===CS_RES:a1b2c3d4:0===\n===CS_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(emptyCompact, { matched: true, exitCode: 0, output: '' });

  const neg = parseResultPayload('===CS_RES:a1b2c3d4:-1===\nerr\n===CS_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(neg, { matched: true, exitCode: -1, output: 'err' });

  const missWrongId = parseResultPayload('===CS_RES:00000000:0===\nhi\n===CS_END:00000000===', 'a1b2c3d4');
  assert.equal(missWrongId.matched, false);

  const missPlain = parseResultPayload('just random clipboard text', 'a1b2c3d4');
  assert.equal(missPlain.matched, false);
});

test('checkDangerousCommand flags destructive patterns and allows safe reads', () => {
  assert.equal(checkDangerousCommand('ls -la /tmp').dangerous, false);
  assert.equal(checkDangerousCommand('grep -rn "error" /var/log/syslog').dangerous, false);
  assert.equal(checkDangerousCommand('rm -rf /tmp/foo').dangerous, true);
  assert.equal(checkDangerousCommand('sudo rm -fr /var/data').dangerous, true);
  assert.equal(checkDangerousCommand('mkfs.ext4 /dev/sdb1').dangerous, true);
  assert.equal(checkDangerousCommand('dd if=/dev/zero of=/dev/sda bs=1M').dangerous, true);
  assert.equal(checkDangerousCommand('shutdown -h now').dangerous, true);
  assert.equal(checkDangerousCommand('reboot').dangerous, true);
  assert.equal(checkDangerousCommand('Remove-Item C:\\temp -Recurse -Force').dangerous, true);
  assert.equal(checkDangerousCommand('format C:').dangerous, true);
  assert.equal(checkDangerousCommand('chmod -R 777 /').dangerous, true);
});

test('config profiles and history round-trip with CLIP_SHELL_HOME', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-test-'));
  const prev = process.env.CLIP_SHELL_HOME;
  process.env.CLIP_SHELL_HOME = tmpDir;
  try {
    assert.deepEqual(loadConfig(), { defaultProfile: null, profiles: {} });

    setProfile('corp-rdp', { window: '10000001', shell: 'linux-osc52', paste: 'shift-insert' });
    setProfile('backup', { window: '10000002', shell: 'powershell', paste: 'ctrl-v' });

    const p1 = getProfile(null);
    assert.equal(p1.name, 'corp-rdp');
    assert.equal(p1.shell, 'linux-osc52');

    useProfile('backup');
    assert.equal(getProfile(null).name, 'backup');

    assert.equal(deleteProfile('backup'), true);
    assert.equal(deleteProfile('nonexistent'), false);
    assert.equal(getProfile(null).name, 'corp-rdp');

    appendHistory({ action: 'exec', status: 'ok', command: 'hostname', exitCode: 0, elapsedMs: 120 });
    appendHistory({ action: 'exec', status: 'nonzero', command: 'false', exitCode: 1, elapsedMs: 90 });
    const entries = readHistory(10);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].command, 'hostname');
    assert.equal(entries[1].exitCode, 1);
  } finally {
    if (prev === undefined) delete process.env.CLIP_SHELL_HOME;
    else process.env.CLIP_SHELL_HOME = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---- Stage 1: polyglot guard, cwd, truncation & safety helpers ----

function extractInnerScript(wrapped) {
  const prefix = `: && [ -d /proc ] && sh -c '`;
  assert.ok(wrapped.startsWith(prefix), `wrapped must start with polyglot guard prefix, got: ${wrapped.slice(0, 60)}`);
  const end = wrapped.indexOf(`' _ `);
  assert.ok(end > prefix.length, 'wrapped must close sh -c body before _ args');
  return wrapped.slice(prefix.length, end);
}

function decodeWrapped(wrapped) {
  const m = wrapped.match(/_ [^\s]+ ([A-Za-z0-9+/=]*)$/);
  assert.ok(m, 'wrapped should end with <runId> <base64> args');
  return Buffer.from(m[1], 'base64').toString('utf8');
}

test('posixQuote and buildCwdPrefix handle spaces, quotes, ~, and ~/sub', () => {
  assert.equal(posixQuote(''), `''`);
  assert.equal(posixQuote('abc'), `'abc'`);
  assert.equal(posixQuote('a b'), `'a b'`);
  assert.equal(posixQuote("a'b"), "'a'\"'\"'b'");
  assert.equal(posixQuote(null), `''`);
  assert.equal(posixQuote(undefined), `''`);
  assert.equal(posixQuote(123), `'123'`);

  assert.equal(buildCwdPrefix(null), '');
  assert.equal(buildCwdPrefix(undefined), '');
  assert.equal(buildCwdPrefix(''), '');
  assert.equal(buildCwdPrefix('   '), '');
  assert.equal(buildCwdPrefix('~'), 'cd "$HOME" || exit 1\n');
  assert.equal(buildCwdPrefix('~/sub'), "cd \"$HOME/\"'sub' || exit 1\n");
  assert.equal(buildCwdPrefix('~/sub dir'), "cd \"$HOME/\"'sub dir' || exit 1\n");
  assert.equal(buildCwdPrefix('/tmp/a b'), "cd -- '/tmp/a b' || exit 1\n");
  assert.equal(buildCwdPrefix("-weird'path"), "cd -- '-weird'\"'\"'path' || exit 1\n");
  // Exact path preserved (only empty/whitespace-only is skipped).
  assert.equal(buildCwdPrefix(' /tmp/x '), "cd -- ' /tmp/x ' || exit 1\n");
});

test('buildWrappedCommand polyglot guard shape, no single quotes inside sh -c body, cwd/rawEol/truncate options', () => {
  for (const shell of ['linux-osc52', 'linux-copy']) {
    const res = buildWrappedCommand({ command: 'echo hi', runId: 'deadbeef', shell });
    assert.ok(res.wrapped.startsWith(`: && [ -d /proc ] && sh -c '`), `${shell} must start with polyglot guard`);
    assert.equal(res.wrapped.includes(res.startMarker), false, `${shell} must not embed literal startMarker`);
    assert.equal(res.wrapped.includes(res.endMarker), false, `${shell} must not embed literal endMarker`);
    assert.equal(res.wrapped.includes('\n'), false, `${shell} must be single-line`);

    const inner = extractInnerScript(res.wrapped);
    assert.equal(inner.includes(`'`), false, `${shell} inner sh -c body must contain NO single quotes`);
    assert.ok(inner.includes('case "$(uname -s 2>/dev/null)" in Linux*) ;; *) exit 0 ;; esac; '), `${shell} must include uname Linux guard by default`);
    assert.ok(inner.includes('__cs_id="$1"; __cs_s="/tmp/cs_${__cs_id}.sh"; __cs_f="/tmp/cs_${__cs_id}.log"; '), `${shell} must set temp paths from $1`);
    assert.ok(inner.includes('printf "%s" "$2" | base64 -d >"$__cs_s"; '), `${shell} must decode $2`);
    assert.ok(inner.includes('if command -v bash >/dev/null 2>&1; then bash "$__cs_s"; else sh "$__cs_s"; fi >"$__cs_f" 2>&1; __cs_ec=$?; rm -f "$__cs_s"; '), `${shell} must execute via child bash/sh`);
    assert.ok(inner.includes('__cs_sz=$(wc -c <"$__cs_f" | tr -d " "); '), `${shell} must measure log size`);
    assert.ok(inner.includes('%s%s:%d===') && inner.includes('"===CS_RES:" "$__cs_id" "$__cs_ec"'), `${shell} must build start marker dynamically`);
    assert.equal(decodeWrapped(res.wrapped), 'echo hi');

    const noGuard = buildWrappedCommand({ command: 'echo hi', runId: 'deadbeef', shell, allowNonLinux: true });
    assert.equal(extractInnerScript(noGuard.wrapped).includes('uname -s'), false, `${shell} allowNonLinux must omit uname guard`);
  }

  // linux-osc52 framing / OSC 52 specifics.
  const osc = buildWrappedCommand({ command: 'echo hi', runId: 'deadbeef', shell: 'linux-osc52' });
  const oscInner = extractInnerScript(osc.wrapped);
  assert.ok(oscInner.includes('__cs_p=$({ printf "%s%s:%d===\\n"'), 'osc52 must frame into __cs_p');
  assert.ok(oscInner.includes('} | base64 | tr -d "\\r\\n"); '), 'osc52 must base64-frame output');
  assert.ok(oscInner.includes('printf "\\n%s%s===" "===CS_END:" "$__cs_id";'), 'osc52 must build end marker dynamically without trailing newline');
  assert.ok(oscInner.includes('if [ -n "${TMUX:-}" ]; then printf "\\033Ptmux;\\033\\033]52;c;%s\\007\\033\\\\" "$__cs_p"; else printf "\\033]52;c;%s\\007" "$__cs_p"; fi;'), 'osc52 must emit OSC 52 with TMUX passthrough');

  // linux-copy framing: leading newline before start header, trailing newline after end marker.
  const copyInner = extractInnerScript(buildWrappedCommand({ command: 'echo hi', runId: 'deadbeef', shell: 'linux-copy' }).wrapped);
  assert.ok(copyInner.includes('printf "\\n%s%s:%d===\\n" "===CS_RES:" "$__cs_id" "$__cs_ec"; '), 'linux-copy must prefix start header with newline');
  assert.ok(copyInner.includes('printf "\\n%s%s===\\n" "===CS_END:" "$__cs_id";'), 'linux-copy must suffix end marker with newline');

  // cwd is prepended to the encoded script body.
  assert.equal(
    decodeWrapped(buildWrappedCommand({ command: 'pwd', runId: 'deadbeef', shell: 'linux-copy', cwd: '/tmp/a b' }).wrapped),
    "cd -- '/tmp/a b' || exit 1\npwd",
  );
  assert.equal(
    decodeWrapped(buildWrappedCommand({ command: 'pwd', runId: 'deadbeef', shell: 'linux-osc52', cwd: '~/sub dir' }).wrapped),
    "cd \"$HOME/\"'sub dir' || exit 1\npwd",
  );
  assert.equal(
    decodeWrapped(buildWrappedCommand({ command: 'pwd', runId: 'deadbeef', shell: 'linux-copy', cwd: '' }).wrapped),
    'pwd',
  );

  // EOL handling: default normalizes, rawEol preserves.
  const crlf = 'echo a\r\necho b\r\n';
  const dflt = decodeWrapped(buildWrappedCommand({ command: crlf, runId: 'deadbeef', shell: 'linux-copy' }).wrapped);
  assert.equal(dflt.includes('\r'), false);
  assert.equal(dflt, 'echo a\necho b\n');
  const raw = decodeWrapped(buildWrappedCommand({ command: crlf, runId: 'deadbeef', shell: 'linux-copy', rawEol: true }).wrapped);
  assert.equal(raw, crlf);

  // Truncate modes: invalid throws; valid modes embed the right fragments.
  assert.throws(() => buildWrappedCommand({ command: 'echo x', truncate: 'bogus' }), /Invalid truncate mode/);
  const mid = extractInnerScript(buildWrappedCommand({ command: 'echo x', runId: 'deadbeef', shell: 'linux-copy', maxBytes: 300, truncate: 'middle' }).wrapped);
  assert.ok(mid.includes('if [ "${__cs_sz:-0}" -gt 300 ]; then head -c 128 "$__cs_f"; printf "\\n... [TRUNCATED %d bytes; full log: %s] ...\\n" "$__cs_sz" "$__cs_f"; tail -c 172 "$__cs_f"; else cat "$__cs_f"; rm -f "$__cs_f"; fi; '), 'middle must keep 40% head / 60% tail');
  const tail = extractInnerScript(buildWrappedCommand({ command: 'echo x', runId: 'deadbeef', shell: 'linux-copy', maxBytes: 300, truncate: 'tail' }).wrapped);
  assert.ok(tail.includes('printf "... [TRUNCATED %d bytes; showing tail %d bytes; full log: %s] ...\\n" "$__cs_sz" 300 "$__cs_f"; tail -c 300 "$__cs_f";'), 'tail must show trailing bytes');
  const head = extractInnerScript(buildWrappedCommand({ command: 'echo x', runId: 'deadbeef', shell: 'linux-copy', maxBytes: 300, truncate: 'head' }).wrapped);
  assert.ok(head.includes('head -c 300 "$__cs_f"; printf "\\n... [TRUNCATED %d bytes; showing head %d bytes; full log: %s] ...\\n" "$__cs_sz" 300 "$__cs_f";'), 'head must show leading bytes');
});

test('formatOutput covers no-truncate, middle, tail, and head', () => {
  assert.deepEqual(formatOutput('short'), { text: 'short', truncated: false, originalChars: 5 });
  assert.deepEqual(formatOutput(null), { text: '', truncated: false, originalChars: 0 });
  assert.deepEqual(formatOutput('abc', { maxChars: 3 }), { text: 'abc', truncated: false, originalChars: 3 });
  assert.equal(formatOutput('x'.repeat(100), { maxChars: 0 }).truncated, false);
  assert.equal(formatOutput('x'.repeat(100), { maxChars: Infinity }).truncated, false);
  assert.equal(formatOutput('x'.repeat(100), { maxChars: -5 }).truncated, false);

  const s = 'A'.repeat(100) + 'B'.repeat(100) + 'C'.repeat(100); // 300 chars
  const banner = '\n... [TRUNCATED 200 chars of 300] ...\n';
  assert.deepEqual(
    formatOutput(s, { maxChars: 100, truncate: 'middle' }),
    { text: 'A'.repeat(40) + banner + 'C'.repeat(60), truncated: true, originalChars: 300 },
  );
  assert.deepEqual(
    formatOutput(s, { maxChars: 100, truncate: 'tail' }),
    { text: banner + 'C'.repeat(100), truncated: true, originalChars: 300 },
  );
  assert.deepEqual(
    formatOutput(s, { maxChars: 100, truncate: 'head' }),
    { text: 'A'.repeat(100) + banner, truncated: true, originalChars: 300 },
  );
  assert.throws(() => formatOutput(s, { maxChars: 100, truncate: 'bogus' }), /Invalid truncate mode/);
});

test('isLocalWindowsShellWindow covers cmd/powershell/pwsh and rejects other windows', () => {
  for (const processName of ['cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe', 'PWSH.EXE', 'Cmd', 'POWERshell']) {
    assert.equal(isLocalWindowsShellWindow({ processName }), true, processName);
  }
  for (const win of [
    { processName: 'rustdesk' },
    { processName: 'rustdesk.exe' },
    { processName: 'mstsc' },
    { processName: 'mstsc.exe' },
    { processName: '' },
    { processName: undefined },
    {},
    null,
    undefined,
  ]) {
    assert.equal(isLocalWindowsShellWindow(win), false, JSON.stringify(win));
  }
});

function guardSideEffectPath() {
  const p = path.join(os.tmpdir(), `cs-guard-${process.pid}-${generateRunId()}.txt`);
  fs.rmSync(p, { force: true });
  return p;
}

test('real cmd.exe /c executes zero statements from polyglot guard', () => {
  const sidePath = guardSideEffectPath();
  try {
    const { wrapped } = buildWrappedCommand({
      command: `echo PWNED > "${sidePath}"`,
      runId: generateRunId(),
      shell: 'linux-copy',
    });
    const r = spawnSync('cmd.exe', ['/c', wrapped], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    assert.equal(r.error, undefined);
    assert.equal(fs.existsSync(sidePath), false, 'cmd.exe /c must create NO side-effect file');
  } finally {
    fs.rmSync(sidePath, { force: true });
  }
});

test('real interactive cmd.exe /Q stdin executes zero statements from polyglot guard', () => {
  const sidePath = guardSideEffectPath();
  try {
    const { wrapped } = buildWrappedCommand({
      command: `echo PWNED > "${sidePath}"`,
      runId: generateRunId(),
      shell: 'linux-copy',
    });
    const r = spawnSync('cmd.exe', ['/Q'], { input: `${wrapped}\r\n`, encoding: 'utf8', timeout: 20000, windowsHide: true });
    assert.equal(r.error, undefined);
    assert.equal(fs.existsSync(sidePath), false, 'interactive cmd.exe must create NO side-effect file');
    assert.equal(String(r.stdout ?? '').includes('PWNED'), false);
  } finally {
    fs.rmSync(sidePath, { force: true });
  }
});

test('real powershell.exe -Command fails with ParserError and executes zero statements', () => {
  const sidePath = guardSideEffectPath();
  try {
    const { wrapped } = buildWrappedCommand({
      command: `echo PWNED > "${sidePath}"`,
      runId: generateRunId(),
      shell: 'linux-copy',
    });
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', wrapped], { encoding: 'utf8', timeout: 30000, windowsHide: true });
    assert.equal(r.error, undefined);
    assert.notEqual(r.status, 0, 'powershell must exit non-zero on the polyglot guard');
    assert.match(`${r.stdout ?? ''}\n${r.stderr ?? ''}`, /ParserError/);
    assert.equal(fs.existsSync(sidePath), false, 'powershell.exe must create NO side-effect file');
  } finally {
    fs.rmSync(sidePath, { force: true });
  }
});

// WSL detection: skip cleanly when wsl.exe or any distro is unavailable.
function detectWslDistro() {
  let r;
  try {
    r = spawnSync('wsl.exe', ['--list', '--quiet'], { encoding: 'buffer', timeout: 30000, windowsHide: true });
  } catch {
    return null;
  }
  if (!r || r.error || r.status !== 0 || !r.stdout) return null;
  const text = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf16le') : String(r.stdout);
  const distros = text.split(/\r?\n/).map((x) => x.replace(/\0/g, '').trim()).filter(Boolean);
  if (!distros.length) return null;
  return distros.includes('Ubuntu-24.04') ? 'Ubuntu-24.04' : distros[0];
}

const WSL_DISTRO = detectWslDistro();

function runWslSh(script) {
  // --exec runs sh directly (no default-shell command-line reconstruction), so
  // argv quoting reaches `sh -c` intact on hosts whose default WSL shell is not POSIX sh.
  return spawnSync('wsl.exe', ['-d', WSL_DISTRO, '--exec', 'sh', '-c', script], { encoding: 'utf8', timeout: 60000, windowsHide: true });
}

function runLinuxCopyInWsl(opts) {
  const b = buildWrappedCommand({ shell: 'linux-copy', ...opts });
  const r = runWslSh(b.wrapped);
  const out = String(r.stdout ?? '');
  return { b, r, out, parsed: parseResultPayload(out, b.runId) };
}

function cleanupWslTemp(runId) {
  if (!WSL_DISTRO || !/^[A-Za-z0-9_-]+$/.test(runId)) return;
  try {
    runWslSh(`rm -f /tmp/cs_${runId}.log /tmp/cs_${runId}.sh`);
  } catch {
    // best-effort cleanup
  }
}

test('wsl linux-copy: multiline UTF-8, heredoc, quotes, and exit 42', (t) => {
  if (!WSL_DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  const runId = generateRunId();
  try {
    const line = "hello 'world' \"中文\" $VAR `tick` \\";
    const script = [`cat <<'EOF'`, line, 'EOF', "printf '你好世界\\n'", 'exit 42'].join('\n') + '\n';
    const { parsed, r } = runLinuxCopyInWsl({ command: script, runId });
    assert.equal(r.error, undefined);
    assert.equal(parsed.matched, true, `expected framed result, stdout was: ${JSON.stringify(String(r.stdout ?? '').slice(0, 300))}`);
    assert.equal(parsed.exitCode, 42);
    assert.ok(parsed.output.includes(line), `output must contain heredoc line, got: ${parsed.output}`);
    assert.ok(parsed.output.includes('你好世界'), `output must contain UTF-8 text, got: ${parsed.output}`);
  } finally {
    cleanupWslTemp(runId);
  }
});

test('wsl linux-copy: cwd changes working directory before command runs', (t) => {
  if (!WSL_DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  const runId = generateRunId();
  const dir = `/tmp/cs-cwd-${runId} sub`;
  try {
    const setup = runWslSh(`mkdir -p -- ${posixQuote(dir)}`);
    assert.equal(setup.status, 0, `mkdir setup failed: ${setup.stderr ?? ''}`);
    const { parsed, r } = runLinuxCopyInWsl({ command: 'pwd', runId, cwd: dir });
    assert.equal(r.error, undefined);
    assert.equal(parsed.exitCode, 0, `stdout was: ${JSON.stringify(String(r.stdout ?? '').slice(0, 300))}`);
    assert.equal(parsed.output.trim(), dir);
  } finally {
    try {
      runWslSh(`rm -rf -- ${posixQuote(dir)}`);
    } catch {
      // best-effort cleanup
    }
    cleanupWslTemp(runId);
  }
});

test('wsl linux-copy: truncate middle/tail/head are accurate and leave the full log', (t) => {
  if (!WSL_DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  const gen = "printf 'A%.0s' $(seq 1 200); printf 'M%.0s' $(seq 1 500); printf 'T%.0s' $(seq 1 200)"; // 900 bytes
  for (const mode of ['middle', 'tail', 'head']) {
    const runId = generateRunId();
    try {
      const { parsed, r } = runLinuxCopyInWsl({ command: gen, runId, maxBytes: 300, truncate: mode });
      assert.equal(r.error, undefined);
      assert.equal(parsed.matched, true, `${mode}: expected framed result, stdout was: ${JSON.stringify(String(r.stdout ?? '').slice(0, 300))}`);
      assert.equal(parsed.exitCode, 0, `${mode}: exit code`);

      const logPath = `/tmp/cs_${runId}.log`;
      const logCheck = runWslSh(`test -f ${posixQuote(logPath)} && wc -c < ${posixQuote(logPath)}`);
      assert.equal(logCheck.status, 0, `${mode}: full log must exist at ${logPath}`);
      assert.equal(String(logCheck.stdout ?? '').trim(), '900', `${mode}: full log must contain all 900 bytes`);

      if (mode === 'middle') {
        assert.ok(parsed.output.startsWith('A'.repeat(128)), 'middle: must start with 128 head bytes');
        assert.equal(parsed.output[128], '\n', 'middle: banner must follow head bytes');
        assert.ok(parsed.output.includes(`\n... [TRUNCATED 900 bytes; full log: ${logPath}] ...\n`), 'middle: banner must name full log');
        assert.ok(parsed.output.endsWith('T'.repeat(172)), 'middle: must end with 172 tail bytes');
        assert.equal(parsed.output[parsed.output.length - 173], '\n', 'middle: banner must precede tail bytes');
      } else if (mode === 'tail') {
        const banner = `... [TRUNCATED 900 bytes; showing tail 300 bytes; full log: ${logPath}] ...\n`;
        assert.ok(parsed.output.startsWith(banner), 'tail: must start with banner');
        const kept = parsed.output.slice(banner.length);
        assert.equal(kept.length, 300, 'tail: must keep exactly 300 bytes');
        assert.equal(kept[99], 'M', 'tail: kept bytes must be the final 300 of the stream');
        assert.ok(kept.endsWith('T'.repeat(200)), 'tail: must end with final segment');
      } else {
        assert.ok(parsed.output.startsWith('A'.repeat(200) + 'M'.repeat(100)), 'head: must start with first 300 bytes');
        assert.ok(parsed.output.endsWith(`\n... [TRUNCATED 900 bytes; showing head 300 bytes; full log: ${logPath}] ...\n`), 'head: must end with banner');
      }
    } finally {
      cleanupWslTemp(runId);
    }
  }
});

test('wsl linux-copy: rawEol preserves CRLF while default normalizes to LF', (t) => {
  if (!WSL_DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  const script = "printf '%s' 'A\r\nB'\r\n";
  const dfltId = generateRunId();
  const rawId = generateRunId();
  try {
    const dflt = runLinuxCopyInWsl({ command: script, runId: dfltId });
    assert.equal(dflt.parsed.matched, true, `default: stdout was ${JSON.stringify(dflt.out.slice(0, 200))}`);
    assert.equal(dflt.parsed.output, 'A\nB');
    const raw = runLinuxCopyInWsl({ command: script, runId: rawId, rawEol: true });
    assert.equal(raw.parsed.matched, true, `rawEol: stdout was ${JSON.stringify(raw.out.slice(0, 200))}`);
    assert.equal(raw.parsed.output, 'A\r\nB');
  } finally {
    cleanupWslTemp(dfltId);
    cleanupWslTemp(rawId);
  }
});
