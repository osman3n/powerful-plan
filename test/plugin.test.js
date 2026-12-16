import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { apply, Config, inject, name as pluginName } from '../index.js';
import {
  COMMAND_NAME,
  POLICY_ORDER,
  POLICY_SECTION_NAME,
  TOOL_NAMES,
} from '../lib/constants.js';
import { makeAgent, makeWorkspace } from './helpers.mjs';

const nodeBin = process.execPath.includes(' ') ? `"${process.execPath}"` : process.execPath;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const userMessage = (text) => ({
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
});

/**
 * A small in-process stand-in for the DSH host. It applies the registered guard
 * before every tool, just as the real host does, and calls the plugin only
 * through the four registration surfaces the plugin is allowed to use.
 */
function createHost(cwd, config) {
  const tools = new Map();
  const sections = [];
  const cleanups = [];
  const disposed = [];
  const logs = [];
  const workspaceAgent = makeAgent(cwd);
  const sessions = new Map([[workspaceAgent.id, { header: { cwd } }]]);
  const preSteps = [];
  let command;
  let guard;
  const ctx = {
    get(serviceName) {
      if (serviceName === 'sessions') return { get: (id) => sessions.get(id) };
      return undefined;
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => {
          tools.delete(definition.name);
          disposed.push(`tool:${definition.name}`);
        };
      },
      guard(fn) {
        guard = fn;
        return () => {
          guard = undefined;
          disposed.push('guard');
        };
      },
    },
    systemPrompt: {
      section(section) {
        sections.push(section);
        return () => {
          const index = sections.indexOf(section);
          if (index >= 0) sections.splice(index, 1);
          disposed.push(`section:${section.name}`);
        };
      },
    },
    commands: {
      register(definition) {
        command = definition;
        return () => {
          command = undefined;
          disposed.push(`command:${definition.name}`);
        };
      },
    },
    on(event, handler) {
      if (event !== 'agent/pre-step') throw new Error(`unexpected event: ${event}`);
      preSteps.push(handler);
      return () => {
        const index = preSteps.indexOf(handler);
        if (index >= 0) preSteps.splice(index, 1);
        disposed.push(`event:${event}`);
      };
    },
    logger: { info: (text) => logs.push(text) },
    effect(fn) {
      cleanups.push(fn());
    },
  };
  apply(ctx, config ?? { checkTimeoutMs: 5000 });
  // The published DSH Agent type carries only its id; the workspace is resolved
  // through the host's sessions service, exactly as in the real plugin.
  const agent = { id: workspaceAgent.id };
  return {
    agent,
    tools,
    sections,
    cleanups,
    disposed,
    logs,
    get command() {
      return command;
    },
    guardFor(toolName, who = agent) {
      return guard?.({ name: toolName, agent: who, args: {} });
    },
    policy(who = agent) {
      return sections[0]?.text({ agent: who }) ?? '';
    },
    async run(rawInput, who = agent) {
      return command.handler({ agent: who, rawInput });
    },
    async preStep(messages, who = agent) {
      const handler = preSteps[0];
      if (!handler) throw new Error('no agent/pre-step listener registered');
      return handler(
        { agent: who, messages },
        async () => ({ kind: 'enter', messages }),
      );
    },
    async callTool(toolName, args = {}, who = agent) {
      const reason = guard?.({ name: toolName, agent: who, args });
      if (reason) return { blocked: true, reason };
      const definition = tools.get(toolName);
      if (!definition) return { blocked: true, reason: `no such tool: ${toolName}` };
      const raw = await definition.execute(args, { agent: who });
      return JSON.parse(definition.output.render(args, raw)[0].text);
    },
    cleanup() {
      for (const fn of cleanups.splice(0)) fn();
    },
  };
}

