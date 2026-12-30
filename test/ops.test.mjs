import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { setProfile } from '../src/config.mjs';
import * as ops from '../src/ops.mjs';
import { buildWrappedCommand, generateRunId, parseResultPayload, posixQuote } from '../src/protocol.mjs';

// --- WSL detection (skip cleanly when unavailable) ---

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

const DISTRO = detectWslDistro();
const TEST_ROOT = `/tmp/cs-ops-test-${crypto.randomBytes(3).toString('hex')}`;
const localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-ops-test-'));

// execFn adapter: wrap with linux-copy (+cwd), run via wsl --exec sh -c, parse framed result.
function makeWslExecFn() {
  return async ({ command, cwd } = {}) => {
    const runId = generateRunId();
    const { wrapped } = buildWrappedCommand({ command, runId, shell: 'linux-copy', cwd: cwd ?? null });
    const r = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'sh', '-c', wrapped], {
      encoding: 'utf8',
      timeout: 180000,
      windowsHide: true,
    });
    const out = String(r.stdout ?? '');
    const parsed = parseResultPayload(out, runId);
    if (!parsed.matched) {
      return {
        ok: false,
        code: 'ADAPTER_PARSE_FAILED',
        error: `no framed result (status=${r.status} stderr=${String(r.stderr ?? '').slice(0, 300)})`,
        output: out,
        exitCode: r.status,
      };
    }
    return { ok: true, exitCode: parsed.exitCode, output: parsed.output, runId };
  };
}

const wslExecFn = makeWslExecFn();
const at = (extra = {}) => ({ execFn: wslExecFn, cwd: TEST_ROOT, ...extra });
const sha12 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 12);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

before(async () => {
  if (!DISTRO) return;
  const setupCommands = [
    `mkdir -p -- ${posixQuote(TEST_ROOT)} ${posixQuote(`${TEST_ROOT}/ZetaDir`)} ${posixQuote(`${TEST_ROOT}/alphaDir`)} ${posixQuote(`${TEST_ROOT}/sub dir`)}`,
    `printf y > ${posixQuote(`${TEST_ROOT}/B.txt`)}`,
    `printf z > ${posixQuote(`${TEST_ROOT}/a.txt`)}`,
    `printf h > ${posixQuote(`${TEST_ROOT}/.hidden`)}`,
  ];
  for (const command of setupCommands) {
    const res = await wslExecFn({ command, cwd: '/tmp' });
    assert.equal(res.ok, true, `setup failed for ${command}: ${JSON.stringify(res)}`);
    assert.equal(res.exitCode, 0, `setup exit nonzero for ${command}`);
  }
});

after(() => {
  if (DISTRO) {
    try {
      spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'sh', '-c', `rm -rf -- ${posixQuote(TEST_ROOT)}`], {
        encoding: 'utf8',
        timeout: 60000,
        windowsHide: true,
      });
    } catch { /* best effort */ }
  }
  try { fs.rmSync(localRoot, { recursive: true, force: true }); } catch { /* best effort */ }
});

