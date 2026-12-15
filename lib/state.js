import {
  CHECK_STATUSES,
  PROGRESS_STATUSES,
  SCHEMA_VERSION,
  STATES,
} from './constants.js';
import { PlannerError } from './errors.js';
import {
  isRevisionToken,
  normalizeGoal,
  normalizeProposedSteps,
  planHash,
  revisionToken,
  validateStoredPlan,
} from './plan.js';

const STATE_KEYS = Object.freeze([
  'schemaVersion',
  'sessionId',
  'runId',
  'state',
  'goal',
  'revision',
  'plan',
  'planHash',
  'approvedRevision',
  'approvedAt',
  'activeStepId',
  'progress',
  'createdAt',
  'updatedAt',
  'completedAt',
  'cancelledAt',
]);

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function record(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** @param {unknown} value */
function timestamp(value) {
  return typeof value === 'string' && value.length > 0;
}

/** @param {unknown} value */
function optionalTimestamp(value) {
  return value === null || timestamp(value);
}

/** @param {unknown} value */
function corrupt(message) {
  return new PlannerError('CORRUPT_STATE', `Powerful Planner state is invalid: ${message}`);
}

/**
 * @param {Record<string, any>} state
 * @param {string} reason
 */
function assertInvariant(condition, reason) {
  if (!condition) throw corrupt(reason);
}

/**
 * Validate the durable record. This is intentionally strict: a hand-edited,
 * truncated or mismatched plan must not be executable or approvable.
 *
 * @param {unknown} input
 * @param {string} expectedSessionId
 */
export function validateStoredState(input, expectedSessionId) {
  assertInvariant(record(input), 'the root is not an object');
  const state = /** @type {Record<string, any>} */ (input);
  assertInvariant(
    Object.keys(state).length === STATE_KEYS.length && STATE_KEYS.every((key) => key in state),
    'the root fields do not match the schema',
  );
  assertInvariant(state.schemaVersion === SCHEMA_VERSION, 'unsupported schemaVersion');
  assertInvariant(typeof state.sessionId === 'string' && state.sessionId.length > 0, 'missing sessionId');
  assertInvariant(state.sessionId === expectedSessionId, 'sessionId does not match this session');
  assertInvariant(typeof state.runId === 'string' && state.runId.length > 0, 'missing runId');
  assertInvariant(STATES.includes(state.state), 'unknown flow state');
  assertInvariant(normalizeGoal(state.goal) === state.goal, 'goal is not normalised');
  assertInvariant(Number.isInteger(state.revision) && state.revision >= 0, 'revision is not a non-negative integer');
  assertInvariant(timestamp(state.createdAt) && timestamp(state.updatedAt), 'missing timestamps');
  assertInvariant(optionalTimestamp(state.completedAt), 'invalid completedAt');
  assertInvariant(optionalTimestamp(state.cancelledAt), 'invalid cancelledAt');
  assertInvariant(optionalTimestamp(state.approvedAt), 'invalid approvedAt');
  assertInvariant(state.approvedRevision === null || isRevisionToken(state.approvedRevision), 'invalid approvedRevision');
  assertInvariant(Array.isArray(state.progress), 'progress is not an array');

  const hasPlan = state.plan !== null;
  let plan = null;
  let token = null;
  if (hasPlan) {
    plan = validateStoredPlan(state.plan, state.goal);
    assertInvariant(state.revision >= 1, 'a plan needs a revision');
    const hash = planHash(state.goal, plan);
    assertInvariant(state.planHash === hash, 'planHash does not match goal and steps');
    token = revisionToken(state.revision, hash);
    assertInvariant(Array.isArray(state.plan.steps) && state.plan.steps.length > 0, 'a plan needs steps');
    assertInvariant(state.progress.length === plan.steps.length, 'progress does not align with steps');
  } else {
    assertInvariant(state.revision === 0, 'a missing plan must have revision zero');
    assertInvariant(state.planHash === null, 'a missing plan cannot have a hash');
    assertInvariant(state.progress.length === 0, 'a missing plan cannot have progress');
  }

  for (const [index, progress] of state.progress.entries()) {
    validateProgress(progress, index);
  }

  const completedAt = state.completedAt !== null;
  const cancelledAt = state.cancelledAt !== null;
  assertInvariant(!(completedAt && cancelledAt), 'a run cannot be both completed and cancelled');
  assertInvariant(state.state === 'completed' ? completedAt : !completedAt, 'completedAt disagrees with state');
  assertInvariant(state.state === 'cancelled' ? cancelledAt : !cancelledAt, 'cancelledAt disagrees with state');

  const approved = state.approvedRevision !== null;
  assertInvariant(approved === (state.approvedAt !== null), 'approvedRevision and approvedAt disagree');
  if (approved) {
    assertInvariant(hasPlan, 'approval without a plan');
    assertInvariant(state.approvedRevision === token, 'approvedRevision does not match the current plan revision');
  }
  const approvedState = ['executing', 'completed'].includes(state.state);
  assertInvariant(approvedState ? approved : true, 'executing/completed state needs approval');
  assertInvariant(hasPlan || !approved, 'approval without a plan');
  if (state.state === 'awaiting_approval') {
    assertInvariant(hasPlan, 'awaiting approval without a plan');
    assertInvariant(!approved, 'awaiting approval cannot carry an approval');
  }

  if (state.state === 'planning') {
    assertInvariant(!hasPlan, 'planning cannot already contain a plan');
    assertInvariant(!approved, 'planning cannot carry an approval');
  }

  const active = state.activeStepId !== null;
  if (active) {
    assertInvariant(typeof state.activeStepId === 'string', 'activeStepId is not a string');
    assertInvariant(hasPlan && plan.steps.some((step) => step.id === state.activeStepId), 'activeStepId names no step');
    assertInvariant(state.state === 'executing', 'only an executing run can have an active step');
    const index = plan.steps.findIndex((step) => step.id === state.activeStepId);
    assertInvariant(state.progress[index].status === 'active', 'activeStepId does not match active progress');
    assertInvariant(
      state.progress.slice(0, index).every((progress) => progress.status === 'completed'),
      'a completed-step prefix is required before the active step',
    );
    assertInvariant(
      state.progress.every((progress, i) => i <= index || progress.status === 'pending'),
      'no step after the active step may have started',
    );
    assertInvariant(
      state.progress.filter((progress) => progress.status === 'active').length === 1,
      'exactly one progress entry must be active',
    );
  } else {
    assertInvariant(
      state.progress.every((progress) => progress.status !== 'active'),
      'progress is active without an activeStepId',
    );
  }

  if (hasPlan) {
    const statuses = state.progress.map((progress) => progress.status);
    const done = statuses.filter((status) => status === 'completed').length;
    const pendingStart = state.progress.findIndex((progress) => progress.status !== 'completed');
    if (state.state === 'completed') {
      assertInvariant(done === statuses.length && state.activeStepId === null, 'completed state needs every step completed');
    } else if (state.state === 'executing') {
      const allDone = done === statuses.length;
      assertInvariant(!allDone, 'all steps completed but state is still executing');
      assertInvariant(!active || state.progress.findIndex((progress) => progress.status === 'active') === pendingStart, 'active step is out of order');
      for (let i = 0; i < state.progress.length; i++) {
        const progress = state.progress[i];
        if (progress.status === 'pending') {
          assertInvariant(progress.attemptCount === 0, 'an unstarted step has attempts');
          assertInvariant(progress.lastAttempt === undefined, 'an unstarted step has an attempt result');
        } else if (progress.status === 'completed') {
          assertInvariant(progress.attemptCount >= 1 && progress.lastAttempt?.passed === true, 'completed step lacks a passing attempt');
        } else if (progress.status === 'active') {
          assertInvariant(progress.lastAttempt === undefined || progress.lastAttempt.passed === false, 'active step has a passing attempt');
        }
      }
    } else if (state.state === 'awaiting_approval') {
      assertInvariant(
        state.progress.every(
          (progress) => progress.status === 'pending' && progress.attemptCount === 0 && progress.lastAttempt === undefined,
        ),
        'awaiting approval must have untouched progress',
      );
    } else if (state.state === 'cancelled') {
      assertInvariant(
        statuses.every((status, index) => index < done ? status === 'completed' : status === 'pending'),
        'cancelled progress must be a completed prefix then pending',
      );
      for (const [index, progress] of state.progress.entries()) {
        if (progress.status === 'completed') {
          assertInvariant(progress.attemptCount >= 1 && progress.lastAttempt?.passed === true, 'completed step lacks a passing attempt');
        } else if (index >= done) {
          // A pending step may retain failed attempts if its active run was cancelled.
          assertInvariant(progress.startedAt === undefined, 'a pending step cannot have startedAt');
          assertInvariant(progress.lastAttempt === undefined || progress.lastAttempt.passed === false, 'a pending step has a passing attempt');
        }
      }
    }
    assertInvariant(
      state.progress
        .slice(0, state.state === 'completed' ? state.progress.length : done)
        .every((progress) => progress.status === 'completed'),
      'completed progress is not a prefix',
    );
  }

  if (state.state === 'completed') assertInvariant(hasPlan && approved, 'completed state needs an approved plan');

  return state;
}

/** @param {unknown} progress @param {number} index */
function validateProgress(progress, index) {
  assertInvariant(record(progress), `progress[${index}] is not an object`);
  const p = /** @type {Record<string, any>} */ (progress);
  assertInvariant(PROGRESS_STATUSES.has(p.status), `progress[${index}] has an unknown status`);
  assertInvariant(Number.isInteger(p.attemptCount) && p.attemptCount >= 0, `progress[${index}] has an invalid attemptCount`);
  assertInvariant(p.startedAt === undefined || timestamp(p.startedAt), `progress[${index}] has an invalid startedAt`);
  assertInvariant(p.completedAt === undefined || timestamp(p.completedAt), `progress[${index}] has an invalid completedAt`);
  if (p.status === 'pending') {
    assertInvariant(p.startedAt === undefined, `progress[${index}] pending step has startedAt`);
    assertInvariant(p.completedAt === undefined, `progress[${index}] pending step has completedAt`);
  }
  if (p.status === 'active') {
    assertInvariant(timestamp(p.startedAt), `progress[${index}] active step lacks startedAt`);
    assertInvariant(p.completedAt === undefined, `progress[${index}] active step has completedAt`);
  }
  if (p.status === 'completed') {
    assertInvariant(timestamp(p.startedAt) && timestamp(p.completedAt), `progress[${index}] completed step lacks timestamps`);
  }
  if (p.lastAttempt !== undefined) validateAttempt(p.lastAttempt, index);
}

/** @param {unknown} attempt @param {number} index */
function validateAttempt(attempt, index) {
  assertInvariant(record(attempt), `progress[${index}].lastAttempt is not an object`);
  const a = /** @type {Record<string, any>} */ (attempt);
  assertInvariant(timestamp(a.at), `progress[${index}].lastAttempt lacks at`);
  assertInvariant(typeof a.passed === 'boolean', `progress[${index}].lastAttempt has invalid passed`);
  assertInvariant(Array.isArray(a.results), `progress[${index}].lastAttempt results is not an array`);
  for (const [rIndex, result] of a.results.entries()) {
    validateCheckResult(result, `progress[${index}].lastAttempt.results[${rIndex}]`);
  }
  if (a.passed) {
    assertInvariant(a.results.length > 0 && a.results.every((result) => result.status === 'passed'), `progress[${index}] claims passed with non-passing results`);
  }
}

/** @param {unknown} result @param {string} label */
export function validateCheckResult(result, label = 'check result') {
  assertInvariant(record(result), `${label} is not an object`);
  const r = /** @type {Record<string, any>} */ (result);
  assertInvariant(typeof r.command === 'string', `${label} lacks command`);
  assertInvariant(CHECK_STATUSES.has(r.status), `${label} has an unknown status`);
  assertInvariant(r.exitCode === null || Number.isInteger(r.exitCode), `${label} has invalid exitCode`);
  assertInvariant(r.signal === null || typeof r.signal === 'string', `${label} has invalid signal`);
  assertInvariant(typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) && r.durationMs >= 0, `${label} has invalid durationMs`);
  assertInvariant(typeof r.stdout === 'string' && typeof r.stderr === 'string', `${label} lacks output strings`);
  assertInvariant(typeof r.truncated === 'boolean', `${label} lacks truncated`);
  assertInvariant(r.error === undefined || typeof r.error === 'string', `${label} has invalid error`);
  return r;
}