test('apply registers only headless parts, in dependency order, and disposes them cleanly', (t) => {
  const cwd = makeWorkspace(t);
  const host = createHost(cwd);
  assert.equal(pluginName, 'powerful-plan');
  assert.deepEqual(inject, ['tools', 'systemPrompt', 'commands']);
  assert.equal(typeof Config['~standard'].validate, 'function');
  assert.deepEqual([...host.tools.keys()].sort(), Object.values(TOOL_NAMES).sort());
  assert.equal(host.sections.length, 1);
  assert.equal(host.sections[0].name, POLICY_SECTION_NAME);
  assert.equal(host.sections[0].order, POLICY_ORDER);
  assert.equal(host.command.name, COMMAND_NAME);
  assert.equal(typeof host.guardFor, 'function');
  assert.equal(host.guardFor('write'), undefined);
  assert.equal(host.policy(), '');
  assert.equal(host.cleanups.length, 1);
  assert.ok(host.logs.some((line) => /loaded/.test(line)));

  host.cleanup();
  assert.equal(host.tools.size, 0);
  assert.equal(host.sections.length, 0);
  assert.equal(host.command, undefined);
  assert.equal(host.guardFor('write'), undefined);
  assert.equal(host.disposed.length, 8);
  assert.equal(new Set(host.disposed).size, 8);
});

test('bare /powerful-plan arms one-shot goal capture, and pre-step starts planning before the model turn', async (t) => {
  const cwd = makeWorkspace(t);
  const host = createHost(cwd);

  let result = await host.run('');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /armed/i);
  assert.match(result.text, /next message/i);
  result = await host.run('');
  assert.match(result.text, /already armed/i);
  assert.equal(host.policy(), '');
  assert.equal(host.guardFor('write'), undefined, 'arming alone must not start or restrict a run');

  result = await host.run('cancel');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /disarmed/i);
  assert.match(result.text, /work tools are unchanged/i);
  let decision = await host.preStep([userMessage('Ordinary turn after disarm')]);
  assert.equal(decision.kind, 'enter');
  assert.equal(host.guardFor('write'), undefined);
  assert.match((await host.run('status')).text, /no run recorded/);

  result = await host.run('');
  assert.equal(result.kind, 'success');
  decision = await host.preStep([
    {
      role: 'user',
      source: { kind: 'plugin', name: 'reminder' },
      content: [{ type: 'text', text: 'Injected context, not the user goal' }],
    },
  ]);
  assert.equal(decision.kind, 'enter');
  assert.equal(host.policy(), '');
  assert.equal(host.guardFor('write'), undefined, 'injected context must not consume the armed marker');

  decision = await host.preStep([userMessage('Only change the parser')]);
  assert.equal(decision.kind, 'enter');
  assert.match(host.policy(), /Only change the parser/);
  assert.match(host.policy(), /read-only/i);
  assert.match(host.guardFor('write'), /read-only planning/, 'the host guard is active before the model responds');
  assert.equal(host.guardFor('read'), undefined);
  result = await host.run('status');
  assert.match(result.text, /planning/);
  assert.match(result.text, /Only change the parser/);
  result = await host.run('');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /already has an active run/);

  // The arm is one-shot and the first goal is fixed until the user cancels or
  // finishes the run. Later user messages cannot silently replace it.
  decision = await host.preStep([userMessage('Do something else instead')]);
  assert.equal(decision.kind, 'enter');
  assert.match(host.policy(), /Only change the parser/);
  assert.doesNotMatch(host.policy(), /Do something else instead/);
  const status = await host.callTool(TOOL_NAMES.status);
  assert.equal(status.run.state.goal, 'Only change the parser');
  host.cleanup();
  assert.equal(host.disposed.length, 8);
});

