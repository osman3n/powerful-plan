import {
  ACTIVE_STATES,
  READ_ONLY_TOOLS,
  TOOL_NAMES,
  isDelegationTool,
} from './constants.js';

/**
 * Pure guard decision. Return undefined to allow, or a reason visible to the
 * model. Unknown tools are denied while planning; the allowlist is never
 * inferred from a tool's description or from model output.
 *
 * @param {string} name
 * @param {any} state
 * @param {{ verifying?: boolean, extraReadOnlyTools?: Iterable<string> }} [options]
 * @returns {string | undefined}
 */
export function guardDecision(name, state, options = {}) {
  if (!state || !ACTIVE_STATES.has(state.state)) return undefined;
  const { verifying = false, extraReadOnlyTools = [] } = options;

  if (verifying) {
    if (name === TOOL_NAMES.status) return undefined;
    return 'Powerful Planner host checks are running. Wait for powerful_planner_verify_step to return; only powerful_planner_status is available meanwhile.';
  }

  if (name === TOOL_NAMES.status) return undefined;

  if (isDelegationTool(name)) {
    return 'Powerful Planner blocks delegation, agent messaging and scheduling while a run is active. Delegated agents would run outside this host guard. Do the approved work in this session, one active step at a time.';
  }

  if (state.state === 'planning' || state.state === 'awaiting_approval') {
    if (name === TOOL_NAMES.propose) return undefined;
    if (READ_ONLY_TOOLS.has(name) || [...extraReadOnlyTools].includes(name)) return undefined;
    if (state.state === 'planning') {
      return 'Powerful Planner is in read-only planning. Editing, shell execution, and unlisted tools are blocked until the human approves a plan. Use read/search tools, then call powerful_planner_propose.';
    }
    return `Powerful Planner plan ${revisionLabel(state)} is awaiting human approval. Only read-only tools and powerful_planner_propose (to revise the plan) are allowed. You cannot approve; the human runs /powerful-planner approve ${revisionLabel(state)}.`;
  }

  // Executing.
  if (name === TOOL_NAMES.propose) {
    return 'The approved plan is immutable. powerful_planner_propose is blocked; finish the approved steps or ask the user to cancel the run.';
  }
  if (!state.activeStepId) {
    if (name === TOOL_NAMES.startStep) return undefined;
    if (name === 'ask_user_question') return undefined;
    return `No plan step is active. Call ${TOOL_NAMES.startStep} to begin the next approved step; other tools are blocked between steps.`;
  }
  const active = state.plan.steps.find((step) => step.id === state.activeStepId);
  if (name === TOOL_NAMES.startStep) {
    return `Step ${active.id} ("${active.title}") is already active. Finish it and call ${TOOL_NAMES.verifyStep}; only the next step may be started after it passes.`;
  }
  return undefined;
}

/** @param {any} state */
export function revisionLabel(state) {
  return state?.planHash ? `r${state.revision}:${state.planHash.slice(0, 8)}` : '(no plan yet)';
}

export function corruptGuardMessage() {
  return 'Powerful Planner state for this session is unreadable or corrupt, so all work tools are locked. Only powerful_planner_status is allowed so the problem can be inspected. Ask the user to run /powerful-planner cancel to recover; the unreadable state file is preserved.';
}
