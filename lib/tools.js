import { PlannerError } from './errors.js';
import { currentRevision } from './state.js';
import { TOOL_NAMES } from './constants.js';

const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
};

function requireSession(session) {
  if (!session?.sessionId || !session?.cwd) {
    throw new PlannerError('NO_WORKSPACE', 'Powerful Planner needs a workspace session with a working directory.');
  }
  return session;
}

function toolFailure(error, log) {
  if (error instanceof PlannerError) {
    return { ok: false, code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) };
  }
  const message = error instanceof Error ? error.message : String(error);
  try {
    log(`tool failed unexpectedly: ${error instanceof Error ? error.stack ?? message : message}`);
  } catch {
    // logging must never replace the tool response
  }
  return { ok: false, code: 'INTERNAL_ERROR', message: `Powerful Planner failed unexpectedly: ${message}` };
}

export function createTools({ service, sessionFor, log = () => {} }) {
  const active = (exec) => requireSession(sessionFor(exec?.agent));

  const definitions = [
    {
      name: TOOL_NAMES.status,
      description:
        'Show the Powerful Planner run for this session: state, goal, revision, steps, progress and check results. Always allowed while the mode is active, including while host checks run.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(_args, exec) {
        try {
          const { sessionId, cwd } = active(exec);
          const run = await service.getStatus({ sessionId, cwd });
          let message;
          if (!run) message = 'No Powerful Planner run exists in this session.';
          else if (run.verifying) message = `Host checks are running for ${run.verifying.stepId}. Wait for powerful_planner_verify_step to return.`;
          else if (run.state.state === 'planning') message = 'Planning is read-only. Call powerful_planner_propose with the steps when ready; only the human can approve them.';
          else if (run.state.state === 'awaiting_approval') message = `Awaiting human approval of ${currentRevision(run.state)}. The user must run /powerful-planner approve ${currentRevision(run.state)}.`;
          else if (run.state.state === 'executing') message = run.state.activeStepId ? `Active step: ${run.state.activeStepId}. Finish its work and call powerful_planner_verify_step.` : 'Approved and executing. Call powerful_planner_start_step to begin the next pending step.';
          else if (run.state.state === 'completed') message = 'Run completed: every approved step passed its host checks.';
          else message = 'Run cancelled. Start a new run with /powerful-planner <goal>.';
          return { ok: true, run, message };
        } catch (error) {
          return toolFailure(error, log);
        }
      },
    },
    {
      name: TOOL_NAMES.propose,
      description:
        'Submit or replace the complete ordered plan for the current planning run. Does not approve or start work. On success, wait for the human to approve the returned revision with /powerful-planner approve <revision>.',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            description:
              'The whole plan as ordered steps. Each step has a title, instructions for the agent, and one or more approved non-interactive shell checks that must exit 0 to pass.',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Short step title, at most 80 characters.' },
                instructions: { type: 'string', description: 'What the agent must do and finish in this step, at most 4000 characters.' },
                checks: {
                  type: 'array',
                  minItems: 1,
                  maxItems: 8,
                  items: { type: 'string', description: 'One shell command to run in the workspace. Exit 0 means pass.' },
                  description: 'One to eight shell checks run sequentially by the host for this step.',
                },
              },
              required: ['title', 'instructions', 'checks'],
              additionalProperties: false,
            },
          },
        },
        required: ['steps'],
        additionalProperties: false,
      },
      output: OUTPUT,
      async execute(args, exec) {
        try {
          const { sessionId, cwd } = active(exec);
          const state = await service.propose({ sessionId, cwd, steps: args?.steps });
          const revision = currentRevision(state);
          return {
            ok: true,
            state: state.state,
            revision,
            stepCount: state.plan.steps.length,
            message: `Plan saved as ${revision}. No work is approved yet. The human must run /powerful-planner approve ${revision}; do not call powerful_planner_start_step until they do.`,
          };
        } catch (error) {
          return toolFailure(error, log);
        }
      },
    },
    {
      name: TOOL_NAMES.startStep,
      description:
        'Begin the next pending step of the human-approved plan. Allowed only while executing and before the step is active. Returns the active step instructions and checks.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(_args, exec) {
        try {
          const { sessionId, cwd } = active(exec);
          const { state, step } = await service.startStep({ sessionId, cwd });
          return {
            ok: true,
            state: state.state,
            revision: currentRevision(state),
            step,
            message: `Started ${step.id} "${step.title}". Work on this step only, then call powerful_planner_verify_step. A step is complete only when every check passes.`,
          };
        } catch (error) {
          return toolFailure(error, log);
        }
      },
    },
    {
      name: TOOL_NAMES.verifyStep,
      description:
        'Run the active step approved checks on the host and record the result. Requires an active step. A step completes only when every check passes. Failed checks leave the step active for repair and retry; a passing final step completes the run.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: OUTPUT,
      async execute(_args, exec) {
        try {
          const { sessionId, cwd } = active(exec);
          const result = await service.verifyStep({ sessionId, cwd, signal: exec?.signal });
          if (result.discarded) {
            return {
              ok: false,
              code: 'VERIFY_DISCARDED',
              state: result.state?.state ?? null,
              message: `The check result was discarded because the run was ${result.reason === 'cancelled' ? 'cancelled' : 'changed while checks ran'}. Call powerful_planner_status before continuing.`,
            };
          }
          const index = result.state.plan.steps.findIndex((step) => step.id === result.step.id);
          const progress = result.state.progress[index];
          const pending = result.state.plan.steps.find((_step, i) => result.state.progress[i].status === 'pending');
          const nextStep = result.passed && result.state.state === 'executing' && pending ? { id: pending.id, title: pending.title } : null;
          let message;
          if (!result.passed) {
            message = `HOST CHECKS FAILED for ${result.step.id} (attempt ${progress.attemptCount}). The step is still active; repair the failures and call powerful_planner_verify_step again. Do not start another step and do not report this step complete.`;
          } else if (result.completed) {
            message = `All host checks passed for ${result.step.id}. Every approved step is complete; the Powerful Planner run is completed.`;
          } else {
            message = `All host checks passed for ${result.step.id}. Next: call powerful_planner_start_step to begin ${nextStep.id} "${nextStep.title}".`;
          }
          return {
            ok: true,
            passed: result.passed,
            verificationPassed: result.passed,
            completed: result.completed,
            state: result.state.state,
            revision: currentRevision(result.state),
            step: { id: result.step.id, title: result.step.title },
            attempt: progress.attemptCount,
            results: result.results,
            nextStep,
            message,
          };
        } catch (error) {
          return toolFailure(error, log);
        }
      },
    },
  ];
  return definitions;
}