/** @param {string} value @param {string} field */
function assertText(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new PlannerError('INVALID_ARGUMENT', `${field} must be a non-empty string.`);
  }
}

/**
 * @param {{ sessionId: string, runId: string, goal: string, now: string }} input
 */
export function createPlanningState({ sessionId, runId, goal, now }) {
  assertText(sessionId, 'sessionId');
  assertText(runId, 'runId');
  assertText(now, 'now');
  const normalizedGoal = normalizeGoal(goal);
  if (!normalizedGoal) throw new PlannerError('INVALID_GOAL', 'The goal must be non-empty and at most 2000 characters.');
  return validateStoredState(
    {
      schemaVersion: SCHEMA_VERSION,
      sessionId,
      runId,
      state: 'planning',
      goal: normalizedGoal,
      revision: 0,
      plan: null,
      planHash: null,
      approvedRevision: null,
      approvedAt: null,
      activeStepId: null,
      progress: [],
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      cancelledAt: null,
    },
    sessionId,
  );
}

/** @param {any} state */
function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

/**
 * @param {any} inputState
 * @param {unknown} stepsInput
 * @param {string} now
 */
export function proposePlan(inputState, stepsInput, now) {
  const expectedSessionId = inputState?.sessionId;
  const state = clone(validateStoredState(inputState, expectedSessionId));
  if (!['planning', 'awaiting_approval'].includes(state.state)) {
    throw new PlannerError(
      'FLOW_NOT_PLANNING',
      state.state === 'executing' || state.state === 'completed'
        ? 'This plan is already approved. The approved plan cannot be replaced.'
        : 'There is no active Powerful Planner run to plan.',
    );
  }
  const plan = normalizeProposedSteps(stepsInput);
  const hash = planHash(state.goal, plan);
  state.revision += 1;
  state.plan = plan;
  state.planHash = hash;
  state.state = 'awaiting_approval';
  state.approvedRevision = null;
  state.approvedAt = null;
  state.activeStepId = null;
  state.progress = plan.steps.map(() => ({ status: 'pending', attemptCount: 0 }));
  state.completedAt = null;
  state.cancelledAt = null;
  state.updatedAt = now;
  return validateStoredState(state, state.sessionId);
}

