import { currentRevision } from './state.js';

function mark(state, index) {
  const progress = state.progress[index];
  if (progress.status === 'completed') return 'x';
  if (progress.status === 'active') return '>';
  return ' ';
}

function stateLine(state) {
  switch (state.state) {
    case 'planning':
      return 'Planning (read-only). Call powerful_planner_propose when the steps are ready.';
    case 'awaiting_approval':
      return `Awaiting human approval of ${currentRevision(state)}. Only the user can approve: /powerful-planner approve ${currentRevision(state)}`;
    case 'executing':
      if (state.activeStepId) {
        return `Executing ${state.activeStepId}. When the work is done, call powerful_planner_verify_step.`;
      }
      return 'Approved and executing. Call powerful_planner_start_step to begin the next pending step.';
    case 'completed':
      return 'Completed. Every approved step passed its host checks.';
    case 'cancelled':
      return 'Cancelled. Start a new run with /powerful-planner <goal>.';
    default:
      return state.state;
  }
}

/** Human-readable snapshot for the slash command. */
export function formatStatus(snapshot) {
  if (!snapshot) return 'Powerful Planner: no run recorded for this session.';
  const { state, verifying } = snapshot;
  const lines = [];
  lines.push(`Powerful Planner — ${state.state}`);
  lines.push(`Goal: ${state.goal}`);
  if (!state.plan) {
    lines.push('Revision: (no plan proposed yet)');
  } else {
    lines.push(`Revision: ${currentRevision(state)}`);
    lines.push(`Steps: ${state.progress.filter((p) => p.status === 'completed').length}/${state.plan.steps.length} completed`);
  }
  if (verifying) lines.push(`Host checks are running for ${verifying.stepId}.`);
  if (state.plan) {
    lines.push('');
    for (const [index, step] of state.plan.steps.entries()) {
      const progress = state.progress[index];
      const attempts = progress.attemptCount > 0 ? `, attempts: ${progress.attemptCount}` : '';
      lines.push(`[${mark(state, index)}] ${step.id} ${step.title} (${progress.status}${attempts})`);
      if (state.state === 'awaiting_approval') {
        lines.push(`    ${step.instructions}`);
        for (const check of step.checks) lines.push(`    check: ${check}`);
      }
      if (progress.lastAttempt && !progress.lastAttempt.passed && state.state !== 'awaiting_approval') {
        for (const [i, result] of progress.lastAttempt.results.entries()) {
          if (result.status !== 'passed') {
            lines.push(`    failed check ${i + 1}: ${result.command} (${result.status}${result.exitCode !== null ? `, exit ${result.exitCode}` : ''})`);
          }
        }
      }
    }
  }
  lines.push('');
  lines.push(stateLine(state));
  return lines.join('\n');
}

export function activeStepSummary(state) {
  if (!state.activeStepId) return null;
  const index = state.plan.steps.findIndex((step) => step.id === state.activeStepId);
  if (index < 0) return null;
  return state.plan.steps[index];
}
