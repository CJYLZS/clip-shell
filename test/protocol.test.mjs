import assert from 'node:assert/strict';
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
  buildWrappedCommand,
  checkDangerousCommand,
  generateRunId,
  normalizeShell,
  parseResultPayload,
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
    assert.equal(res.startMarker, '===RO_RES:deadbeef:');
    assert.equal(res.endMarker, '===RO_END:deadbeef===');
    assert.equal(res.wrapped.includes('\n'), false, `${shell} command must be single-line`);
    assert.equal(res.wrapped.includes(res.startMarker), false, `${shell} must not embed literal startMarker`);
    assert.equal(res.wrapped.includes(res.endMarker), false, `${shell} must not embed literal endMarker`);
  }
});

test('buildWrappedCommand normalizes CRLF, uses subshell isolation, and preserves heredoc/quotes/UTF-8', () => {
  const script = "\uFEFFset -euo pipefail\r\ncat <<'EOF'\r\nhello 'world' \"中文\" $VAR `tick` \\\r\nEOF\r\nexit 42\r\n";
  for (const shell of ['linux-osc52', 'linux-copy']) {
    const res = buildWrappedCommand({ command: script, runId: 'cafebabe', shell });
    assert.ok(res.wrapped.includes('( . "$__ro_s" )'), `${shell} should execute script in subshell`);
    const m = res.wrapped.match(/printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d >"\$__ro_s"/);
    assert.ok(m, `${shell} should decode base64 payload into temp script`);
    const decoded = Buffer.from(m[1], 'base64').toString('utf8');
    assert.equal(decoded.includes('\r'), false, `${shell} must normalize CRLF to LF`);
    assert.equal(decoded.startsWith('\uFEFF'), false, `${shell} must strip UTF-8 BOM`);
    assert.ok(decoded.includes("hello 'world' \"中文\" $VAR `tick` \\"));
    assert.ok(decoded.includes('exit 42'));
  }
});

test('parseResultPayload handles normal, multiline, UTF-8, empty, non-zero, and unrelated text', () => {
  const ok = parseResultPayload('===RO_RES:a1b2c3d4:0===\nline1\n你好世界\n===RO_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(ok, { matched: true, exitCode: 0, output: 'line1\n你好世界' });

  const crlf = parseResultPayload('noise\r\n===RO_RES:a1b2c3d4:127===\r\ncmd not found\r\n===RO_END:a1b2c3d4===\r\ntail', 'a1b2c3d4');
  assert.deepEqual(crlf, { matched: true, exitCode: 127, output: 'cmd not found' });

  const empty = parseResultPayload('===RO_RES:a1b2c3d4:0===\n\n===RO_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(empty, { matched: true, exitCode: 0, output: '' });

  const emptyCompact = parseResultPayload('===RO_RES:a1b2c3d4:0===\n===RO_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(emptyCompact, { matched: true, exitCode: 0, output: '' });

  const neg = parseResultPayload('===RO_RES:a1b2c3d4:-1===\nerr\n===RO_END:a1b2c3d4===', 'a1b2c3d4');
  assert.deepEqual(neg, { matched: true, exitCode: -1, output: 'err' });

  const missWrongId = parseResultPayload('===RO_RES:00000000:0===\nhi\n===RO_END:00000000===', 'a1b2c3d4');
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

test('config profiles and history round-trip with REMOTE_OPS_HOME', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-ops-test-'));
  const prev = process.env.REMOTE_OPS_HOME;
  process.env.REMOTE_OPS_HOME = tmpDir;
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
    if (prev === undefined) delete process.env.REMOTE_OPS_HOME;
    else process.env.REMOTE_OPS_HOME = prev;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
