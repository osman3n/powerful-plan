import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig } from '../lib/config.js';
import { PlannerService } from '../lib/service.js';

export function makeWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'powerful-planner-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function makeClock(start = '2026-01-01T00:00:00.000Z') {
  let tick = 0;
  return () => new Date(Date.parse(start) + tick++ * 1000).toISOString();
}

export function makeService(cwd, options = {}) {
  const { sessionId = 'session-1', config = {}, ...rest } = options;
  return new PlannerService({
    config: normalizeConfig(config),
    now: makeClock(),
    runId: () => 'run-test-1',
    ...rest,
  });
}

export const SESSION_ID = 'session-1';

export function checkResult(command, status = 'passed', extra = {}) {
  const passed = status === 'passed';
  return {
    command,
    status,
    exitCode: passed ? 0 : 1,
    signal: null,
    durationMs: 5,
    stdout: passed ? 'ok' : '',
    stderr: passed ? '' : 'failed',
    truncated: false,
    ...extra,
  };
}

export const TWO_STEP_PLAN = [
  {
    title: 'First step',
    instructions: 'Do the first thing.',
    checks: ['check one a', 'check one b'],
  },
  {
    title: 'Second step',
    instructions: 'Do the second thing.',
    checks: ['check two a'],
  },
];

export async function proposed(service, workspace, plan = TWO_STEP_PLAN) {
  await service.startRun({ sessionId: SESSION_ID, cwd: workspace, goal: 'Do the approved thing.' });
  return service.propose({ sessionId: SESSION_ID, cwd: workspace, steps: plan });
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function makeAgent(cwd, id = SESSION_ID) {
  return { id, session: { header: { cwd } } };
}
