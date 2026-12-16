import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { stateFilePath } from '../lib/store.js';
import {
  SESSION_ID,
  TWO_STEP_PLAN,
  checkResult,
  deferred,
  makeClock,
  makeService,
  makeWorkspace,
  proposed,
} from './helpers.mjs';

const session = (cwd, sessionId = SESSION_ID) => ({ sessionId, cwd });
const STORE = '.dsh/powerful-plan';

test('starting a run persists it and defaults to read-only, default-deny planning', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const s = session(cwd);

  const { state, replaced } = await service.startRun({ ...s, goal: '  Build the thing  ' });
  assert.equal(state.state, 'planning');
  assert.equal(state.goal, 'Build the thing');
  assert.equal(replaced, null);

  const file = stateFilePath(cwd, STORE, SESSION_ID);
  assert.ok(existsSync(file));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).goal, 'Build the thing');

  assert.match(service.guard('write', s), /read-only planning/);
  assert.match(service.guard('pwsh', s), /read-only planning/);
  assert.match(service.guard('mcp__github__create_issue', s), /read-only planning/);
  assert.match(service.guard('subagent', s), /delegation/);
  assert.match(service.guard('subagent_fork', s), /delegation/);
  assert.match(service.guard('agent_teams_create_task', s), /delegation/);
  assert.match(service.guard('team_task_update', s), /delegation/);
  assert.equal(service.guard('read', s), undefined);
  assert.equal(service.guard('grep', s), undefined);
  assert.equal(service.guard('powerful_plan_status', s), undefined);
  assert.equal(service.guard('powerful_plan_propose', s), undefined);
  assert.match(service.guard('powerful_plan_start_step', s), /read-only planning/);

  // An unknown/other session is untouched by this run.
  assert.equal(service.guard('write', { sessionId: 'other-session', cwd }), undefined);
  assert.equal(service.guard('write', {}), undefined);
  assert.match(service.policyTextFor(s), /read-only/i);
  assert.match(service.policyTextFor(s), /powerful_plan_propose/);
  assert.match(service.policyTextFor(s), /Build the thing/);
  assert.equal(service.policyTextFor({ sessionId: 'other-session', cwd }), '');
});

