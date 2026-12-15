import { TOOL_NAMES } from './constants.js';

/** @param {any} state */
export function policyText(state) {
  if (!state) return '';
  const token = state.planHash ? `r${state.revision}:${state.planHash.slice(0, 8)}` : '';

  if (state.state === 'planning') {
    return [
      '## Powerful Planner plan mode',
      `A human started a Powerful Planner run. Goal: ${state.goal}`,
      'Planning is read-only: no edits, shell execution, delegated agents, messaging, or scheduling are allowed. Use read/search tools to make the plan concrete.',
      `When ready, call ${TOOL_NAMES.propose} with ordered steps. Every step needs a title, clear instructions, and at least one executable check command. The host runs those checks; the whole plan becomes visible for human review.`,
      'You cannot approve your own plan. After proposing, wait for the human to approve the exact revision in the app. Re-propose if the human asks for changes before approval.',
    ].join('\n');
  }

  if (state.state === 'awaiting_approval') {
    const lines = [
      '## Powerful Planner plan mode',
      `Plan ${token} is awaiting human approval. It is not approved and no work is permitted.`,
      `Only read-only tools and ${TOOL_NAMES.propose} are allowed. To revise the plan before approval, call ${TOOL_NAMES.propose}; this creates a new revision and invalidates the old approval.`,
      `The human approves with /powerful-planner approve ${token}. You have no approve tool. Do not perform the plan until the host state says executing.`,
    ];
    return lines.join('\n');
  }

  if (state.state === 'executing') {
    const lines = [
      '## Powerful Planner plan mode',
      `Plan ${token} is approved. Work only within its approved steps.`,
      'Delegation, agent messaging and scheduling are blocked while this run is active. Do not call powerful_planner_propose; the approved plan is immutable.',
    ];
    if (!state.activeStepId) {
      const index = state.progress.findIndex((progress) => progress.status === 'pending');
      const next = state.plan.steps[index];
      lines.push(
        `No step is active. Call ${TOOL_NAMES.startStep} to begin step ${next.id} ("${next.title}"). Other work tools are blocked between steps.`,
      );
      return lines.join('\n');
    }
    const index = state.plan.steps.findIndex((step) => step.id === state.activeStepId);
    const step = state.plan.steps[index];
    lines.push(
      `Active step ${step.id}: ${step.title}`,
      step.instructions,
      `Approved checks (${step.checks.length}), run by the host:`,
      ...step.checks.map((command, i) => `${i + 1}. ${command}`),
      `When the step's work is ready, call ${TOOL_NAMES.verifyStep}. The host runs every check in order; the step is complete only if all exit 0. A failure or timeout leaves the step active for repair and retry. Never claim a step is complete without a passed:true result from the host.`,
    );
    return lines.join('\n');
  }
  return '';
}

export function corruptPolicyText() {
  return '## Powerful Planner plan mode\nThe Powerful Planner state for this session is unreadable or corrupt. Work tools are locked. Only powerful_planner_status is allowed until the user runs /powerful-planner cancel to recover.';
}
