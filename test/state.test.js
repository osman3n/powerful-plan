import assert from 'node:assert/strict';
import test from 'node:test';
import { PlannerError } from '../lib/errors.js';
import {
  approvePlan,
  cancelRun,
  createPlanningState,
  currentRevision,
  proposePlan,
  recordStepAttempt,
  startNextStep,
  validateStoredState,
} from '../lib/state.js';
import { planHash } from '../lib/plan.js';
import { checkResult, TWO_STEP_PLAN } from './helpers.mjs';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';
const T2 = '2026-01-01T00:00:02.000Z';
const T3 = '2026-01-01T00:00:03.000Z';
const SESSION = 'session-1';

function fresh() {
  return createPlanningState({ sessionId: SESSION, runId: 'run-1', goal: '  Ship it  ', now: T0 });
}

function awaiting() {
  return proposePlan(fresh(), { steps: TWO_STEP_PLAN }, T1);
}

function approved() {
  const state = awaiting();
  return approvePlan(state, currentRevision(state), T2);
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PlannerError);
    assert.equal(error.code, code);
    return true;
  });
}

test('a fresh run starts in planning with no plan and no approval', () => {
  const state = fresh();
  assert.equal(state.state, 'planning');
  assert.equal(state.goal, 'Ship it');
  assert.equal(state.plan, null);
  assert.equal(state.progress.length, 0);
  assert.equal(state.approvedRevision, null);
  assert.equal(currentRevision(state), null);
});

test('an empty or NUL goal is refused', () => {
  expectCode(() => createPlanningState({ sessionId: SESSION, runId: 'r', goal: '   ', now: T0 }), 'INVALID_GOAL');
  expectCode(() => createPlanningState({ sessionId: SESSION, runId: 'r', goal: 'a\u0000b', now: T0 }), 'INVALID_GOAL');
});

test('proposing normalises steps, mints stable ids and enters awaiting approval', () => {
  const state = awaiting();
  assert.equal(state.state, 'awaiting_approval');
  assert.equal(state.revision, 1);
  assert.deepEqual(state.plan.steps.map((step) => step.id), ['s1', 's2']);
  assert.equal(state.plan.steps[0].title, 'First step');
  assert.deepEqual(state.plan.steps[0].checks, ['check one a', 'check one b']);
  assert.match(currentRevision(state), /^r1:[0-9a-f]{8}$/);
  assert.equal(state.planHash, planHash('Ship it', state.plan));
  assert.deepEqual(state.progress.map((progress) => progress.status), ['pending', 'pending']);
});

test('a rejected proposal does not alter the previous plan or its revision', () => {
  const before = awaiting();
  const token = currentRevision(before);
  expectCode(() => proposePlan(before, { steps: [{ title: '', instructions: '', checks: [] }] }, T3), 'INVALID_PLAN');
  assert.equal(currentRevision(before), token);
  assert.equal(before.revision, 1);
  assert.equal(before.state, 'awaiting_approval');
  validateStoredState(before, SESSION);
});

test('re-proposing a changed plan invalidates the old approval revision', () => {
  const oldState = awaiting();
  const oldToken = currentRevision(oldState);
  const edited = TWO_STEP_PLAN.map((step, index) =>
    index === 1 ? { ...step, instructions: 'Do the revised second thing.' } : step,
  );
  const next = proposePlan(oldState, { steps: edited }, T2);
  assert.equal(next.revision, 2);
  assert.notEqual(currentRevision(next), oldToken);
  expectCode(() => approvePlan(next, oldToken, T3), 'APPROVAL_MISMATCH');
  assert.equal(next.state, 'awaiting_approval');
});

test('approval requires the exact current token and locks the plan', () => {
  const state = awaiting();
  const token = currentRevision(state);
  expectCode(() => approvePlan(state, 'r1:00000000', T2), 'APPROVAL_MISMATCH');
  expectCode(() => approvePlan(state, `${token}x`, T2), 'APPROVAL_MISMATCH');
  const next = approvePlan(state, token, T2);
  assert.equal(next.state, 'executing');
  assert.equal(next.approvedRevision, token);
  expectCode(() => proposePlan(next, { steps: TWO_STEP_PLAN }, T3), 'FLOW_NOT_PLANNING');
  expectCode(() => approvePlan(next, token, T3), 'NOT_AWAITING_APPROVAL');
});

