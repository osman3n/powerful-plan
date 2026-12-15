import { isAbsolute } from 'node:path';

/** Resolve a DSH agent's session and workspace without assuming private fields. */
export function sessionIdOf(agent) {
  return typeof agent?.id === 'string' && agent.id.length > 0 ? agent.id : undefined;
}

function candidateCwd(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text.length === 0) return undefined;
  return isAbsolute(text) ? text : undefined;
}

function serviceOf(ctx, name) {
  if (!ctx) return undefined;
  if (typeof ctx.get === 'function') {
    try {
      const service = ctx.get(name);
      if (service !== undefined && service !== null) return service;
    } catch {
      // Fall through to the direct property.
    }
  }
  try {
    return ctx[name];
  } catch {
    return undefined;
  }
}

export function resolveSessionCwd(ctx, agent) {
  const direct = candidateCwd(agent?.session?.header?.cwd) ?? candidateCwd(agent?.header?.cwd);
  if (direct) return direct;
  try {
    const sessions = serviceOf(ctx, 'sessions');
    return candidateCwd(sessions?.get?.(agent?.id)?.header?.cwd);
  } catch {
    return undefined;
  }
}

export function sessionOf(ctx, agent) {
  return { sessionId: sessionIdOf(agent), cwd: resolveSessionCwd(ctx, agent) };
}