test('remoteLs: dirs first sorted, dotfiles hidden unless all, limit/truncated, errors', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const ls = await ops.remoteLs({ path: TEST_ROOT, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(ls.ok, true, JSON.stringify(ls));
    assert.equal(ls.resolvedPath, TEST_ROOT);
    assert.deepEqual(ls.entries.map((e) => e.name), ['alphaDir', 'sub dir', 'ZetaDir', 'a.txt', 'B.txt']);
    assert.deepEqual(ls.entries.map((e) => e.type), ['dir', 'dir', 'dir', 'file', 'file']);
    assert.equal(ls.total, 5);
    assert.equal(ls.shown, 5);
    assert.equal(ls.truncated, false);

    const all = await ops.remoteLs({ path: TEST_ROOT, all: true, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(all.total, 6);
    assert.ok(all.entries.some((e) => e.name === '.hidden'));

    const limited = await ops.remoteLs({ path: TEST_ROOT, limit: 2, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(limited.shown, 2);
    assert.equal(limited.total, 5);
    assert.equal(limited.truncated, true);
    assert.deepEqual(limited.entries.map((e) => e.name), ['alphaDir', 'sub dir']);

    const rel = await ops.remoteLs({ path: '.', ...at() });
    assert.equal(rel.ok, true);
    assert.equal(rel.resolvedPath, TEST_ROOT);

    const missing = await ops.remoteLs({ path: `${TEST_ROOT}/no-such-dir`, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'FS_NOT_FOUND');

    const notDir = await ops.remoteLs({ path: `${TEST_ROOT}/a.txt`, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(notDir.ok, false);
    assert.equal(notDir.code, 'FS_NOT_DIR');
  })();
});

test('remoteRead: line numbers, version, start/end ranges, maxChars, errors', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const content = 'one\ntwo\nthree\nfour\nfive\n';
    const w = await ops.remoteWrite({ path: 'lines.txt', content, ...at() });
    assert.equal(w.ok, true, JSON.stringify(w));

    const read = await ops.remoteRead({ path: 'lines.txt', ...at() });
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.equal(read.version, sha12(Buffer.from(content, 'utf8')));
    assert.equal(read.resolvedPath, `${TEST_ROOT}/lines.txt`);
    assert.equal(read.start, 1);
    assert.equal(read.totalLines, 5);
    assert.equal(read.shownLines, 5);
    assert.equal(read.truncated, false);
    assert.equal(read.content, '1: one\n2: two\n3: three\n4: four\n5: five');

    const ranged = await ops.remoteRead({ path: 'lines.txt', start: 2, end: 3, ...at() });
    assert.equal(ranged.content, '2: two\n3: three');
    assert.equal(ranged.shownLines, 2);
    assert.equal(ranged.totalLines, 5);

    const bounded = await ops.remoteRead({ path: 'lines.txt', maxChars: 10, ...at() });
    assert.equal(bounded.ok, true);
    assert.ok(bounded.content.length <= 10, `content must be bounded by maxChars, got ${bounded.content.length}`);
    assert.equal(bounded.truncated, true);

    const missing = await ops.remoteRead({ path: 'no-such-file.txt', ...at() });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'FS_NOT_FOUND');

    const isDir = await ops.remoteRead({ path: TEST_ROOT, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(isDir.ok, false);
    assert.equal(isDir.code, 'FS_IS_DIR');
  })();
});

test('remoteWrite: create/update, createOnly, expectedVersion, UTF-8, CRLF vs rawEol, mkdirp', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const created = await ops.remoteWrite({ path: 'w1.txt', content: '你好\r\n第二行\r\n', ...at() });
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.equal(created.operation, 'created');
    const expectedBytes = Buffer.from('你好\n第二行\n', 'utf8');
    assert.equal(created.bytes, expectedBytes.length);
    assert.equal(created.version, sha12(expectedBytes));

    const exists = await ops.remoteWrite({ path: 'w1.txt', content: 'again', createOnly: true, ...at() });
    assert.equal(exists.ok, false);
    assert.equal(exists.code, 'FS_EXISTS');

    const updated = await ops.remoteWrite({
      path: 'w1.txt',
      content: '你好 updated\n',
      expectedVersion: created.version,
      ...at(),
    });
    assert.equal(updated.ok, true, JSON.stringify(updated));
    assert.equal(updated.operation, 'updated');

    const stale = await ops.remoteWrite({
      path: 'w1.txt',
      content: 'stale write',
      expectedVersion: '000000000000',
      ...at(),
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'FS_STALE_VERSION');

    const stillThere = await ops.remoteRead({ path: 'w1.txt', ...at() });
    assert.equal(stillThere.content, '1: 你好 updated');

    const missingExpected = await ops.remoteWrite({
      path: 'never-existed.txt',
      content: 'x',
      expectedVersion: 'abcabcabcabc',
      ...at(),
    });
    assert.equal(missingExpected.ok, false);
    assert.equal(missingExpected.code, 'FS_NOT_FOUND');

    const raw = await ops.remoteWrite({ path: 'raw.txt', content: 'a\r\nb\r\n', rawEol: true, ...at() });
    assert.equal(raw.ok, true, JSON.stringify(raw));
    assert.equal(raw.bytes, 6);
    const rawLocal = path.join(localRoot, 'raw-pulled.txt');
    const pulled = await ops.remotePull({ remotePath: 'raw.txt', localPath: rawLocal, ...at() });
    assert.equal(pulled.ok, true, JSON.stringify(pulled));
    assert.ok(fs.readFileSync(rawLocal).equals(Buffer.from('a\r\nb\r\n', 'utf8')), 'rawEol pull must preserve CRLF bytes');

    const nested = await ops.remoteWrite({ path: 'deep/nested/dir/file.txt', content: 'deep\n', ...at() });
    assert.equal(nested.ok, true, JSON.stringify(nested));

    const noMkdirp = await ops.remoteWrite({ path: 'deep2/nested/file.txt', content: 'x', mkdirp: false, ...at() });
    assert.equal(noMkdirp.ok, false);
    assert.equal(noMkdirp.code, 'FS_NOT_FOUND');
  })();
});

test('remoteEdit: single/multi edits, diff, atomic validation, ambiguity, stale version', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const initial = 'alpha beta\nalpha gamma\nunique line\n';
    const w = await ops.remoteWrite({ path: 'edit.txt', content: initial, ...at() });
    assert.equal(w.ok, true, JSON.stringify(w));
    const v0 = w.version;

    const single = await ops.remoteEdit({ path: 'edit.txt', edits: { target: 'unique line', replacement: 'changed line' }, ...at() });
    assert.equal(single.ok, true, JSON.stringify(single));
    assert.equal(single.previousVersion, v0);
    assert.notEqual(single.version, v0);
    assert.equal(single.editsApplied, 1);
    assert.ok(single.diff.includes('-unique line'), `diff must show removed line:\n${single.diff}`);
    assert.ok(single.diff.includes('+changed line'), `diff must show added line:\n${single.diff}`);

    const ambiguous = await ops.remoteEdit({ path: 'edit.txt', edits: [{ target: 'alpha', replacement: 'ALPHA' }], ...at() });
    assert.equal(ambiguous.ok, false);
    assert.equal(ambiguous.code, 'FS_AMBIGUOUS_EDIT');

    const replaced = await ops.remoteEdit({
      path: 'edit.txt',
      edits: { edits: [{ target: 'alpha', replacement: 'ALPHA', replaceAll: true }] },
      ...at(),
    });
    assert.equal(replaced.ok, true, JSON.stringify(replaced));
    const afterReplace = await ops.remoteRead({ path: 'edit.txt', ...at() });
    assert.equal(afterReplace.content, '1: ALPHA beta\n2: ALPHA gamma\n3: changed line');
    const v1 = afterReplace.version;

    const notFound = await ops.remoteEdit({ path: 'edit.txt', edits: [{ target: 'missing-target-xyz', replacement: 'x' }], ...at() });
    assert.equal(notFound.ok, false);
    assert.equal(notFound.code, 'FS_EDIT_NOT_FOUND');

    const atomic = await ops.remoteEdit({
      path: 'edit.txt',
      edits: [
        { target: 'changed line', replacement: 'step1' },
        { target: 'missing-target-xyz', replacement: 'x' },
      ],
      ...at(),
    });
    assert.equal(atomic.ok, false);
    assert.equal(atomic.code, 'FS_EDIT_NOT_FOUND');
    const afterAtomic = await ops.remoteRead({ path: 'edit.txt', ...at() });
    assert.equal(afterAtomic.version, v1, 'failed multi-edit must leave file unchanged');
    assert.ok(afterAtomic.content.includes('changed line'), 'first edit must not be applied when a later edit fails');

    const stale = await ops.remoteEdit({
      path: 'edit.txt',
      edits: [{ target: 'ALPHA', replacement: 'x', replaceAll: true }],
      expectedVersion: '000000000000',
      ...at(),
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'FS_STALE_VERSION');

    const isDir = await ops.remoteEdit({ path: TEST_ROOT, edits: [{ target: 'x', replacement: 'y' }], execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(isDir.ok, false);
    assert.equal(isDir.code, 'FS_IS_DIR');

    const invalid = await ops.remoteEdit({ path: 'edit.txt', edits: [{ target: '', replacement: 'x' }], ...at() });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'INVALID_EDIT');
  })();
});

test('remoteSearch: rg/grep engine, fixed, ignoreCase, glob, zero matches is ok, missing path', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const w1 = await ops.remoteWrite({ path: 'search1.txt', content: 'Hello World\nhello again\nnothing here\n', ...at() });
    assert.equal(w1.ok, true, JSON.stringify(w1));
    const w2 = await ops.remoteWrite({ path: 'search2.log', content: 'HELLO log line\n', ...at() });
    assert.equal(w2.ok, true, JSON.stringify(w2));

    const ci = await ops.remoteSearch({ pattern: 'hello', path: TEST_ROOT, glob: '*.txt', ignoreCase: true, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(ci.ok, true, JSON.stringify(ci));
    assert.ok(ci.engine === 'rg' || ci.engine === 'grep', `engine was ${ci.engine}`);
    assert.equal(ci.total, 2);
    assert.ok(ci.matches.every((m) => m.path.endsWith('search1.txt')));
    const byText = new Map(ci.matches.map((m) => [m.text, m]));
    assert.equal(byText.get('Hello World').line, 1);
    assert.equal(byText.get('hello again').line, 2);

    const fixed = await ops.remoteSearch({ pattern: 'Hello World', path: TEST_ROOT, glob: '*.txt', fixed: true, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(fixed.ok, true);
    assert.equal(fixed.total, 1);

    const logOnly = await ops.remoteSearch({ pattern: 'hello', path: TEST_ROOT, glob: '*.log', ignoreCase: true, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(logOnly.ok, true);
    assert.equal(logOnly.total, 1);
    assert.ok(logOnly.matches[0].path.endsWith('search2.log'));

    const limited = await ops.remoteSearch({ pattern: 'hello', path: TEST_ROOT, glob: '*.txt', ignoreCase: true, maxResults: 1, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(limited.shown, 1);
    assert.equal(limited.total, 2);
    assert.equal(limited.truncated, true);

    const zero = await ops.remoteSearch({ pattern: 'zzzqqq-no-match', path: TEST_ROOT, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(zero.ok, true, JSON.stringify(zero));
    assert.deepEqual(zero.matches, []);
    assert.equal(zero.total, 0);
    assert.equal(zero.truncated, false);

    const missing = await ops.remoteSearch({ pattern: 'hello', path: `${TEST_ROOT}/no-such-dir`, execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'FS_NOT_FOUND');
  })();
});

test('remotePull: small file single chunk and binary multi-chunk, sha256 verified, errors', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const content = 'pull me 你好\n';
    const w = await ops.remoteWrite({ path: 'pull-small.txt', content, ...at() });
    assert.equal(w.ok, true, JSON.stringify(w));

    const localSmall = path.join(localRoot, 'pull-small-local.txt');
    const pull = await ops.remotePull({ remotePath: 'pull-small.txt', localPath: localSmall, ...at() });
    assert.equal(pull.ok, true, JSON.stringify(pull));
    assert.equal(pull.chunks, 1);
    assert.equal(pull.bytes, Buffer.byteLength(content, 'utf8'));
    assert.equal(pull.sha256, sha256(Buffer.from(content, 'utf8')));
    assert.equal(pull.resolvedPath, `${TEST_ROOT}/pull-small.txt`);
    assert.equal(fs.readFileSync(localSmall, 'utf8'), content);

    const bin = Buffer.alloc(40000);
    for (let i = 0; i < bin.length; i++) bin[i] = (i * 31) % 256;
    const localBin = path.join(localRoot, 'pull-bin-src.dat');
    fs.writeFileSync(localBin, bin);
    const pushed = await ops.remotePush({ localPath: localBin, remotePath: 'pull-bin.dat', chunkBytes: 8192, ...at() });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));

    const localBack = path.join(localRoot, 'pull-bin-back.dat');
    const pullMulti = await ops.remotePull({ remotePath: 'pull-bin.dat', localPath: localBack, chunkBytes: 8192, ...at() });
    assert.equal(pullMulti.ok, true, JSON.stringify(pullMulti));
    assert.equal(pullMulti.chunks, 5);
    assert.equal(pullMulti.sha256, sha256(bin));
    assert.ok(fs.readFileSync(localBack).equals(bin), 'multi-chunk pull must reproduce exact bytes');

    const tooLarge = await ops.remotePull({ remotePath: 'pull-small.txt', localPath: path.join(localRoot, 'x.txt'), maxTransferBytes: 4, ...at() });
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.code, 'TRANSFER_TOO_LARGE');

    const missing = await ops.remotePull({ remotePath: 'no-such-pull.txt', localPath: path.join(localRoot, 'x.txt'), ...at() });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'FS_NOT_FOUND');

    const isDir = await ops.remotePull({ remotePath: TEST_ROOT, localPath: path.join(localRoot, 'x.txt'), execFn: wslExecFn, cwd: '/tmp' });
    assert.equal(isDir.ok, false);
    assert.equal(isDir.code, 'FS_IS_DIR');
  })();
});

test('remotePush: small single-chunk and binary multi-chunk, createOnly/expectedVersion, too large', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const localSmall = path.join(localRoot, 'push-me.txt');
    fs.writeFileSync(localSmall, 'push hello 你好\n', 'utf8');
    const pushed = await ops.remotePush({ localPath: localSmall, remotePath: 'pushed.txt', ...at() });
    assert.equal(pushed.ok, true, JSON.stringify(pushed));
    assert.equal(pushed.operation, 'created');
    assert.equal(pushed.chunks, 1);
    assert.equal(pushed.sha256, sha256(Buffer.from('push hello 你好\n', 'utf8')));

    const readBack = await ops.remoteRead({ path: 'pushed.txt', ...at() });
    assert.equal(readBack.content, '1: push hello 你好');

    const exists = await ops.remotePush({ localPath: localSmall, remotePath: 'pushed.txt', createOnly: true, ...at() });
    assert.equal(exists.ok, false);
    assert.equal(exists.code, 'FS_EXISTS');

    fs.writeFileSync(localSmall, 'push hello v2\n', 'utf8');
    const stale = await ops.remotePush({ localPath: localSmall, remotePath: 'pushed.txt', expectedVersion: '000000000000', ...at() });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'FS_STALE_VERSION');

    const updated = await ops.remotePush({ localPath: localSmall, remotePath: 'pushed.txt', expectedVersion: readBack.version, ...at() });
    assert.equal(updated.ok, true, JSON.stringify(updated));
    assert.equal(updated.operation, 'updated');

    const bin = Buffer.alloc(40000);
    for (let i = 0; i < bin.length; i++) bin[i] = (i * 17 + 3) % 256;
    const localBin = path.join(localRoot, 'push-bin.dat');
    fs.writeFileSync(localBin, bin);
    const multi = await ops.remotePush({ localPath: localBin, remotePath: 'push-bin.dat', chunkBytes: 8192, ...at() });
    assert.equal(multi.ok, true, JSON.stringify(multi));
    assert.equal(multi.chunks, 5);
    assert.equal(multi.bytes, 40000);
    assert.equal(multi.sha256, sha256(bin));

    const backLocal = path.join(localRoot, 'push-bin-back.dat');
    const pulledBack = await ops.remotePull({ remotePath: 'push-bin.dat', localPath: backLocal, chunkBytes: 8192, ...at() });
    assert.equal(pulledBack.ok, true, JSON.stringify(pulledBack));
    assert.ok(fs.readFileSync(backLocal).equals(bin), 'multi-chunk push must reproduce exact bytes remotely');

    const tooLarge = await ops.remotePush({ localPath: localBin, remotePath: 'too-big.dat', maxTransferBytes: 100, ...at() });
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.code, 'TRANSFER_TOO_LARGE');

    const nested = await ops.remotePush({ localPath: localSmall, remotePath: 'pdeep/nested/up.txt', ...at() });
    assert.equal(nested.ok, true, JSON.stringify(nested));
    assert.equal(nested.resolvedPath, `${TEST_ROOT}/pdeep/nested/up.txt`);
  })();
});