test('execution is one active step at a time and a failed check never completes it', () => {
  const initial = approved();
  expectCode(() => recordStepAttempt(initial, [], T2), 'NO_ACTIVE_STEP');
  const started = startNextStep(initial, T2);
  assert.equal(started.step.id, 's1');
  assert.equal(started.state.activeStepId, 's1');
  assert.equal(started.state.progress[0].status, 'active');
  expectCode(() => startNextStep(started.state, T2), 'STEP_ALREADY_ACTIVE');

  const failed = recordStepAttempt(
    started.state,
    [checkResult('check one a'), checkResult('check one b', 'failed')],
    T2,
  );
  assert.equal(failed.passed, false);
  assert.equal(failed.completed, false);
  assert.equal(failed.state.state, 'executing');
  assert.equal(failed.state.activeStepId, 's1');
  assert.equal(failed.state.progress[0].status, 'active');
  assert.equal(failed.state.progress[0].attemptCount, 1);
  assert.equal(failed.state.progress[0].lastAttempt.passed, false);

  const passed = recordStepAttempt(started.state, [checkResult('check one a'), checkResult('check one b')], T3);
  assert.equal(passed.passed, true);
  assert.equal(passed.completed, false);
  assert.equal(passed.state.activeStepId, null);
  assert.equal(passed.state.progress[0].status, 'completed');
  assert.equal(passed.state.state, 'executing');
  expectCode(() => recordStepAttempt(passed.state, [], T3), 'NO_ACTIVE_STEP');
});

test('only a passing final step completes the run, and completion is terminal', () => {
  let state = startNextStep(approved(), T2).state;
  state = recordStepAttempt(state, [checkResult('check one a'), checkResult('check one b')], T3).state;
  const stepTwo = startNextStep(state, T3);
  assert.equal(stepTwo.step.id, 's2');
  const done = recordStepAttempt(stepTwo.state, [checkResult('check two a')], T3);
  assert.equal(done.passed, true);
  assert.equal(done.completed, true);
  assert.equal(done.state.state, 'completed');
  assert.ok(done.state.completedAt);
  assert.equal(done.state.activeStepId, null);
  expectCode(() => startNextStep(done.state, T3), 'NOT_EXECUTING');
  expectCode(() => cancelRun(done.state, T3), 'ALREADY_COMPLETED');
  expectCode(() => proposePlan(done.state, { steps: TWO_STEP_PLAN }, T3), 'FLOW_NOT_PLANNING');
});

test('results must belong to the active step checks, and a partial result set cannot pass', () => {
  const state = startNextStep(approved(), T2).state;
  expectCode(() => recordStepAttempt(state, [checkResult('not an approved check')], T3), 'INVALID_CHECK_RESULTS');
  const partial = recordStepAttempt(state, [checkResult('check one a')], T3);
  assert.equal(partial.passed, false);
  assert.equal(partial.state.progress[0].status, 'active');
  expectCode(() => recordStepAttempt(state, [checkResult('check one a'), checkResult('check one b'), checkResult('extra')], T3), 'INVALID_CHECK_RESULTS');
});

test('cancelling releases the active step and resets it to pending without erasing attempts', () => {
  const started = startNextStep(approved(), T2).state;
  const failed = recordStepAttempt(started, [checkResult('check one a'), checkResult('check one b', 'failed')], T3).state;
  const cancelled = cancelRun(failed, T3);
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.activeStepId, null);
  assert.equal(cancelled.progress[0].status, 'pending');
  assert.equal(cancelled.progress[0].startedAt, undefined);
  assert.equal(cancelled.progress[0].attemptCount, 1);
  assert.equal(cancelled.progress[0].lastAttempt.passed, false);
  expectCode(() => startNextStep(cancelled, T3), 'NOT_EXECUTING');
  expectCode(() => proposePlan(cancelled, { steps: TWO_STEP_PLAN }, T3), 'FLOW_NOT_PLANNING');
  expectCode(() => cancelRun(cancelled, T3), 'ALREADY_CANCELLED');
});

test('a cancelled planning run has no approval or plan left executable', () => {
  const state = cancelRun(fresh(), T3);
  assert.equal(state.state, 'cancelled');
  validateStoredState(state, SESSION);
  expectCode(() => proposePlan(state, { steps: TWO_STEP_PLAN }, T3), 'FLOW_NOT_PLANNING');
});

test('a tampered check command or progress flag is detected as corrupt', () => {
  const state = approved();
  const editedPlan = structuredClone(state);
  editedPlan.plan.steps[0].checks[0] = 'echo replaced';
  expectCode(() => validateStoredState(editedPlan, SESSION), 'CORRUPT_STATE');

  const editedState = structuredClone(state);
  editedState.planHash = '0'.repeat(64);
  expectCode(() => validateStoredState(editedState, SESSION), 'CORRUPT_STATE');

  const started = startNextStep(state, T2).state;
  const fakePass = structuredClone(started);
  fakePass.progress[0].status = 'completed';
  expectCode(() => validateStoredState(fakePass, SESSION), 'CORRUPT_STATE');

  expectCode(() => validateStoredState(state, 'another-session'), 'CORRUPT_STATE');
});

test('a completed step cannot be edited back into an executable unapproved plan', () => {
  let state = startNextStep(approved(), T2).state;
  state = recordStepAttempt(state, [checkResult('check one a'), checkResult('check one b')], T3).state;
  const bad = structuredClone(state);
  bad.plan.steps[1].title = 'Edited after approval';
  expectCode(() => validateStoredState(bad, SESSION), 'CORRUPT_STATE');
});
