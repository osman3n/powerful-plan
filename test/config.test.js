import assert from 'node:assert/strict';
import test from 'node:test';
import { Config, normalizeConfig } from '../lib/config.js';
import { DEFAULT_CHECK_TIMEOUT_MS, STORAGE_DIR } from '../lib/constants.js';
import { guardDecision } from '../lib/guard.js';

test('defaults use a workspace-local storage directory and a bounded check timeout', () => {
  assert.deepEqual(normalizeConfig(undefined), {
    storageDir: STORAGE_DIR,
    checkTimeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
    extraReadOnlyTools: [],
  });
});

test('custom safe configuration is accepted and deduplicated', () => {
  assert.deepEqual(
    normalizeConfig({ storageDir: './custom/./state', checkTimeoutMs: 5000, extraReadOnlyTools: ['mcp__safe', 'mcp__safe'] }),
    { storageDir: 'custom/state', checkTimeoutMs: 5000, extraReadOnlyTools: ['mcp__safe'] },
  );
});

test('configuration cannot escape the workspace or smuggle unknown keys', () => {
  for (const storageDir of ['../outside', 'a/../../outside', 'C:/absolute', '/absolute', '\\\\server\\share', '']) {
    assert.throws(() => normalizeConfig({ storageDir }), /storageDir/);
  }
  assert.throws(() => normalizeConfig({ checkTimeoutMs: 10 }), /checkTimeoutMs/);
  assert.throws(() => normalizeConfig({ checkTimeoutMs: 3_600_001 }), /checkTimeoutMs/);
  assert.throws(() => normalizeConfig({ extraReadOnlyTools: ['bad tool name'] }), /extraReadOnlyTools/);
  for (const delegation of ['subagent', 'subagent_fork', 'workflow', 'ralph', 'agent_teams_create']) {
    assert.throws(() => normalizeConfig({ extraReadOnlyTools: [delegation] }), /delegation tool/);
  }
  assert.throws(() => normalizeConfig({ surprise: true }), /Unknown/);
});

test('the standard schema adapter reports issues without throwing', () => {
  const good = Config['~standard'].validate({ checkTimeoutMs: 3000 });
  assert.equal(good.value.checkTimeoutMs, 3000);
  const bad = Config['~standard'].validate({ checkTimeoutMs: 1 });
  assert.equal(bad.issues.length, 1);
  assert.match(bad.issues[0].message, /checkTimeoutMs/);
});

test('extra read-only tools are explicit and do not open unknown tools by default', () => {
  const state = { state: 'planning' };
  assert.equal(guardDecision('read', state), undefined);
  assert.notEqual(guardDecision('pwsh', state), undefined);
  assert.notEqual(guardDecision('mcp__safe_read', state), undefined);
  assert.equal(guardDecision('mcp__safe_read', state, { extraReadOnlyTools: ['mcp__safe_read'] }), undefined);
});