/**
 * @param {any} inputState
 * @param {string} token
 * @param {string} now
 */
export function approvePlan(inputState, token, now) {
  const state = clone(validateStoredState(inputState, inputState?.sessionId));
  if (state.state !== 'awaiting_approval' || !state.plan) {
    throw new PlannerError('NOT_AWAITING_APPROVAL', 'There is no plan awaiting approval.');
  }
  const current = revisionToken(state.revision, state.planHash);
  if (typeof token !== 'string' || token.trim() !== current) {
    throw new PlannerError(
      'APPROVAL_MISMATCH',
      `That approval does not match the current plan revision (${current}). Review it with /powerful-planner status.`,
    );
  }
  state.state = 'executing';
  state.approvedRevision = current;
  state.approvedAt = now;
  state.updatedAt = now;
  return validateStoredState(state, state.sessionId);
}

/**
 * @param {any} inputState
 * @param {string} now
 */
export function startNextStep(inputState, now) {
  const state = clone(validateStoredState(inputState, inputState?.sessionId));
  if (state.state !== 'executing') {
    throw new PlannerError('NOT_EXECUTING', 'No approved plan is executing.');
  }
  if (state.activeStepId) {
    const index = state.plan.steps.findIndex((step) => step.id === state.activeStepId);
    throw new PlannerError('STEP_ALREADY_ACTIVE', `Step ${state.activeStepId} ("${state.plan.steps[index].title}") is already active.`);
  }
  const index = state.progress.findIndex((progress) => progress.status === 'pending');
  if (index < 0) throw new PlannerError('NO_PENDING_STEPS', 'There are no pending steps.');
  const step = state.plan.steps[index];
  state.progress[index] = { ...state.progress[index], status: 'active', startedAt: now };
  state.activeStepId = step.id;
  state.updatedAt = now;
  return { state: validateStoredState(state, state.sessionId), step };
}

