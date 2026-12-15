import assert from 'node:assert/strict';
import test from 'node:test';
import { TOOL_NAMES } from '../lib/constants.js';
import { createTools } from '../lib/tools.js';
import {
  SESSION_ID,
  TWO_STEP_PLAN,
  checkResult,
  deferred,
  makeAgent,
  makeService,
  makeWorkspace,
} from './helpers.mjs';

function wire(cwd, service, sessionAgent) {
  const defs = createTools({
    service,
    sessionFor: (agent) => ({ sessionId: agent?.id, cwd: agent?.session?.header?.cwd }),
  });
  const byName = new Map(defs.map((def) => [def.name, def]));
  const call = (name, args = {}, agent = sessionAgent, signal = undefined) =>
    byName.get(name).execute(args, { agent, signal });
  return { defs, byName, call };
}

test('the four plan tools are headless definitions with strict input schemas and text output', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const agent = makeAgent(cwd);
  const { defs, byName } = wire(cwd, service, agent);
  assert.deepEqual(defs.map((def) => def.name), [
    TOOL_NAMES.status,
    TOOL_NAMES.propose,
    TOOL_NAMES.startStep,
    TOOL_NAMES.verifyStep,
  ]);
  assert.equal(defs.length, 4);
  for (const def of defs) {
    assert.equal(def.parameters.type, 'object');
    assert.equal(def.parameters.additionalProperties, false);
    assert.equal(typeof def.output.render, 'function');
    const rendered = def.output.render({}, { ok: true, note: 'hello' });
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0].type, 'text');
    assert.deepEqual(JSON.parse(rendered[0].text), { ok: true, note: 'hello' });
  }
  const propose = byName.get(TOOL_NAMES.propose).parameters;
  assert.deepEqual(propose.required, ['steps']);
  assert.deepEqual(propose.properties.steps.items.required, ['title', 'instructions', 'checks']);
  assert.equal(propose.properties.steps.items.properties.checks.minItems, 1);

  const noWorkspace = await byName.get(TOOL_NAMES.status).execute({}, { agent: { id: 'nowhere' } });
  assert.equal(noWorkspace.ok, false);
  assert.equal(noWorkspace.code, 'NO_WORKSPACE');
});