test('only the user command can approve; a changed proposal invalidates the old revision', async (t) => {
  const cwd = makeWorkspace(t);
  const now = makeClock();
  const service = makeService(cwd, { now });
  const s = session(cwd);
  await service.startRun({ ...s, goal: 'Ship a careful plan.' });
  const proposedState = await service.propose({ ...s, steps: TWO_STEP_PLAN });
  const token = `r1:${proposedState.planHash.slice(0, 8)}`;
  assert.equal(proposedState.state, 'awaiting_approval');
  assert.equal(proposedState.plan.steps[0].id, 's1');
  assert.match(service.guard('write', s), /awaiting human approval/);
  assert.match(service.guard('write', s), new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(service.guard('subagent', s), /delegation/);
  assert.equal(service.guard('read', s), undefined);
  assert.equal(service.guard('powerful_plan_propose', s), undefined);
  assert.match(service.policyTextFor(s), /awaiting human approval/);

  const file = stateFilePath(cwd, STORE, SESSION_ID);
  const beforeBadApproval = readFileSync(file, 'utf8');
  await assert.rejects(service.approve({ ...s, token: 'r1:00000000' }), { code: 'APPROVAL_MISMATCH' });
  assert.equal(readFileSync(file, 'utf8'), beforeBadApproval);
  assert.equal((await service.getStatus(s)).state.state, 'awaiting_approval');

  const edited = TWO_STEP_PLAN.map((step, i) => (i === 0 ? { ...step, checks: ['check replaced'] } : step));
  const revised = await service.propose({ ...s, steps: edited });
  const revisedToken = `r2:${revised.planHash.slice(0, 8)}`;
  assert.notEqual(revisedToken, token);
  await assert.rejects(service.approve({ ...s, token }), { code: 'APPROVAL_MISMATCH' });

  const executing = await service.approve({ ...s, token: revisedToken });
  assert.equal(executing.state, 'executing');
  assert.equal(executing.approvedRevision, revisedToken);
  assert.match(service.guard('write', s), /No plan step is active/);
  assert.equal(service.guard('powerful_plan_start_step', s), undefined);
  assert.equal(service.guard('ask_user_question', s), undefined);
  await assert.rejects(service.approve({ ...s, token: revisedToken }), { code: 'NOT_AWAITING_APPROVAL' });
  await assert.rejects(service.propose({ ...s, steps: edited }), { code: 'FLOW_NOT_PLANNING' });

  const started = await service.startStep(s);
  assert.equal(started.step.id, 's1');
  assert.equal(started.step.checks[0], 'check replaced');
  assert.equal(service.guard('write', s), undefined);
  assert.equal(service.guard('pwsh', s), undefined);
  assert.match(service.guard('powerful_plan_propose', s), /immutable/);
  assert.match(service.guard('powerful_plan_start_step', s), /already active/);
  assert.match(service.policyTextFor(s), /s1/);
  assert.match(service.policyTextFor(s), /check replaced/);
  await assert.rejects(service.startStep(s), { code: 'STEP_ALREADY_ACTIVE' });
});

test('host checks are the only path to completion; failure keeps the step active', async (t) => {
  const cwd = makeWorkspace(t);
  const calls = [];
  const runner = async (checks, options) => {
    calls.push({ checks, options });
    const attempt = calls.length;
    if (attempt === 1) return [checkResult(checks[0]), checkResult(checks[1], 'failed')];
    return checks.map((command) => checkResult(command));
  };
  const service = makeService(cwd, { config: { checkTimeoutMs: 4000 }, runner });
  const s = session(cwd);
  const awaiting = await proposed(service, cwd);
  const token = `r1:${awaiting.planHash.slice(0, 8)}`;
  await service.approve({ ...s, token });
  await service.startStep(s);

  const failed = await service.verifyStep(s);
  assert.equal(failed.discarded, false);
  assert.equal(failed.passed, false);
  assert.equal(failed.completed, false);
  assert.equal(failed.state.state, 'executing');
  assert.equal(failed.state.activeStepId, 's1');
  assert.equal(failed.state.progress[0].status, 'active');
  assert.equal(failed.state.progress[0].attemptCount, 1);
  assert.deepEqual(failed.results.map((r) => r.status), ['passed', 'failed']);
  assert.equal(service.guard('write', s), undefined);
  assert.match(service.guard('powerful_plan_start_step', s), /already active/);

  const passed = await service.verifyStep(s);
  assert.equal(passed.passed, true);
  assert.equal(passed.completed, false);
  assert.equal(passed.state.state, 'executing');
  assert.equal(passed.state.activeStepId, null);
  assert.deepEqual(passed.state.progress.map((p) => p.status), ['completed', 'pending']);
  assert.match(service.guard('write', s), /No plan step is active/);
  assert.equal(service.guard('powerful_plan_start_step', s), undefined);

  const second = await service.startStep(s);
  assert.equal(second.step.id, 's2');
  const done = await service.verifyStep(s);
  assert.equal(done.passed, true);
  assert.equal(done.completed, true);
  assert.equal(done.state.state, 'completed');
  assert.equal(done.state.activeStepId, null);
  assert.equal(service.guard('write', s), undefined);
  assert.equal(service.guard('read', s), undefined);
  assert.equal(service.policyTextFor(s), '');
  await assert.rejects(service.verifyStep(s), { code: 'NOT_EXECUTING' });
  await assert.rejects(service.startStep(s), { code: 'NOT_EXECUTING' });

  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].checks, ['check one a', 'check one b']);
  assert.equal(calls[0].options.cwd, resolve(cwd));
  assert.equal(calls[0].options.timeoutMs, 4000);
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(JSON.parse(readFileSync(stateFilePath(cwd, STORE, SESSION_ID), 'utf8')).state, 'completed');

  const restarted = await service.startRun({ ...s, goal: 'Start over.' });
  assert.equal(restarted.replaced, 'completed');
  assert.equal(restarted.state.state, 'planning');
  assert.equal(restarted.state.revision, 0);
  assert.match(service.guard('write', s), /read-only planning/);
});