test('through the real registered plugin, the host refuses work before approval and only host checks complete steps', async (t) => {
  const cwd = makeWorkspace(t);
  const host = createHost(cwd);

  let result = await host.run('Create the approved file');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /planning started/);
  assert.equal(host.guardFor('read'), undefined);
  assert.match(host.guardFor('write'), /read-only planning/);
  assert.match(host.guardFor('pwsh'), /read-only planning/);
  assert.match(host.guardFor('mcp__unknown__dangerous'), /read-only planning/);
  assert.match(host.guardFor('subagent'), /delegation/);
  assert.match(host.guardFor('schedule_create'), /delegation/);
  assert.match(host.guardFor('powerful_plan_start_step'), /read-only planning/);
  assert.match(host.policy(), /read-only/i);
  assert.match(host.policy(), /Create the approved file/);
  const blockedWrite = await host.callTool('write', { path: 'ready.txt' });
  assert.equal(blockedWrite.blocked, true);
  assert.match(blockedWrite.reason, /read-only planning/);

  const check = `${nodeBin} -e "const fs=require('fs'); process.exit(fs.existsSync('ready.txt') ? 0 : 1)"`;
  const proposal = await host.callTool(TOOL_NAMES.propose, {
    steps: [
      {
        title: 'Create the ready file',
        instructions: 'Create ready.txt in the workspace, then verify the step.',
        checks: [check],
      },
    ],
  });
  assert.equal(proposal.ok, true);
  assert.equal(proposal.state, 'awaiting_approval');
  const token = proposal.revision;
  assert.match(token, /^r1:[0-9a-f]{8}$/);
  assert.match(host.policy(), /awaiting human approval/);
  assert.match(host.guardFor('write'), /awaiting human approval/);
  assert.equal(host.guardFor('read'), undefined);
  const earlyStart = await host.callTool(TOOL_NAMES.startStep);
  assert.equal(earlyStart.blocked, true);
  assert.match(earlyStart.reason, /awaiting human approval/);
  result = await host.run('approve r1:00000000');
  assert.equal(result.kind, 'error');
  assert.match(result.text, /does not match the current plan revision/);

  result = await host.run(`approve ${token}`);
  assert.equal(result.kind, 'success');
  assert.match(result.text, /Approved/);
  assert.match(host.guardFor('write'), /No plan step is active/);
  assert.equal(host.guardFor(TOOL_NAMES.startStep), undefined);
  assert.match(host.policy(), /approved/i);
  assert.match(host.policy(), /powerful_plan_start_step/);
  assert.match(host.guardFor('subagent'), /delegation/);

  const started = await host.callTool(TOOL_NAMES.startStep);
  assert.equal(started.ok, true);
  assert.equal(started.step.id, 's1');
  assert.equal(started.state, 'executing');
  assert.equal(host.guardFor('write'), undefined);
  assert.equal(host.guardFor('pwsh'), undefined);
  assert.equal(host.guardFor('read'), undefined);
  assert.match(host.guardFor('subagent'), /delegation/);
  assert.match(host.guardFor('powerful_plan_propose'), /immutable/);
  assert.match(host.policy(), /Active step s1: Create the ready file/);
  assert.match(host.policy(), /Create ready\.txt in the workspace/);

  const failed = await host.callTool(TOOL_NAMES.verifyStep);
  assert.equal(failed.ok, true);
  assert.equal(failed.passed, false);
  assert.equal(failed.verificationPassed, false);
  assert.equal(failed.completed, false);
  assert.equal(failed.state, 'executing');
  assert.match(failed.message, /HOST CHECKS FAILED/);
  assert.equal(failed.results[0].status, 'failed');
  assert.equal(failed.results[0].exitCode, 1);
  assert.equal(host.guardFor('write'), undefined, 'the agent may repair a failed step');
  assert.match(host.policy(), /Active step s1/);

  // Simulate the agent performing the approved work with its own file tool.
  writeFileSync(join(cwd, 'ready.txt'), 'ready', 'utf8');
  const passed = await host.callTool(TOOL_NAMES.verifyStep);
  assert.equal(passed.ok, true);
  assert.equal(passed.passed, true);
  assert.equal(passed.verificationPassed, true);
  assert.equal(passed.completed, true);
  assert.equal(passed.state, 'completed');
  assert.equal(passed.results[0].status, 'passed');
  assert.equal(passed.results[0].exitCode, 0);
  assert.equal(host.guardFor('write'), undefined);
  assert.equal(host.guardFor('start_step'), undefined);
  assert.equal(host.policy(), '');
  const after = await host.callTool(TOOL_NAMES.status);
  assert.equal(after.run.state.state, 'completed');
  assert.equal(after.run.state.activeStepId, null);

  result = await host.run('Second goal after completion');
  assert.equal(result.kind, 'success');
  assert.match(host.guardFor('write'), /read-only planning/);
  assert.equal(host.guardFor('read'), undefined);
});

