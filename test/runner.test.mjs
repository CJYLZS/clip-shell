import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setProfile } from '../src/config.mjs';
import { computeEnterDelayMs, execCommand, listWindows, parseTargetSpec, resolveSshConfig } from '../src/runner.mjs';

function withTempHome(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-runner-test-'));
  const prev = process.env.CLIP_SHELL_HOME;
  process.env.CLIP_SHELL_HOME = tmpDir;
  const restore = () => {
    if (prev === undefined) delete process.env.CLIP_SHELL_HOME;
    else process.env.CLIP_SHELL_HOME = prev;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  return Promise.resolve()
    .then(() => fn(tmpDir))
    .then((v) => { restore(); return v; }, (e) => { restore(); throw e; });
}

test('parseTargetSpec precedence: hwnd > profile > window > target (hwnd:/profile/pattern) > default', () =>
  withTempHome(async () => {
    setProfile('corp-rdp', { window: 'CorpWindow', shell: 'linux-copy' });
    setProfile('backup-2', { hwnd: 12345, shell: 'linux-osc52' });

    assert.deepEqual(
      parseTargetSpec({ hwnd: 777, profile: 'corp-rdp', window: 'X', target: 'backup-2' }),
      { kind: 'hwnd', hwnd: 777, profileName: 'corp-rdp' },
    );
    assert.deepEqual(
      parseTargetSpec({ profile: 'corp-rdp', window: 'X', target: 'hwnd:5' }),
      { kind: 'profile', profileName: 'corp-rdp' },
    );
    assert.deepEqual(
      parseTargetSpec({ window: 'My RustDesk', target: 'corp-rdp' }),
      { kind: 'window', window: 'My RustDesk' },
    );
    assert.deepEqual(parseTargetSpec({ target: 'hwnd:4242' }), { kind: 'hwnd', hwnd: 4242 });
    assert.equal(parseTargetSpec({ target: 'HWND:99' }).hwnd, 99);
    assert.deepEqual(parseTargetSpec({ target: 'corp-rdp' }), { kind: 'profile', profileName: 'corp-rdp' });
    assert.deepEqual(parseTargetSpec({ target: 'backup-2' }), { kind: 'profile', profileName: 'backup-2' });
    assert.deepEqual(parseTargetSpec({ target: '123456789' }), { kind: 'window', window: '123456789' });
    assert.equal(parseTargetSpec({ target: '/corp.*/i' }).kind, 'window');
    assert.deepEqual(parseTargetSpec({}), { kind: 'default' });
    assert.deepEqual(parseTargetSpec({ target: '   ' }), { kind: 'default' });
  }));

test('resolveSshConfig parses ssh formats, explicit port wins, defaults apply', () => {
  const a = resolveSshConfig({ ssh: 'alice@example.com' });
  assert.equal(a.target, 'alice@example.com');
  assert.equal(a.sshPort, 22);
  assert.equal(a.sshTaskName, 'ClipShellDaemon');
  assert.equal(a.sshConnectTimeoutSec, 5);
  assert.equal(a.sshStrictHostKeyChecking, 'accept-new');
  assert.equal(a.sshKey, 'alice@example.com:22|default');

  const b = resolveSshConfig({ ssh: 'bob@h.example:2222' });
  assert.equal(b.target, 'bob@h.example');
  assert.equal(b.sshPort, 2222);

  const c = resolveSshConfig({ ssh: 'ssh://carol@h.example:2200/path' });
  assert.equal(c.target, 'carol@h.example');
  assert.equal(c.sshPort, 2200);

  const d = resolveSshConfig({ ssh: 'erin@h.example:1111', sshPort: 2222 });
  assert.equal(d.target, 'erin@h.example');
  assert.equal(d.sshPort, 2222, 'explicit sshPort overrides parsed port');
});

test('resolveSshConfig merges profile values under explicit opts and requires ssh', () => {
  const profile = { ssh: 'prof@h.example', sshPort: 2201, sshIdentity: 'prof-key', sshTaskName: 'ProfTask' };
  const merged = resolveSshConfig({ sshPort: 2299 }, profile);
  assert.equal(merged.target, 'prof@h.example');
  assert.equal(merged.sshPort, 2299, 'explicit opts win over profile');
  assert.equal(merged.sshIdentity, 'prof-key');
  assert.equal(merged.sshTaskName, 'ProfTask');

  assert.throws(
    () => resolveSshConfig({}, null),
    (e) => e.code === 'SSH_REQUIRED' && /SSH target is required/.test(e.message),
  );
  assert.throws(
    () => resolveSshConfig({ ssh: '  ' }, {}),
    (e) => e.code === 'SSH_REQUIRED',
  );
});

function mockCtx(overrides = {}) {
  return {
    target: { hwnd: 111, processName: 'powershell', title: 'Windows PowerShell', pid: 1 },
    profile: null,
    spec: { kind: 'default' },
    sshConfig: { ssh: 'user@host', target: 'user@host', sshPort: 22 },
    shell: 'linux-osc52',
    pasteMode: 'shift-insert',
    pasteDelayMs: 350,
    enterDelayMs: 50,
    cwd: null,
    allowNonLinux: false,
    forceWindow: false,
    copyKeys: null,
    ...overrides,
  };
}

test('execCommand blocks local Windows shell windows for Linux shells before touching the bridge', () =>
  withTempHome(async (tmpDir) => {
    let bridgeCalled = false;
    const res = await execCommand({
      command: 'echo should-not-run',
      _resolveTarget: async () => mockCtx(),
      _execBridge: async () => {
        bridgeCalled = true;
        return { ok: true, rawClipboard: '', elapsedMs: 1 };
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.blocked, true);
    assert.equal(res.code, 'LOCAL_WINDOWS_SHELL_BLOCKED');
    assert.equal(res.window.processName, 'powershell');
    assert.match(res.hint, /RustDesk\/RDP window/);
    assert.match(res.hint, /--force-window/);
    assert.equal(bridgeCalled, false, 'bridge/clipboard must not be touched');

    const histLines = fs.readFileSync(path.join(tmpDir, 'history.jsonl'), 'utf8').trim().split('\n');
    const last = JSON.parse(histLines[histLines.length - 1]);
    assert.equal(last.status, 'blocked');
    assert.equal(last.code, 'LOCAL_WINDOWS_SHELL_BLOCKED');
  }));

test('execCommand forceWindow bypasses local-shell guard; clipboardCleaned/outFile/sshConfig pass through', () =>
  withTempHome(async (tmpDir) => {
    const fakeSsh = { ssh: 'user@host', target: 'user@host', sshPort: 22 };
    let seenBridgeOpts = null;
    const framed = (bridgeOpts) =>
      `${bridgeOpts.startMarker}0===\nhello\nout\n${bridgeOpts.endMarker}`;
    const res = await execCommand({
      command: 'echo hello',
      outFile: path.join(tmpDir, 'nested', 'deep', 'out.txt'),
      _resolveTarget: async () => mockCtx({ forceWindow: true, sshConfig: fakeSsh }),
      _execBridge: async (bridgeOpts) => {
        seenBridgeOpts = bridgeOpts;
        return {
          ok: true,
          rawClipboard: framed(bridgeOpts),
          clipboardSource: 'local',
          clipboardCleaned: 'restored',
          elapsedMs: 7,
        };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.output, 'hello\nout');
    assert.equal(res.clipboardCleaned, 'restored');
    assert.equal(res.clipboardSource, 'local');
    assert.equal(res.outFile, path.join(tmpDir, 'nested', 'deep', 'out.txt'));
    assert.equal(res.outBytes, Buffer.byteLength('hello\nout', 'utf8'));
    assert.equal(res.tailLines, 'hello\nout');
    assert.equal(fs.readFileSync(res.outFile, 'utf8'), 'hello\nout');
    assert.equal(seenBridgeOpts.sshConfig, fakeSsh, 'ctx.sshConfig must reach the bridge');
    assert.equal('focusClick' in seenBridgeOpts, false);
    assert.equal('clipboardReadCmd' in seenBridgeOpts, false);

    const psRes = await execCommand({
      command: 'Write-Output hi',
      _resolveTarget: async () => mockCtx({ shell: 'powershell' }),
      _execBridge: async (bridgeOpts) => ({
        ok: true,
        rawClipboard: framed(bridgeOpts),
        elapsedMs: 3,
      }),
    });
    assert.equal(psRes.ok, true);
    assert.equal(psRes.output, 'hello\nout');
  }));

test('execCommand without SSH fails immediately with SSH_REQUIRED', () =>
  withTempHome(async () => {
    await assert.rejects(
      execCommand({ command: 'echo hi' }),
      (e) => e.code === 'SSH_REQUIRED',
    );
  }));

test('execCommand rejects right-click paste mode with USAGE_ERROR (real resolveTarget path)', () =>
  withTempHome(async () => {
    await assert.rejects(
      execCommand({ command: 'echo hi', ssh: 'user@host', hwnd: 42, paste: 'right-click' }),
      (e) => e.code === 'USAGE_ERROR',
    );
  }));

test('execCommand rejects invalid paste mode from resolved ctx with USAGE_ERROR', () =>
  withTempHome(async () => {
    let bridgeCalled = false;
    await assert.rejects(
      execCommand({
        command: 'echo hi',
        _resolveTarget: async () => mockCtx({ forceWindow: true, pasteMode: 'right-click' }),
        _execBridge: async () => { bridgeCalled = true; return { ok: true }; },
      }),
      (e) => e.code === 'USAGE_ERROR',
    );
    assert.equal(bridgeCalled, false);
  }));

const UNREACHABLE = {
  ssh: 'rookie@127.0.0.1',
  sshPort: 1,
  sshConnectTimeoutSec: 3,
  sshStrictHostKeyChecking: 'no',
};

test('listWindows with unreachable SSH port fails with SSH_UNREACHABLE', () =>
  withTempHome(async () => {
    await assert.rejects(
      listWindows({ ...UNREACHABLE }),
      (e) => e.code === 'SSH_UNREACHABLE',
    );
  }));

test('execCommand with unreachable SSH port fails with SSH_UNREACHABLE', () =>
  withTempHome(async () => {
    await assert.rejects(
      execCommand({ command: 'echo hi', hwnd: 42, ...UNREACHABLE }),
      (e) => e.code === 'SSH_UNREACHABLE',
    );
  }));

test('computeEnterDelayMs: short payloads keep base delay, long payloads widen ~300ms/KB capped at 5000', () => {
  assert.equal(computeEnterDelayMs(150, 0), 150);
  assert.equal(computeEnterDelayMs(150, 1024), 150, 'at threshold: no extra delay');
  assert.equal(computeEnterDelayMs(150, 1025), 450, 'first byte past threshold adds a whole KB step');
  assert.equal(computeEnterDelayMs(150, 2048), 450);
  assert.equal(computeEnterDelayMs(150, 2049), 750);
  assert.equal(computeEnterDelayMs(150, 6366), 150 + 6 * 300, 'the observed 6366-byte ls payload');
  assert.equal(computeEnterDelayMs(50, 6366), 50 + 6 * 300);
  assert.equal(computeEnterDelayMs(150, 100000), 5000, 'capped');
  assert.equal(computeEnterDelayMs(0, 100), 0, 'explicit zero base stays zero for short payloads');
  assert.equal(computeEnterDelayMs('bogus', 100), 50, 'invalid base falls back to the 50ms default');
  assert.equal(computeEnterDelayMs(150, -5), 150, 'invalid size treated as short');
  assert.ok(computeEnterDelayMs(150, 3000) > computeEnterDelayMs(150, 2000), 'monotonic in payload size');
});

test('execCommand widens enterDelayMs for long wrapped payloads only (mock bridge observes effective delay)', () =>
  withTempHome(async () => {
    const seen = [];
    const framed = (bridgeOpts) => `${bridgeOpts.startMarker}0===\nhello\n${bridgeOpts.endMarker}`;
    const mockBridge = async (bridgeOpts) => {
      seen.push(bridgeOpts);
      return { ok: true, rawClipboard: framed(bridgeOpts), elapsedMs: 5 };
    };

    const shortRes = await execCommand({
      command: 'echo hi',
      _resolveTarget: async () => mockCtx({ forceWindow: true, enterDelayMs: 150 }),
      _execBridge: mockBridge,
    });
    assert.equal(shortRes.ok, true, JSON.stringify(shortRes));
    assert.equal(seen[0].enterDelayMs, 150, 'short payload: base delay unchanged');
    assert.equal(shortRes.enterDelayMs, 150);
    assert.equal(shortRes.payloadBytes, Buffer.byteLength(seen[0].payloadText, 'utf8'));

    const longRes = await execCommand({
      command: `echo ${'x'.repeat(8000)}`,
      _resolveTarget: async () => mockCtx({ forceWindow: true, enterDelayMs: 150 }),
      _execBridge: mockBridge,
    });
    assert.equal(longRes.ok, true, JSON.stringify(longRes));
    const longBytes = Buffer.byteLength(seen[1].payloadText, 'utf8');
    assert.ok(longBytes > 8000, `wrapped payload should be multi-KB, was ${longBytes}`);
    assert.equal(seen[1].enterDelayMs, computeEnterDelayMs(150, longBytes));
    assert.ok(seen[1].enterDelayMs > 2000, `long payload must widen well past the old fixed 150ms, was ${seen[1].enterDelayMs}`);
    assert.equal(longRes.enterDelayMs, seen[1].enterDelayMs);
    assert.equal(longRes.payloadBytes, longBytes);
  }));

test('execCommand forwards AbortSignal to the bridge (bin SIGINT path cancels via /cancel)', () =>
  withTempHome(async () => {
    const controller = new AbortController();
    let bridgeSawSignal = false;
    const resPromise = execCommand({
      command: 'echo soon-cancelled',
      signal: controller.signal,
      _resolveTarget: async () => mockCtx({ forceWindow: true }),
      _execBridge: async (bridgeOpts) => {
        bridgeSawSignal = Boolean(bridgeOpts.signal);
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve({
            ok: true,
            rawClipboard: `${bridgeOpts.startMarker}0===\nlate\n${bridgeOpts.endMarker}`,
            elapsedMs: 999,
          }), 5000);
          if (bridgeOpts.signal) {
            bridgeOpts.signal.addEventListener('abort', () => {
              clearTimeout(timer);
              resolve({ ok: false, code: 'CANCELLED', timedOut: false, elapsedMs: 1 });
            }, { once: true });
          }
        });
      },
    });
    setTimeout(() => controller.abort(), 20);
    const res = await resPromise;
    assert.equal(bridgeSawSignal, true);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'CANCELLED');
  }));
