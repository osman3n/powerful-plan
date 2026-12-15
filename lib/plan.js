import { createHash } from 'node:crypto';
import { PlannerError } from './errors.js';
import { LIMITS } from './constants.js';

/** @typedef {{ id: string, title: string, instructions: string, checks: string[] }} PlanStep */
/** @typedef {{ steps: PlanStep[] }} Plan */

/**
 * Normalise model-supplied steps. Validation and trimming happen before a
 * revision is minted; a rejected proposal must never invalidate an old one.
 *
 * @param {unknown} input
 * @returns {Plan}
 */
export function normalizeProposedSteps(input) {
  const issues = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new PlannerError('INVALID_PLAN', 'propose expects an object with a steps array.');
  }
  const rawSteps = /** @type {{ steps?: unknown }} */ (input).steps;
  if (!Array.isArray(rawSteps)) {
    throw new PlannerError('INVALID_PLAN', 'steps must be an array.');
  }
  if (rawSteps.length < 1) issues.push('A plan needs at least one step.');
  if (rawSteps.length > LIMITS.steps) issues.push(`A plan may have at most ${LIMITS.steps} steps.`);

  let totalCommands = 0;
  let totalInstructions = 0;
  const steps = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const n = i + 1;
    const raw = rawSteps[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`Step ${n} must be an object.`);
      continue;
    }
    const step = /** @type {{ title?: unknown, instructions?: unknown, checks?: unknown }} */ (raw);

    if (typeof step.title !== 'string') {
      issues.push(`Step ${n}: title must be a string.`);
    } else if (titleProblem(step.title)) {
      issues.push(`Step ${n}: ${titleProblem(step.title)}`);
    }
    if (typeof step.instructions !== 'string') {
      issues.push(`Step ${n}: instructions must be a string.`);
    } else {
      const instructions = step.instructions.trim();
      if (!instructions) issues.push(`Step ${n}: instructions cannot be empty.`);
      if (instructions.length > LIMITS.instructionsChars) {
        issues.push(`Step ${n}: instructions may be at most ${LIMITS.instructionsChars} characters.`);
      }
      if (instructions.includes('\0')) issues.push(`Step ${n}: instructions cannot contain NUL.`);
      totalInstructions += instructions.length;
    }

    if (!Array.isArray(step.checks)) {
      issues.push(`Step ${n}: checks must be an array of shell command strings.`);
    } else {
      if (step.checks.length < 1) issues.push(`Step ${n}: needs at least one check command.`);
      if (step.checks.length > LIMITS.checksPerStep) {
        issues.push(`Step ${n}: may have at most ${LIMITS.checksPerStep} check commands.`);
      }
      totalCommands += step.checks.length;
      for (let c = 0; c < step.checks.length; c++) {
        const command = step.checks[c];
        if (typeof command !== 'string') {
          issues.push(`Step ${n}, check ${c + 1}: command must be a string.`);
        } else if (!command.trim()) {
          issues.push(`Step ${n}, check ${c + 1}: command cannot be empty.`);
        } else if (command.trim().length > LIMITS.commandChars) {
          issues.push(`Step ${n}, check ${c + 1}: command may be at most ${LIMITS.commandChars} characters.`);
        } else if (command.includes('\0')) {
          issues.push(`Step ${n}, check ${c + 1}: command cannot contain NUL.`);
        }
      }
    }
  }
  if (totalCommands > LIMITS.commandsTotal) {
    issues.push(`A plan may have at most ${LIMITS.commandsTotal} check commands in total.`);
  }
  if (totalInstructions > LIMITS.instructionsTotalChars) {
    issues.push(`A plan may have at most ${LIMITS.instructionsTotalChars} instruction characters in total.`);
  }
  if (issues.length > 0) {
    throw new PlannerError('INVALID_PLAN', `The plan was not accepted:\n- ${issues.join('\n- ')}`, {
      issues,
    });
  }

  return {
    steps: rawSteps.map((raw, index) => ({
      id: `s${index + 1}`,
      title: normalizeTitle(raw.title),
      instructions: raw.instructions.trim(),
      checks: raw.checks.map((command) => command.trim()),
    })),
  };
}

/** @param {string} value */
export function normalizeGoal(value) {
  if (typeof value !== 'string') return null;
  const goal = value.trim();
  if (!goal || goal.length > LIMITS.goalChars || goal.includes('\0')) return null;
  return goal;
}

/** @param {string} value */
function titleProblem(value) {
  const title = value.trim().replace(/\s+/g, ' ');
  if (!title) return 'title cannot be empty.';
  if (title.length > LIMITS.titleChars) return `title may be at most ${LIMITS.titleChars} characters.`;
  if (title.includes('\0')) return 'title cannot contain NUL.';
  return '';
}

/** @param {string} value */
function normalizeTitle(value) {
  return value.trim().replace(/\s+/g, ' ');
}

/**
 * Stable JSON: property order is fixed by constructing each object here.
 * @param {string} goal
 * @param {Plan} plan
 */
export function canonicalPlanJson(goal, plan) {
  return JSON.stringify({
    goal,
    steps: plan.steps.map((step) => ({
      id: step.id,
      title: step.title,
      instructions: step.instructions,
      checks: [...step.checks],
    })),
  });
}

/**
 * @param {string} goal
 * @param {Plan} plan
 */
export function planHash(goal, plan) {
  return createHash('sha256').update(canonicalPlanJson(goal, plan)).digest('hex');
}

/**
 * @param {number} revision
 * @param {string} hash
 */
export function revisionToken(revision, hash) {
  return `r${revision}:${hash.slice(0, 8)}`;
}

/** @param {string} token */
export function isRevisionToken(token) {
  return typeof token === 'string' && /^r[1-9]\d*:[0-9a-f]{8}$/.test(token);
}

/**
 * Validate a persisted plan, including ids, trimming and exact shape. Anything
 * that would not survive a fresh proposal is corruption, not a usable plan.
 *
 * @param {unknown} plan
 * @param {string} goal
 * @returns {Plan}
 */
export function validateStoredPlan(plan, goal) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new PlannerError('CORRUPT_STATE', 'State plan is not an object.');
  }
  if (Object.keys(plan).some((key) => key !== 'steps')) {
    throw new PlannerError('CORRUPT_STATE', 'State plan has unknown fields.');
  }
  const normalized = normalizeProposedSteps(plan);
  // Raw stored steps must equal their normal form, field-for-field.
  const rawSteps = /** @type {{ steps: unknown[] }} */ (plan).steps;
  if (rawSteps.length !== normalized.steps.length) {
    throw new PlannerError('CORRUPT_STATE', 'State plan step count changed during validation.');
  }
  for (let i = 0; i < rawSteps.length; i++) {
    const raw = /** @type {Record<string, unknown>} */ (rawSteps[i]);
    const expected = normalized.steps[i];
    const keys = Object.keys(raw);
    if (keys.length !== 4 || !['id', 'title', 'instructions', 'checks'].every((key) => key in raw)) {
      throw new PlannerError('CORRUPT_STATE', `State plan step ${i + 1} does not have the canonical fields.`);
    }
    if (
      raw.id !== expected.id ||
      raw.title !== expected.title ||
      raw.instructions !== expected.instructions ||
      !Array.isArray(raw.checks) ||
      raw.checks.length !== expected.checks.length ||
      raw.checks.some((command, index) => command !== expected.checks[index])
    ) {
      throw new PlannerError('CORRUPT_STATE', `State plan step ${i + 1} is not canonical.`);
    }
  }
  void goal;
  return normalized;
}