test('a fresh plugin instance resumes a run from disk and still blocks work before approval', async (t) => {
  const cwd = makeWorkspace(t);
  const first = createHost(cwd);
  let result = await first.run('Resume me safely');
  assert.equal(result.kind, 'success');
  first.cleanup();

  const resumed = createHost(cwd);
  assert.match(resumed.guardFor('write'), /read-only planning/);
  assert.equal(resumed.guardFor('read'), undefined);
  assert.match(resumed.policy(), /Resume me safely/);
  result = await resumed.run('status');
  assert.match(result.text, /planning/);
  result = await resumed.run('cancel');
  assert.equal(result.kind, 'success');
  assert.equal(resumed.guardFor('write'), undefined);
  resumed.cleanup();
});

test('while a registered verify tool runs host checks, the guard closes every work tool and user cancel discards the result', async (t) => {
  const cwd = makeWorkspace(t);
  const host = createHost(cwd, { checkTimeoutMs: 10000 });
  let result = await host.run('Prove the in-flight guard');
  assert.equal(result.kind, 'success');
  const proposal = await host.callTool(TOOL_NAMES.propose, {
    steps: [
      {
        title: 'Slow check',
        instructions: 'Wait for the host check to finish.',
        checks: [`${nodeBin} -e "setTimeout(() => {}, 10000)"`],
      },
    ],
  });
  result = await host.run(`approve ${proposal.revision}`);
  assert.equal(result.kind, 'success');
  result = await host.callTool(TOOL_NAMES.startStep);
  assert.equal(result.ok, true);

  const pending = host.callTool(TOOL_NAMES.verifyStep);
  let during;
  for (let i = 0; i < 200; i++) {
    during = await host.callTool(TOOL_NAMES.status);
    if (during.run?.verifying) break;
    await delay(25);
  }
  assert.deepEqual(during.run.verifying, { stepId: 's1' });
  assert.match(during.message, /Host checks are running/);
  assert.equal(host.guardFor(TOOL_NAMES.status), undefined);
  for (const tool of ['read', 'write', 'pwsh', 'ask_user_question', TOOL_NAMES.propose, TOOL_NAMES.startStep, TOOL_NAMES.verifyStep]) {
    assert.match(host.guardFor(tool), /host checks are running/, `${tool} must be closed while checks run`);
  }
  const blockedRead = await host.callTool('read', {});
  assert.equal(blockedRead.blocked, true);
  assert.match(blockedRead.reason, /host checks are running/);
  const blockedVerify = await host.callTool(TOOL_NAMES.verifyStep);
  assert.equal(blockedVerify.blocked, true);
  assert.match(blockedVerify.reason, /host checks are running/);

  result = await host.run('cancel');
  assert.equal(result.kind, 'success');
  assert.match(result.text, /cancelled/i);
  assert.match(result.text, /aborted and its result will be discarded/);
  const discarded = await pending;
  assert.equal(discarded.ok, false);
  assert.equal(discarded.code, 'VERIFY_DISCARDED');
  assert.equal(discarded.state, 'cancelled');
  assert.match(discarded.message, /discarded/);
  assert.equal(host.guardFor('write'), undefined);
  const after = await host.callTool(TOOL_NAMES.status);
  assert.equal(after.run.state.state, 'cancelled');
  assert.equal(after.run.verifying, null);
  assert.equal(after.run.state.progress[0].status, 'pending');
  assert.equal(after.run.state.progress[0].attemptCount, 0);
  host.cleanup();
});
