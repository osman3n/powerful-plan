import { createCommand } from './lib/commands.js';
import { Config, normalizeConfig } from './lib/config.js';
import { POLICY_ORDER, POLICY_SECTION_NAME } from './lib/constants.js';
import { corruptPolicyText } from './lib/prompt.js';
import { PlannerService } from './lib/service.js';
import { sessionOf } from './lib/session.js';
import { createTools } from './lib/tools.js';

export const name = 'powerful-planner';
export const inject = ['tools', 'systemPrompt', 'commands'];
export { Config };

function makeLog(ctx) {
  return (message) => {
    const text = `powerful-planner: ${String(message).replace(/^powerful-planner:\s*/, '')}`;
    try {
      if (typeof ctx?.logger?.info === 'function') {
        ctx.logger.info(text);
        return;
      }
    } catch {
      // fall back below
    }
    try {
      console.warn(text);
    } catch {
      // logging is best-effort only
    }
  };
}

export function apply(ctx, rawConfig) {
  const log = makeLog(ctx);
  const config = normalizeConfig(rawConfig);
  const service = new PlannerService({ config, log });
  const sessionFor = (agent) => sessionOf(ctx, agent);
  const disposers = [];

  const track = (dispose) => {
    if (typeof dispose === 'function') disposers.push(dispose);
  };
  const cleanup = () => {
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // one failing disposer must not keep the others alive
      }
    }
  };

  try {
    for (const definition of createTools({ service, sessionFor, log })) {
      track(ctx.tools.register(definition));
    }

    // The policy must be in place before the guard can lock a tool.
    track(
      ctx.systemPrompt.section({
        name: POLICY_SECTION_NAME,
        order: POLICY_ORDER,
        text(context) {
          try {
            const agent = context?.agent ?? context?.scope?.agent;
            return service.policyTextFor(sessionFor(agent));
          } catch (error) {
            log(`policy assembly failed: ${error instanceof Error ? error.message : String(error)}`);
            return corruptPolicyText();
          }
        },
      }),
    );

    track(ctx.commands.register(createCommand({ service, sessionFor })));

    // Register the guard last, after everything it depends on exists.
    track(
      ctx.tools.guard((execution) => {
        const agent = execution?.agent;
        const session = sessionFor(agent);
        if (!session.sessionId) return undefined;
        try {
          return service.guard(execution?.name, session);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          log(`guard failed; failing closed: ${message}`);
          return `Powerful Planner could not check its plan state (${message}), so work tools are locked. Ask the user to run /powerful-planner cancel to recover.`;
        }
      }),
    );

    if (typeof ctx.effect === 'function') ctx.effect(() => cleanup);
    log('loaded: 4 plan tools, policy section, slash command and monotonic guard');
  } catch (error) {
    cleanup();
    throw error;
  }
}