test('while host checks are in flight only status is available; cancel discards their result', async (t) => {
  const cwd = makeWorkspace(t);
  const started = deferred();
  const gate = deferred();
  let seenSignal;
  const runner = async (checks, options) => {
    seenSignal = options.signal;
    started.resolve();
    return gate.promise;
  };
  const service = makeService(cwd, { runner });
  const s = session(cwd);
  const awaiting = await proposed(service, cwd);
  const token = `r1:${awaiting.planHash.slice(0, 8)}`;
  await service.approve({ ...s, token });
  await service.startStep(s);

  const verification = service.verifyStep(s);
  await started.promise;
  const status = await service.getStatus(s);
  assert.deepEqual(status.verifying, { stepId: 's1' });
  assert.equal(service.guard('powerful_plan_status', s), undefined);
  for (const name of ['read', 'write', 'pwsh', 'ask_user_question', 'powerful_plan_verify_step', 'powerful_plan_propose']) {
    assert.match(service.guard(name, s), /host checks are running/);
  }
  await assert.rejects(service.startStep(s), { code: 'BUSY' });
  await assert.rejects(service.propose({ ...s, steps: TWO_STEP_PLAN }), { code: 'BUSY' });
  await assert.rejects(service.verifyStep(s), { code: 'BUSY' });

  const cancelled = await service.cancel(s);
  assert.equal(cancelled.recovered, false);
  assert.equal(cancelled.abortedChecks, true);
  assert.equal(cancelled.state.state, 'cancelled');
  assert.equal(seenSignal.aborted, true);
  assert.equal((await service.getStatus(s)).verifying, null);
  assert.equal(service.guard('write', s), undefined);
  assert.equal(service.guard('read', s), undefined);

  gate.resolve([checkResult('check one a'), checkResult('check one b')]);
  const discarded = await verification;
  assert.equal(discarded.discarded, true);
  assert.equal(discarded.reason, 'cancelled');
  assert.equal((await service.getStatus(s)).state.state, 'cancelled');
  const persisted = JSON.parse(readFileSync(stateFilePath(cwd, STORE, SESSION_ID), 'utf8'));
  assert.equal(persisted.progress[0].status, 'pending');
  assert.equal(persisted.progress[0].attemptCount, 0);
  assert.equal(persisted.completedAt, null);
});

test('resuming from disk keeps the guard; deleting an already-loaded file does not unlock in-process', async (t) => {
  const cwd = makeWorkspace(t);
  const first = makeService(cwd);
  const s = session(cwd);
  await first.startRun({ ...s, goal: 'Loaded from disk.' });
  const file = stateFilePath(cwd, STORE, SESSION_ID);

  const resumed = makeService(cwd);
  assert.match(resumed.guard('write', s), /read-only planning/);
  assert.equal(resumed.guard('read', s), undefined);
  assert.match(resumed.policyTextFor(s), /Loaded from disk/);

  rmSync(file);
  assert.equal(existsSync(file), false);
  assert.match(first.guard('write', s), /read-only planning/);
  assert.match(first.policyTextFor(s), /Loaded from disk/);
});

test('sessions in one workspace are isolated', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const a = session(cwd, 'session-a');
  const b = session(cwd, 'session-b');
  await service.startRun({ ...a, goal: 'Plan A.' });
  await service.startRun({ ...b, goal: 'Plan B.' });
  assert.match(service.guard('write', a), /read-only planning/);
  assert.match(service.guard('write', b), /read-only planning/);
  await service.cancel(a);
  assert.equal(service.guard('write', a), undefined);
  assert.match(service.guard('write', b), /read-only planning/);
  assert.ok(existsSync(stateFilePath(cwd, STORE, 'session-a')));
  assert.ok(existsSync(stateFilePath(cwd, STORE, 'session-b')));
  assert.notEqual(stateFilePath(cwd, STORE, 'session-a'), stateFilePath(cwd, STORE, 'session-b'));
  assert.equal((await service.getStatus(a)).state.state, 'cancelled');
  assert.equal((await service.getStatus(b)).state.state, 'planning');
});

test('corrupt state locks every work tool and only user cancellation recovers, preserving evidence', async (t) => {
  const cwd = makeWorkspace(t);
  const first = makeService(cwd);
  const s = session(cwd);
  await first.startRun({ ...s, goal: 'Will be corrupted.' });
  const file = stateFilePath(cwd, STORE, SESSION_ID);
  const broken = '{"state": "planning", truncated';
  writeFileSync(file, broken, 'utf8');

  const service = makeService(cwd);
  assert.match(service.guard('write', s), /unreadable or corrupt/);
  assert.match(service.guard('read', s), /unreadable or corrupt/);
  assert.match(service.guard('pwsh', s), /unreadable or corrupt/);
  assert.equal(service.guard('powerful_plan_status', s), undefined);
  assert.match(service.policyTextFor(s), /unreadable|corrupt|locks work tools/i);
  await assert.rejects(service.getStatus(s), { code: 'STATE_CORRUPT' });
  await assert.rejects(service.propose({ ...s, steps: TWO_STEP_PLAN }), { code: 'STATE_CORRUPT' });
  await assert.rejects(service.startRun({ ...s, goal: 'Another.' }), { code: 'STATE_CORRUPT' });

  const recovered = await service.cancel(s);
  assert.equal(recovered.recovered, true);
  assert.ok(recovered.backup);
  assert.equal(existsSync(file), false);
  assert.ok(existsSync(recovered.backup));
  assert.equal(readFileSync(recovered.backup, 'utf8'), broken);
  assert.equal(service.guard('write', s), undefined);
  assert.equal(await service.getStatus(s), null);

  const fresh = await service.startRun({ ...s, goal: 'Fresh after recovery.' });
  assert.equal(fresh.state.state, 'planning');
  assert.equal(service.guard('read', s), undefined);
  assert.match(service.guard('write', s), /read-only planning/);
});

