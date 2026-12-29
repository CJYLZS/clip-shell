import assert from 'node:assert/strict';
import test from 'node:test';
import { runPreExec } from '../src/runner.mjs';

test('runPreExec succeeds on exit 0', async () => {
  const res = await runPreExec(`"${process.execPath}" -e "console.log('hi')"`, { timeoutMs: 5000 });
  assert.equal(res.ok, true);
  assert.equal(res.stdout, 'hi');
  assert.ok(res.elapsedMs >= 0);
});

test('runPreExec returns PRE_EXEC_FAILED on non-zero exit', async () => {
  const res = await runPreExec(`"${process.execPath}" -e "console.error('boom'); process.exit(3)"`, { timeoutMs: 5000 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PRE_EXEC_FAILED');
  assert.equal(res.exitCode, 3);
  assert.equal(res.timedOut, false);
  assert.match(res.error, /boom/);
});

test('runPreExec returns PRE_EXEC_FAILED on timeout', async () => {
  const res = await runPreExec(`"${process.execPath}" -e "setTimeout(() => {}, 5000)"`, { timeoutMs: 250 });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PRE_EXEC_FAILED');
  assert.equal(res.timedOut, true);
  assert.match(res.error, /timed out/i);
});