test('tool responses walk through proposal, approval, failed checks, passing checks and completion', async (t) => {
  const cwd = makeWorkspace(t);
  const checks = [];
  const runner = async (commands) => {
    checks.push(commands);
    const attempt = checks.length;
    if (attempt === 1) return [checkResult(commands[0]), checkResult(commands[1], 'failed')];
    return commands.map((command) => checkResult(command));
  };
  const service = makeService(cwd, { runner });
  const agent = makeAgent(cwd);
  const { call } = wire(cwd, service, agent);

  let result = await call(TOOL_NAMES.status);
  assert.equal(result.ok, true);
  assert.equal(result.run, null);
  result = await call(TOOL_NAMES.propose, { steps: TWO_STEP_PLAN });
  assert.equal(result.code, 'NO_ACTIVE_RUN');
  result = await call(TOOL_NAMES.startStep);
  assert.equal(result.code, 'NO_ACTIVE_RUN');
  await service.startRun({ sessionId: SESSION_ID, cwd, goal: 'Tool lifecycle.' });

  result = await call(TOOL_NAMES.status);
  assert.equal(result.ok, true);
  assert.equal(result.run.state.state, 'planning');
  assert.match(result.message, /read-only/);
  result = await call(TOOL_NAMES.propose, { steps: [] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'INVALID_PLAN');
  result = await call(TOOL_NAMES.status);
  assert.equal(result.run.state.state, 'planning');
  assert.equal(result.run.state.attemptCount, undefined);

  result = await call(TOOL_NAMES.propose, { steps: TWO_STEP_PLAN });
  assert.equal(result.ok, true);
  assert.equal(result.state, 'awaiting_approval');
  assert.equal(result.stepCount, 2);
  assert.match(result.revision, /^r1:[0-9a-f]{8}$/);
  assert.match(result.message, /No work is approved yet/);
  const token = result.revision;

  result = await call(TOOL_NAMES.startStep);
  assert.equal(result.code, 'NOT_EXECUTING');
  result = await call(TOOL_NAMES.verifyStep);
  assert.equal(result.code, 'NOT_EXECUTING');
  result = await call(TOOL_NAMES.status);
  assert.equal(result.run.state.state, 'awaiting_approval');
  assert.match(result.message, /Awaiting human approval/);

  await service.approve({ sessionId: SESSION_ID, cwd, token });
  result = await call(TOOL_NAMES.status);
  assert.equal(result.run.state.state, 'executing');
  assert.match(result.message, /powerful_planner_start_step/);
  result = await call(TOOL_NAMES.propose, { steps: TWO_STEP_PLAN });
  assert.equal(result.code, 'FLOW_NOT_PLANNING');
  result = await call(TOOL_NAMES.startStep);
  assert.equal(result.ok, true);
  assert.equal(result.step.id, 's1');
  assert.deepEqual(result.step.checks, ['check one a', 'check one b']);
  assert.match(result.message, /every check passes/);
  result = await call(TOOL_NAMES.startStep);
  assert.equal(result.code, 'STEP_ALREADY_ACTIVE');

  result = await call(TOOL_NAMES.verifyStep);
  assert.equal(result.ok, true);
  assert.equal(result.passed, false);
  assert.equal(result.verificationPassed, false);
  assert.equal(result.completed, false);
  assert.equal(result.state, 'executing');
  assert.equal(result.step.id, 's1');
  assert.equal(result.attempt, 1);
  assert.equal(result.nextStep, null);
  assert.match(result.message, /HOST CHECKS FAILED/);
  assert.equal(result.results[1].status, 'failed');

  result = await call(TOOL_NAMES.status);
  assert.equal(result.run.state.state, 'executing');
  assert.equal(result.run.state.activeStepId, 's1');
  assert.match(result.message, /powerful_planner_verify_step/);

  result = await call(TOOL_NAMES.verifyStep);
  assert.equal(result.ok, true);
  assert.equal(result.passed, true);
  assert.equal(result.completed, false);
  assert.equal(result.attempt, 2);
  assert.deepEqual(result.nextStep, { id: 's2', title: 'Second step' });
  assert.match(result.message, /powerful_planner_start_step/);

  result = await call(TOOL_NAMES.startStep);
  assert.equal(result.step.id, 's2');
  result = await call(TOOL_NAMES.verifyStep);
  assert.equal(result.passed, true);
  assert.equal(result.completed, true);
  assert.equal(result.state, 'completed');
  assert.equal(result.nextStep, null);
  assert.match(result.message, /completed/);
  result = await call(TOOL_NAMES.status);
  assert.equal(result.run.state.state, 'completed');
  assert.match(result.message, /completed/);
  result = await call(TOOL_NAMES.verifyStep);
  assert.equal(result.code, 'NOT_EXECUTING');
});

test('a cancelled in-flight verification is reported as discarded, never as passed', async (t) => {
  const cwd = makeWorkspace(t);
  const started = deferred();
  const gate = deferred();
  let seenSignal;
  const runner = async (commands, options) => {
    seenSignal = options.signal;
    started.resolve();
    return gate.promise;
  };
  const service = makeService(cwd, { runner });
  const agent = makeAgent(cwd);
  const { call } = wire(cwd, service, agent);
  await service.startRun({ sessionId: SESSION_ID, cwd, goal: 'Cancel in flight.' });
  const proposed = await call(TOOL_NAMES.propose, { steps: TWO_STEP_PLAN });
  await service.approve({ sessionId: SESSION_ID, cwd, token: proposed.revision });
  await call(TOOL_NAMES.startStep);

  const pending = call(TOOL_NAMES.verifyStep);
  await started.promise;
  const during = await call(TOOL_NAMES.status);
  assert.deepEqual(during.run.verifying, { stepId: 's1' });
  assert.match(during.message, /Host checks are running/);
  const userCancel = await service.cancel({ sessionId: SESSION_ID, cwd });
  assert.equal(userCancel.abortedChecks, true);
  assert.equal(seenSignal.aborted, true);

  gate.resolve([checkResult('check one a'), checkResult('check one b')]);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'VERIFY_DISCARDED');
  assert.equal(result.state, 'cancelled');
  assert.match(result.message, /discarded/);
  const after = await call(TOOL_NAMES.status);
  assert.equal(after.run.state.state, 'cancelled');
  assert.equal(after.run.verifying, null);
  assert.equal(after.run.state.progress[0].status, 'pending');
  assert.equal(after.run.state.progress[0].attemptCount, 0);
});