test('a tampered approved plan is treated as corrupt and is recoverable only by cancellation', async (t) => {
  const cwd = makeWorkspace(t);
  const first = makeService(cwd);
  const s = session(cwd);
  const awaiting = await proposed(first, cwd);
  const token = `r1:${awaiting.planHash.slice(0, 8)}`;
  await first.approve({ ...s, token });
  const file = stateFilePath(cwd, STORE, SESSION_ID);
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.plan.steps[1].checks[0] = 'echo tampered';
  writeFileSync(file, JSON.stringify(state), 'utf8');

  const resumed = makeService(cwd);
  assert.match(resumed.guard('write', s), /unreadable or corrupt/);
  assert.match(resumed.guard('read', s), /unreadable or corrupt/);
  await assert.rejects(resumed.getStatus(s), { code: 'STATE_CORRUPT' });
  const recovered = await resumed.cancel(s);
  assert.equal(recovered.recovered, true);
  assert.ok(existsSync(recovered.backup));
  assert.equal(readFileSync(recovered.backup, 'utf8'), JSON.stringify(state));
  assert.equal(resumed.guard('write', s), undefined);
});

test('armed goal capture starts on the first genuine user message and is one-shot', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const s = session(cwd);

  const first = await service.arm(s);
  assert.deepEqual(first, { armed: true, already: false });
  assert.deepEqual(await service.arm(s), { armed: true, already: true });
  assert.equal(service.guard('write', s), undefined, 'arming alone must not start a run');
  assert.equal(service.policyTextFor(s), '');

  const injected = [{ role: 'user', source: { kind: 'plugin' }, content: [{ type: 'text', text: 'not a goal' }] }];
  assert.equal(await service.consumeArmed({ ...s, messages: injected }), null);
  assert.equal(service.guard('write', s), undefined, 'non-user messages leave the arm waiting');

  const user = (text) => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }];
  const started = await service.consumeArmed({ ...s, messages: user('  Build only the parser  ') });
  assert.equal(started.state.state, 'planning');
  assert.equal(started.state.goal, 'Build only the parser');
  assert.equal(started.replaced, null);
  assert.match(service.guard('write', s), /read-only planning/);
  assert.equal(await service.consumeArmed({ ...s, messages: user('A later unrelated message') }), null);
  assert.equal((await service.getStatus(s)).state.goal, 'Build only the parser');
  await assert.rejects(service.arm(s), { code: 'ACTIVE_RUN' });
});

test('cancel disarms idle or finished plan mode without altering the recorded run', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const s = session(cwd);

  await service.arm(s);
  const disarmed = await service.cancel(s);
  assert.equal(disarmed.disarmed, true);
  assert.equal(await service.getStatus(s), null);
  assert.equal(await service.consumeArmed({ ...s, messages: [] }), null);

  await service.startRun({ ...s, goal: 'Finish the old task' });
  await service.cancel(s);
  await service.arm(s);
  const afterFinished = await service.cancel(s);
  assert.equal(afterFinished.disarmed, true, 'cancelling an armed idle mode must not cancel an already cancelled run again');
  const kept = await service.getStatus(s);
  assert.equal(kept.state.state, 'cancelled');
  assert.equal(kept.state.goal, 'Finish the old task');
  assert.equal(service.guard('write', s), undefined);
});

test('an invalid message-derived goal consumes the arm without starting a different run', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const s = session(cwd);
  const user = (text) => [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }];

  await service.arm(s);
  await assert.rejects(service.consumeArmed({ ...s, messages: user('x'.repeat(2001)) }), /2000/);
  assert.equal(await service.getStatus(s), null);
  assert.equal(await service.consumeArmed({ ...s, messages: user('A valid goal after the failure') }), null);
  assert.equal(await service.getStatus(s), null);
  assert.equal(service.guard('write', s), undefined);
});