/**
 * @param {any} inputState
 * @param {any[]} results
 * @param {string} now
 */
export function recordStepAttempt(inputState, results, now) {
  const state = clone(validateStoredState(inputState, inputState?.sessionId));
  if (state.state !== 'executing' || !state.activeStepId) {
    throw new PlannerError('NO_ACTIVE_STEP', 'There is no active step to verify.');
  }
  if (!Array.isArray(results) || results.length > state.plan.steps.length * 8) {
    throw new PlannerError('INVALID_CHECK_RESULTS', 'Check results must be an array.');
  }
  const index = state.plan.steps.findIndex((step) => step.id === state.activeStepId);
  const step = state.plan.steps[index];
  if (results.length > step.checks.length) {
    throw new PlannerError('INVALID_CHECK_RESULTS', 'More check results than checks were provided.');
  }
  for (const [rIndex, result] of results.entries()) {
    validateCheckResult(result, `results[${rIndex}]`);
    if (result.command !== step.checks[rIndex]) {
      throw new PlannerError('INVALID_CHECK_RESULTS', `Result ${rIndex + 1} does not belong to the active step's checks.`);
    }
  }
  const passed = results.length === step.checks.length && results.every((result) => result.status === 'passed');
  const progress = state.progress[index];
  const attempt = { at: now, passed, results: clone(results) };
  state.progress[index] = {
    ...progress,
    attemptCount: progress.attemptCount + 1,
    lastAttempt: attempt,
  };
  state.updatedAt = now;
  let completed = false;
  if (passed) {
    state.progress[index] = {
      ...state.progress[index],
      status: 'completed',
      completedAt: now,
    };
    state.activeStepId = null;
    const allDone = state.progress.every((entry) => entry.status === 'completed');
    if (allDone) {
      state.state = 'completed';
      state.completedAt = now;
      completed = true;
    }
  }
  return {
    state: validateStoredState(state, state.sessionId),
    step,
    passed,
    completed,
  };
}

/**
 * @param {any} inputState
 * @param {string} now
 */
export function cancelRun(inputState, now) {
  const state = clone(validateStoredState(inputState, inputState?.sessionId));
  if (state.state === 'completed') throw new PlannerError('ALREADY_COMPLETED', 'This run is already completed.');
  if (state.state === 'cancelled') throw new PlannerError('ALREADY_CANCELLED', 'This run is already cancelled.');
  state.state = 'cancelled';
  state.cancelledAt = now;
  state.updatedAt = now;
  state.activeStepId = null;
  state.progress = state.progress.map((progress) => {
    if (progress.status !== 'active') return progress;
    const { startedAt: _startedAt, ...rest } = progress;
    return { ...rest, status: 'pending' };
  });
  return validateStoredState(state, state.sessionId);
}

/** @param {any} state */
export function currentRevision(state) {
  if (!state?.plan) return null;
  return revisionToken(state.revision, state.planHash);
}
