import { COMMAND_NAME } from './constants.js';
import { PlannerError } from './errors.js';
import { formatStatus } from './format.js';

const HELP = [
  'Powerful Plan — a stricter, headless plan mode for this session.',
  '/powerful-plan                    arm plan mode; send your goal as the next message',
  '/powerful-plan <goal>              start a read-only planning run',
  '/powerful-plan start <goal>        same, for a goal beginning with a reserved word',
  '/powerful-plan status              show the plan, approval revision and progress',
  '/powerful-plan approve <revision>  approve exactly the revision shown (human only)',
  '/powerful-plan cancel              cancel the live run or disarm an idle plan mode; also recovers unreadable state',
  '/powerful-plan help                show this text',
  '',
  'The agent proposes steps with powerful_plan_propose. No work starts until you approve.',
  'After approval the agent works one step at a time; only host-run check results can complete a step.',
].join('\n');

function ok(text) {
  return { kind: 'success', text };
}

function fail(text) {
  return { kind: 'error', text };
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

export function createCommand({ service, sessionFor }) {
  async function status(session) {
    try {
      return ok(formatStatus(await service.getStatus(session)));
    } catch (error) {
      return fail(messageOf(error));
    }
  }

  async function runGoal(session, goal) {
    try {
      const { state } = await service.startRun({ ...session, goal });
      return ok(
        `Powerful Plan planning started (run ${state.runId}). The agent is read-only until you approve its proposal.\n\n${formatStatus({ state, verifying: null })}`,
      );
    } catch (error) {
      if (error instanceof PlannerError) return fail(error.message);
      return fail(messageOf(error));
    }
  }

  async function arm(session) {
    try {
      const result = await service.arm(session);
      return ok(
        result.already
          ? 'Powerful Plan is already armed. Send your goal as the next message. It will become the run goal and the agent will start in read-only planning.'
          : 'Powerful Plan armed. Send your goal as the next message. It will become the run goal and the agent will start in read-only planning. Use /powerful-plan cancel to disarm.',
      );
    } catch (error) {
      return fail(error instanceof PlannerError ? error.message : messageOf(error));
    }
  }

  return {
    name: COMMAND_NAME,
    description:
      'Powerful Plan — headless read-only planning with human approval and host-run checks. Use /powerful-plan to arm plan mode, or /powerful-plan <goal>, status, approve <revision>, cancel or help.',
    input: { hint: '[<goal>|start <goal>|status|approve <revision>|cancel|help]' },
    async handler(invocation) {
      const session = sessionFor(invocation?.agent);
      if (!session.sessionId || !session.cwd) {
        return fail('Powerful Plan needs a workspace session with a working directory.');
      }
      const raw = String(invocation?.rawInput ?? '').trim();
      if (raw === '') return arm(session);
      if (raw === 'help') return ok(HELP);
      const words = raw.split(/\s+/);
      const verb = words[0];

      if (verb === 'status') {
        if (words.length !== 1) return fail('Usage: /powerful-plan status');
        return status(session);
      }
      if (verb === 'approve') {
        if (words.length !== 2) {
          return fail('Usage: /powerful-plan approve <revision> (for example r1:0123abcd). Run /powerful-plan status to read the exact revision.');
        }
        try {
          const state = await service.approve({ ...session, token: words[1] });
          return ok(
            `Approved ${words[1]}. The plan is now locked and execution may begin with powerful_plan_start_step.\n\n${formatStatus({ state, verifying: null })}`,
          );
        } catch (error) {
          return fail(error instanceof PlannerError ? error.message : messageOf(error));
        }
      }
      if (verb === 'cancel') {
        if (words.length !== 1) {
          return fail('Usage: /powerful-plan cancel (it takes no arguments). To start a goal beginning with "cancel", use /powerful-plan start <goal>.');
        }
        try {
          const result = await service.cancel(session);
          if (result.disarmed) {
            return ok(
              'Powerful Plan disarmed. No planning run was started and work tools are unchanged. Use /powerful-plan to arm it again.',
            );
          }
          if (result.recovered) {
            return ok(
              `Powerful Plan recovered unreadable state. The damaged file was moved to ${result.backup ?? '(preserved backup)'}. Work tools are unlocked; start a new run with /powerful-plan <goal>.`,
            );
          }
          return ok(
            `Powerful Plan cancelled.${result.abortedChecks ? ' An in-flight host verification was aborted and its result will be discarded.' : ''} Work tools are unlocked.\n\n${formatStatus({ state: result.state, verifying: null })}`,
          );
        } catch (error) {
          return fail(error instanceof PlannerError ? error.message : messageOf(error));
        }
      }
      if (verb === 'start') {
        const goal = raw.slice('start'.length).trim();
        if (!goal) return fail('Usage: /powerful-plan start <goal>');
        return runGoal(session, goal);
      }
      if (verb === 'help') return fail(`Usage: /powerful-plan help\n\n${HELP}`);
      return runGoal(session, raw);
    },
  };
}
