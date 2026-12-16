import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { createCommand } from '../lib/commands.js';
import { stateFilePath } from '../lib/store.js';
import {
  SESSION_ID,
  TWO_STEP_PLAN,
  checkResult,
  makeAgent,
  makeService,
  makeWorkspace,
} from './helpers.mjs';

function wire(cwd, service) {
  const command = createCommand({
    service,
    sessionFor: (agent) => ({ sessionId: agent?.id, cwd: agent?.session?.header?.cwd }),
  });
  const run = (rawInput, agent = makeAgent(cwd)) => command.handler({ rawInput, agent });
  return { command, run };
}

test('the slash command describes itself and refuses to operate without a workspace', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const { command, run } = wire(cwd, service);
  assert.equal(command.name, 'powerful-plan');
  assert.match(command.description, /headless/i);
  assert.match(command.input.hint, /approve <revision>/);

  let result = await run('');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /armed/i);
  assert.match(result.text, /next message/i);
  const whileArmedStatus = await run('status');
  assert.equal(whileArmedStatus.kind, 'success');
  assert.match(whileArmedStatus.text, /no run recorded/);
  const whileArmedHelp = await run('help');
  assert.equal(whileArmedHelp.kind, 'success');
  assert.match(whileArmedHelp.text, /arm plan mode/i);
  result = await run('');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /already armed/i, 'status/help do not consume the arm');
  result = await run('cancel');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /disarmed/i);
  result = await run('status');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /no run recorded/);
  result = await run('help');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /approve <revision>/);
  assert.match(result.text, /armed|arm plan mode/i);

  const noWorkspaceArm = await run('', { id: 'nowhere' });
  assert.equal(noWorkspaceArm.kind, 'error');
  assert.match(noWorkspaceArm.text, /working directory/);

  const noWorkspace = await run('status', { id: 'nowhere' });
  assert.equal(noWorkspace.kind, 'error');
  assert.match(noWorkspace.text, /working directory/);
  result = await run('status');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /no run recorded/);
});

test('the full human-driven flow: goal, status, revision-bound approval, progress and cancel', async (t) => {
  const cwd = makeWorkspace(t);
  const checks = [];
  const runner = async (commands) => {
    checks.push(commands);
    if (checks.length === 1) return [checkResult(commands[0]), checkResult(commands[1], 'failed')];
    return commands.map((command) => checkResult(command));
  };
  const service = makeService(cwd, { runner });
  const { run } = wire(cwd, service);

  let result = await run('Ship a careful plan');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /planning started/);
  assert.match(result.text, /read-only until you approve/);
  assert.match(result.text, /Goal: Ship a careful plan/);
  result = await run('Another goal while active');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /already has an active run/);

  const proposed = await service.propose({ sessionId: SESSION_ID, cwd, steps: TWO_STEP_PLAN });
  const token = `r1:${proposed.planHash.slice(0, 8)}`;
  result = await run('status');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /awaiting_approval/);
  assert.match(result.text, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(result.text, /\[ \] s1 First step \(pending\)/);
  assert.match(result.text, /\[ \] s2 Second step \(pending\)/);
  assert.match(result.text, /Do the first thing\./);
  assert.match(result.text, /check: check one a/);
  assert.match(result.text, new RegExp(`/powerful-plan approve ${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  result = await run('approve');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /Usage: \/powerful-plan approve <revision>/);
  result = await run('approve r1:00000000');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /does not match the current plan revision/);
  result = await run(`approve ${token}`);
  assert.equal(result.kind, 'success');
  assert.match(result.text, new RegExp(`Approved ${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.text, /executing/);
  assert.match(result.text, /powerful_plan_start_step/);
  result = await run(`approve ${token}`);
  assert.equal(result.kind, 'error');
  assert.match(result.text, /no plan awaiting approval/i);

  await service.startStep({ sessionId: SESSION_ID, cwd });
  result = await run('status');
  assert.match(result.text, /\[>\] s1 First step \(active\)/);
  assert.match(result.text, /Active step: s1|Executing s1/i);

  const failed = await service.verifyStep({ sessionId: SESSION_ID, cwd });
  assert.equal(failed.passed, false);
  result = await run('status');
  assert.match(result.text, /\[>\] s1 First step \(active, attempts: 1\)/);
  assert.match(result.text, /failed check 2: check one b \(failed, exit 1\)/);
  assert.match(result.text, /powerful_plan_verify_step/);

  const passed = await service.verifyStep({ sessionId: SESSION_ID, cwd });
  assert.equal(passed.passed, true);
  result = await run('status');
  assert.match(result.text, /\[x\] s1 First step \(completed, attempts: 2\)/);
  assert.match(result.text, /\[ \] s2 Second step \(pending\)/);
  assert.match(result.text, /Call powerful_plan_start_step/);

  result = await run('cancel');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /cancelled/i);
  assert.match(result.text, /Work tools are unlocked/);
  result = await run('status');
  assert.match(result.text, /\[x\] s1 First step \(completed, attempts: 2\)/);
  assert.match(result.text, /Cancelled/);
  result = await run('cancel');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /already cancelled/);

  result = await run('start cancel the old workflow');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /Goal: cancel the old workflow/);
  result = await run('start');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /Usage: \/powerful-plan start <goal>/);
  result = await run('status extra');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /Usage: \/powerful-plan status/);
});

test('approval is human-only through the command and rejects a stale token after revision', async (t) => {
  const cwd = makeWorkspace(t);
  const service = makeService(cwd);
  const { run } = wire(cwd, service);
  await run('Revise before approving');
  const first = await service.propose({ sessionId: SESSION_ID, cwd, steps: TWO_STEP_PLAN });
  const firstToken = `r1:${first.planHash.slice(0, 8)}`;
  const revised = await service.propose({
    sessionId: SESSION_ID,
    cwd,
    steps: TWO_STEP_PLAN.map((step, i) => (i === 0 ? { ...step, title: 'Revised first step' } : step)),
  });
  const secondToken = `r2:${revised.planHash.slice(0, 8)}`;
  assert.notEqual(firstToken, secondToken);

  let result = await run(`approve ${firstToken}`);
  assert.equal(result.kind, 'error');
  assert.match(result.text, /does not match/);
  result = await run('status');
  assert.match(result.text, /Revised first step/);
  assert.match(result.text, new RegExp(secondToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  result = await run(`approve ${secondToken}`);
  assert.equal(result.kind, 'success');
  const state = await service.getStatus({ sessionId: SESSION_ID, cwd });
  assert.equal(state.state.state, 'executing');
  assert.equal(state.state.approvedRevision, secondToken);
});

test('the user can cancel a corrupt run and the damaged file is preserved as a backup', async (t) => {
  const cwd = makeWorkspace(t);
  const first = makeService(cwd);
  const { run: firstRun } = wire(cwd, first);
  await firstRun('Goal to corrupt');
  const file = stateFilePath(cwd, '.dsh/powerful-plan', SESSION_ID);
  const broken = 'not-json';
  writeFileSync(file, broken, 'utf8');

  const service = makeService(cwd);
  const { run } = wire(cwd, service);
  let result = await run('status');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /unreadable or corrupt/);
  result = await run('approve r1:00000000');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /unreadable or corrupt/);
  result = await run('cancel');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /recovered unreadable state/);
  assert.match(result.text, /\.bak/);
  assert.equal(existsSync(file), false);
  result = await run('status');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /no run recorded/);
});
