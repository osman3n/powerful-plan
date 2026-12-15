import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { clipOutput, runCheck, runChecks } from '../lib/checks.js';
import { makeWorkspace } from './helpers.mjs';

const node = process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath;

test('clipOutput keeps a short string unchanged and keeps both ends of a long one', () => {
  assert.deepEqual(clipOutput('short', 100), { text: 'short', clipped: false });
  const long = `START-${'x'.repeat(500)}-END`;
  const clipped = clipOutput(long, 120);
  assert.equal(clipped.clipped, true);
  assert.ok(clipped.text.length <= 120);
  assert.ok(clipped.text.startsWith('START-'));
  assert.ok(clipped.text.endsWith('-END'));
  assert.match(clipped.text, /output truncated/);
});

test('a passing check captures stdout and a non-zero exit is a failure', async (t) => {
  const cwd = makeWorkspace(t);
  const pass = await runCheck(`${node} -e "console.log('hello-check')"`, { cwd, timeoutMs: 5000 });
  assert.equal(pass.status, 'passed');
  assert.equal(pass.exitCode, 0);
  assert.match(pass.stdout, /hello-check/);
  assert.equal(pass.stderr, '');

  const fail = await runCheck(`${node} -e "console.error('bad-check'); process.exit(3)"`, { cwd, timeoutMs: 5000 });
  assert.equal(fail.status, 'failed');
  assert.equal(fail.exitCode, 3);
  assert.match(fail.stderr, /bad-check/);
});

test('checks run in the workspace and can see the provided environment', async (t) => {
  const cwd = makeWorkspace(t);
  writeFileSync(join(cwd, 'marker.txt'), 'present');
  const command = `${node} -e "const fs=require('fs'); console.log(process.env.PP_TEST_VALUE, fs.existsSync('marker.txt'))"`;
  const result = await runCheck(command, { cwd, timeoutMs: 5000, env: { ...process.env, PP_TEST_VALUE: 'env-ok' } });
  assert.equal(result.status, 'passed');
  assert.match(result.stdout, /env-ok true/);
});

test('a hung check times out and can never pass', async (t) => {
  const cwd = makeWorkspace(t);
  const started = Date.now();
  const result = await runCheck(`${node} -e "setTimeout(() => {}, 10000)"`, { cwd, timeoutMs: 250 });
  assert.equal(result.status, 'timed_out');
  assert.notEqual(result.exitCode, 0);
  assert.match(result.error, /Timed out/);
  assert.ok(Date.now() - started < 8000, 'the check must be terminated, not waited out');
});

test('cancellation aborts a running check and an already-aborted check is not spawned', async (t) => {
  const cwd = makeWorkspace(t);
  const controller = new AbortController();
  const pending = runCheck(`${node} -e "setTimeout(() => {}, 10000)"`, {
    cwd,
    timeoutMs: 5000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 250);
  const running = await pending;
  assert.equal(running.status, 'aborted');
  assert.match(running.error, /Cancelled/);

  const already = new AbortController();
  already.abort();
  const skipped = await runCheck(`${node} -e "console.log('must-not-run')"`, {
    cwd,
    timeoutMs: 5000,
    signal: already.signal,
  });
  assert.equal(skipped.status, 'aborted');
  assert.equal(skipped.stdout, '');
});

test('runChecks reports every normal failure but stops when cancelled', async (t) => {
  const cwd = makeWorkspace(t);
  const results = await runChecks(
    [`${node} -e "process.exit(1)"`, `${node} -e "process.exit(0)"`],
    { cwd, timeoutMs: 5000 },
  );
  assert.deepEqual(results.map((result) => result.status), ['failed', 'passed']);

  const aborted = new AbortController();
  aborted.abort();
  assert.deepEqual(await runChecks([`${node} -e "process.exit(0)"`], { cwd, timeoutMs: 5000, signal: aborted.signal }), []);
});