test('ops refuse powershell shells with LINUX_SHELL_REQUIRED (explicit shell and profile)', (t) => {
  if (!DISTRO) return t.skip('wsl.exe with a distro is unavailable');
  return (async () => {
    const explicit = await ops.remoteLs({ path: TEST_ROOT, execFn: wslExecFn, shell: 'powershell' });
    assert.equal(explicit.ok, false);
    assert.equal(explicit.code, 'LINUX_SHELL_REQUIRED');
    assert.equal(explicit.error, 'High-level file/search operations require a Linux shell (linux-osc52 or linux-copy).');

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-shell-ops-ps-'));
    const prev = process.env.CLIP_SHELL_HOME;
    process.env.CLIP_SHELL_HOME = tmpHome;
    try {
      setProfile('psprof', { window: 'PSWin', shell: 'powershell' });
      const viaProfile = await ops.remoteLs({ path: '.', execFn: wslExecFn, profile: 'psprof', cwd: TEST_ROOT });
      assert.equal(viaProfile.ok, false);
      assert.equal(viaProfile.code, 'LINUX_SHELL_REQUIRED');
    } finally {
      if (prev === undefined) delete process.env.CLIP_SHELL_HOME;
      else process.env.CLIP_SHELL_HOME = prev;
      try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  })();
});

// --- Fake-execFn tests (no WSL/GUI needed): default timeout + script slicing ---

function captureExec(envelope) {
  const seen = [];
  const execFn = async (opts) => {
    seen.push(opts);
    return { ok: true, exitCode: 0, output: JSON.stringify(envelope), elapsedMs: 1 };
  };
  return { seen, execFn };
}

test('ops default timeoutSec is 45 (was 120); explicit --timeout still wins; search adds its own budget', async () => {
  assert.equal(ops.DEFAULT_OPS_TIMEOUT_SEC, 45);

  const lsDefault = captureExec({ ok: true, path: '.', resolvedPath: '/tmp', entries: [], shown: 0, total: 0, truncated: false });
  const r1 = await ops.remoteLs({ path: '.', execFn: lsDefault.execFn });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  assert.equal(lsDefault.seen[0].timeoutSec, 45);

  const lsExplicit = captureExec({ ok: true, path: '.', resolvedPath: '/tmp', entries: [], shown: 0, total: 0, truncated: false });
  await ops.remoteLs({ path: '.', execFn: lsExplicit.execFn, timeoutSec: 7 });
  assert.equal(lsExplicit.seen[0].timeoutSec, 7, 'caller timeout overrides the default');

  const searchDefault = captureExec({ ok: true, engine: 'rg', path: '.', matches: [], shown: 0, total: 0, truncated: false });
  const r3 = await ops.remoteSearch({ pattern: 'x', execFn: searchDefault.execFn });
  assert.equal(r3.ok, true, JSON.stringify(r3));
  assert.equal(searchDefault.seen[0].timeoutSec, 90, 'search keeps timeoutSec(30)+60 budget on top of the new default');
});

test('ops python payloads ship only the helpers each op needs (ls/read/search trimmed)', async () => {
  const lsCap = captureExec({ ok: true, path: '.', resolvedPath: '/tmp', entries: [], shown: 0, total: 0, truncated: false });
  const lsRes = await ops.remoteLs({ path: '.', execFn: lsCap.execFn });
  assert.equal(lsRes.ok, true, JSON.stringify(lsRes));
  const lsScript = lsCap.seen[0].command;
  assert.ok(Buffer.byteLength(lsScript, 'utf8') < 3000, `ls script must be trimmed, was ${Buffer.byteLength(lsScript, 'utf8')}`);
  assert.equal(lsScript.includes('_atomic_write_bytes'), false, 'ls must not ship write helpers');
  assert.equal(lsScript.includes('_write_precheck'), false);
  assert.equal(lsScript.includes('import difflib'), false);
  assert.equal(lsScript.includes('import shutil'), false);
  assert.equal(lsScript.includes('def _err('), true, 'shared _err helper present');
  // Wrapped (what actually gets pasted through nested RDP) is far below the
  // 6366-byte payload observed in the field that triggered the Enter race.
  const wrapped = buildWrappedCommand({ command: lsScript, runId: 'cafebabe', shell: 'linux-osc52' });
  assert.ok(Buffer.byteLength(wrapped.wrapped, 'utf8') < 4500, `wrapped ls must be < 4500 bytes, was ${Buffer.byteLength(wrapped.wrapped, 'utf8')}`);

  const readCap = captureExec({ ok: true, path: 'f', resolvedPath: '/tmp/f', version: 'v', start: 1, end: 200, totalLines: 0, shownLines: 0, truncated: false, content: '' });
  const readRes = await ops.remoteRead({ path: 'f', execFn: readCap.execFn });
  assert.equal(readRes.ok, true, JSON.stringify(readRes));
  const readScript = readCap.seen[0].command;
  assert.ok(Buffer.byteLength(readScript, 'utf8') < 3500, `read script was ${Buffer.byteLength(readScript, 'utf8')}`);
  assert.equal(readScript.includes('_atomic_write_bytes'), false, 'read must not ship write helpers');
  assert.equal(readScript.includes('def _sha256_bytes'), true);

  const writeCap = captureExec({ ok: true, path: 'f', resolvedPath: '/tmp/f', operation: 'created', bytes: 1, version: 'v' });
  const writeRes = await ops.remoteWrite({ path: 'f', content: 'x', execFn: writeCap.execFn });
  assert.equal(writeRes.ok, true, JSON.stringify(writeRes));
  const writeScript = writeCap.seen[0].command;
  assert.equal(writeScript.includes('def _atomic_write_bytes'), true, 'write still ships the atomic-write helper');
  assert.equal(writeScript.includes('def _write_precheck'), true);
  assert.equal(writeScript.includes('import difflib'), false, 'write must not ship difflib');

  const editCap = captureExec({ ok: true, path: 'f', resolvedPath: '/tmp/f', version: 'v2', previousVersion: 'v1', editsApplied: 1, diff: '' });
  const editRes = await ops.remoteEdit({ path: 'f', edits: { target: 'a', replacement: 'b' }, execFn: editCap.execFn });
  assert.equal(editRes.ok, true, JSON.stringify(editRes));
  const editScript = editCap.seen[0].command;
  assert.equal(editScript.includes('import difflib'), true, 'edit ships difflib');
  assert.equal(editScript.includes('def _atomic_write_bytes'), true, 'edit ships atomic-write helper');

  const searchCap = captureExec({ ok: true, engine: 'rg', path: '.', matches: [], shown: 0, total: 0, truncated: false });
  const searchRes = await ops.remoteSearch({ pattern: 'x', execFn: searchCap.execFn });
  assert.equal(searchRes.ok, true, JSON.stringify(searchRes));
  const searchScript = searchCap.seen[0].command;
  assert.ok(Buffer.byteLength(searchScript, 'utf8') < 6000, `search script was ${Buffer.byteLength(searchScript, 'utf8')}`);
  assert.equal(searchScript.includes('_atomic_write_bytes'), false, 'search must not ship write helpers');
  assert.equal(searchScript.includes('import shutil'), true);
  assert.equal(searchScript.includes('import subprocess'), true);
});
