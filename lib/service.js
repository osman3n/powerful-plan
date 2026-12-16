import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ACTIVE_STATES, LIMITS, TOOL_NAMES } from './constants.js';
import { runChecks } from './checks.js';
import { PlannerError } from './errors.js';
import {
  corruptGuardMessage,
  guardDecision,
  revisionLabel,
} from './guard.js';
import { goalFromPreStepMessages } from './inbound.js';
import { corruptPolicyText, policyText } from './prompt.js';
import {
  approvePlan,
  cancelRun,
  createPlanningState,
  proposePlan,
  recordStepAttempt,
  startNextStep,
} from './state.js';
import {
  loadStateFile,
  loadStateFileSync,
  quarantineStateFile,
  stateFilePath,
  writeStateFile,
} from './store.js';

/**
 * Host-side owner of Powerful Plan state. All mutations are serialised per
 * session. Checks run outside the lock (so a human can cancel), but the guard
 * blocks work while a ticket is in flight and a cancelled ticket is discarded.
 */
export class PlannerService {
  /**
   * @param {{
   *   config: { storageDir: string, checkTimeoutMs: number, extraReadOnlyTools: string[] },
   *   now?: () => string,
   *   runId?: () => string,
   *   runner?: typeof runChecks,
   *   log?: (message: string) => void,
   * }} options
   */
  constructor(options) {
    this.config = options.config;
    this.now = options.now ?? (() => new Date().toISOString());
    this.newRunId = options.runId ?? (() => randomUUID());
    this.runner = options.runner ?? runChecks;
    this.log = options.log ?? (() => {});
    this.entries = new Map();
    // Sessions where bare `/powerful-plan` armed one-shot goal capture in this
    // host process. The next genuine user message starts the run via the
    // plugin's `agent/pre-step` hook.
    this.armed = new Set();
    this.locks = new Map();
    this.extraReadOnlyTools = new Set(this.config.extraReadOnlyTools ?? []);
  }

  /**
   * @template T
   * @param {string} sessionId
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async _withLock(sessionId, fn) {
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    /** @type {(value: unknown) => void} */
    let release = () => {};
    const gate = new Promise((resolveGate) => {
      release = resolveGate;
    });
    this.locks.set(sessionId, gate);
    await previous.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(sessionId) === gate) this.locks.delete(sessionId);
    }
  }

  /**
   * Load once per process/session. After that the in-memory entry is the
   * authority for guarding; deleting the JSON file must not unlock work.
   *
   * @param {string} sessionId
   * @param {string} cwd
   */
  _loadSync(sessionId, cwd) {
    const resolvedCwd = resolve(cwd);
    const file = stateFilePath(resolvedCwd, this.config.storageDir, sessionId);
    const loaded = loadStateFileSync(file, sessionId);
    if (loaded.kind === 'active') {
      return { kind: 'active', state: loaded.state, cwd: resolvedCwd, file, verifying: null };
    }
    if (loaded.kind === 'corrupt') {
      return { kind: 'corrupt', message: loaded.error, cwd: resolvedCwd, file };
    }
    return { kind: 'none', cwd: resolvedCwd, file };
  }

  /** @param {string} sessionId @param {string} cwd */
  async _loadAsync(sessionId, cwd) {
    const resolvedCwd = resolve(cwd);
    const file = stateFilePath(resolvedCwd, this.config.storageDir, sessionId);
    const loaded = await loadStateFile(file, sessionId);
    if (loaded.kind === 'active') {
      return { kind: 'active', state: loaded.state, cwd: resolvedCwd, file, verifying: null };
    }
    if (loaded.kind === 'corrupt') {
      return { kind: 'corrupt', message: loaded.error, cwd: resolvedCwd, file };
    }
    return { kind: 'none', cwd: resolvedCwd, file };
  }

  /** @param {string} sessionId @param {string | undefined} cwd */
  _ensureSync(sessionId, cwd) {
    let entry = this.entries.get(sessionId);
    if (entry) return entry;
    if (!cwd) return undefined;
    entry = this._loadSync(sessionId, cwd);
    this.entries.set(sessionId, entry);
    return entry;
  }

  /** @param {string} sessionId @param {string | undefined} cwd */
  async _ensureAsync(sessionId, cwd) {
    let entry = this.entries.get(sessionId);
    if (entry) return entry;
    if (!cwd) throw new PlannerError('NO_WORKSPACE', 'Powerful Plan needs a workspace session.');
    entry = await this._loadAsync(sessionId, cwd);
    this.entries.set(sessionId, entry);
    return entry;
  }

  /** @param {string} sessionId */
  _requireSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new PlannerError('NO_WORKSPACE', 'Powerful Plan needs a session id.');
    }
  }

  /** @param {any} entry */
  _corruptError(entry) {
    return new PlannerError(
      'STATE_CORRUPT',
      `Powerful Plan state is unreadable or corrupt, so work tools are locked. Ask the user to run /powerful-plan cancel to recover; the unreadable state file is preserved. (${entry.file}: ${entry.message})`,
      { stateFile: entry.file },
    );
  }

  /** @param {any} entry */
  _activeOrThrow(entry) {
    if (entry.kind === 'corrupt') throw this._corruptError(entry);
    if (entry.kind === 'none') {
      throw new PlannerError(
        'NO_ACTIVE_RUN',
        'There is no active Powerful Plan run. The user starts one with /powerful-plan <goal>.',
      );
    }
    if (entry.verifying) {
      throw new PlannerError(
        'BUSY',
        'Powerful Plan host checks are running for the active step. Wait for powerful_plan_verify_step to return.',
      );
    }
    return entry.state;
  }

  /**
   * @param {any} entry
   * @param {any} nextState
   */
  async _commit(entry, nextState) {
    await writeStateFile(entry.file, nextState);
    entry.state = nextState;
  }

  /** @param {any} entry */
  _activeRunError(entry) {
    return new PlannerError(
      'ACTIVE_RUN',
      `Powerful Plan already has an active run (${entry.state.state}${entry.state.plan ? `, ${revisionLabel(entry.state)}` : ''}). Use /powerful-plan status, or cancel it before starting another.`,
    );
  }

  /**
   * Start a new planning run after the caller has validated the loaded entry.
   * The session lock must be held by the caller.
   *
   * @param {any} entry
   * @param {string} sessionId
   * @param {string} goal
   */
  async _startLocked(entry, sessionId, goal) {
    if (entry.kind === 'corrupt') throw this._corruptError(entry);
    if (entry.kind === 'active' && ACTIVE_STATES.has(entry.state.state)) {
      throw this._activeRunError(entry);
    }
    if (entry.verifying) throw new PlannerError('BUSY', 'Powerful Plan host checks are still running.');
    const previousState = entry.kind === 'active' ? entry.state.state : null;
    const state = createPlanningState({
      sessionId,
      runId: this.newRunId(),
      goal,
      now: this.now(),
    });
    await this._commit(entry, state);
    entry.kind = 'active';
    entry.verifying = null;
    this.armed.delete(sessionId);
    return { state, replaced: previousState };
  }

  /**
   * Synchronous host guard consulted by DSH before every tool call.
   * @param {string} name
   * @param {{ sessionId?: string, cwd?: string }} session
   * @returns {string | undefined}
   */
  guard(name, session) {
    if (!session?.sessionId) return undefined;
    const entry = this._ensureSync(session.sessionId, session.cwd);
    if (!entry) return undefined;
    if (entry.kind === 'corrupt') {
      return name === TOOL_NAMES.status ? undefined : corruptGuardMessage();
    }
    if (entry.kind === 'none') return undefined;
    return guardDecision(name, entry.state, {
      verifying: Boolean(entry.verifying),
      extraReadOnlyTools: this.extraReadOnlyTools,
    });
  }

  /**
   * Prompt section text. Loading synchronously here means a resumed session
   * gets the policy before its first tool call.
   * @param {{ sessionId?: string, cwd?: string }} session
   */
  policyTextFor(session) {
    if (!session?.sessionId) return '';
    const entry = this._ensureSync(session.sessionId, session.cwd);
    if (!entry) return '';
    if (entry.kind === 'corrupt') return corruptPolicyText();
    if (entry.kind === 'none') return '';
    return policyText(entry.state);
  }

  /**
   * Authentic status snapshot. A corrupt state is an error, not an empty run.
   * @param {{ sessionId: string, cwd?: string }} input
   */
  async getStatus({ sessionId, cwd }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      if (entry.kind === 'corrupt') throw this._corruptError(entry);
      if (entry.kind === 'none') return null;
      return {
        state: entry.state,
        verifying: entry.verifying ? { stepId: entry.verifying.stepId } : null,
      };
    });
  }

  /**
   * User starts a new run. Rejects only while a run is live or state is corrupt.
   * @param {{ sessionId: string, cwd?: string, goal: string }} input
   */
  async startRun({ sessionId, cwd, goal }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      return this._startLocked(entry, sessionId, goal);
    });
  }

  /**
   * Arm goal capture for the next genuine user message in this session.
   * Accepts no goal on purpose: the run is not created until the message
   * arrives in `agent/pre-step`, so that message's text becomes the goal and
   * the agent never receives an unplanned turn on the way in.
   * @param {{ sessionId: string, cwd?: string }} input
   */
  async arm({ sessionId, cwd }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      if (entry.kind === 'corrupt') throw this._corruptError(entry);
      if (entry.kind === 'active' && ACTIVE_STATES.has(entry.state.state)) {
        throw this._activeRunError(entry);
      }
      if (entry.verifying) throw new PlannerError('BUSY', 'Powerful Plan host checks are still running.');
      const already = this.armed.has(sessionId);
      this.armed.add(sessionId);
      return { armed: true, already };
    });
  }

  /**
   * Consume the armed marker from a DSH `agent/pre-step` message list. Returns
   * null when this session is not armed or no genuine user message is present,
   * leaving the marker in place for the request that actually carries the goal.
   * The marker is consumed even if starting fails, so a later message can never
   * silently launch planning with an older armed intent.
   * @param {{ sessionId: string, cwd?: string, messages?: readonly any[] }} input
   */
  async consumeArmed({ sessionId, cwd, messages }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      if (!this.armed.has(sessionId)) return null;
      const goal = goalFromPreStepMessages(messages);
      if (goal === null) return null;
      this.armed.delete(sessionId);
      const entry = await this._ensureAsync(sessionId, cwd);
      return this._startLocked(entry, sessionId, goal);
    });
  }

  /** @param {{ sessionId: string, cwd?: string, steps: unknown }} input */
  async propose({ sessionId, cwd, steps }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      const state = this._activeOrThrow(entry);
      const next = proposePlan(state, { steps }, this.now());
      await this._commit(entry, next);
      return next;
    });
  }

  /** @param {{ sessionId: string, cwd?: string, token: string }} input */
  async approve({ sessionId, cwd, token }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      if (entry.kind === 'corrupt') throw this._corruptError(entry);
      if (entry.kind === 'none') throw new PlannerError('NO_ACTIVE_RUN', 'There is no Powerful Plan plan awaiting approval.');
      if (entry.verifying) throw new PlannerError('BUSY', 'Powerful Plan host checks are running.');
      const next = approvePlan(entry.state, token, this.now());
      await this._commit(entry, next);
      return next;
    });
  }

  /** @param {{ sessionId: string, cwd?: string }} input */
  async startStep({ sessionId, cwd }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      const state = this._activeOrThrow(entry);
      const next = startNextStep(state, this.now());
      await this._commit(entry, next.state);
      return { state: next.state, step: next.step };
    });
  }

  /**
   * Host-executes the active step's approved checks and records the result.
   * @param {{ sessionId: string, cwd?: string, signal?: AbortSignal }} input
   */
  async verifyStep({ sessionId, cwd, signal }) {
    this._requireSession(sessionId);
    const ticketInfo = await this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      if (entry.verifying) throw new PlannerError('BUSY', 'Powerful Plan host checks are already running.');
      if (entry.kind === 'corrupt') throw this._corruptError(entry);
      if (entry.kind === 'none') throw new PlannerError('NO_ACTIVE_RUN', 'There is no active Powerful Plan run.');
      if (entry.state.state !== 'executing') {
        throw new PlannerError('NOT_EXECUTING', 'No approved plan is executing.');
      }
      if (!entry.state.activeStepId) {
        throw new PlannerError('NO_ACTIVE_STEP', `No step is active. Call ${TOOL_NAMES.startStep} first.`);
      }
      const step = entry.state.plan.steps.find((item) => item.id === entry.state.activeStepId);
      const controller = new AbortController();
      const ticket = { stepId: step.id, controller, cleanup: () => {} };
      entry.verifying = ticket;
      const onAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) controller.abort(signal.reason);
      else signal?.addEventListener('abort', onAbort, { once: true });
      ticket.cleanup = () => signal?.removeEventListener('abort', onAbort);
      return { entry, ticket, step };
    });

    const { entry, ticket, step } = ticketInfo;
    let results;
    try {
      try {
        results = await this.runner(step.checks, {
          cwd: entry.cwd,
          timeoutMs: this.config.checkTimeoutMs,
          signal: ticket.controller.signal,
        });
        if (!Array.isArray(results)) throw new Error('check runner returned a non-array');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results = step.checks.map((command) => ({
          command,
          status: 'spawn_error',
          exitCode: null,
          signal: null,
          durationMs: 0,
          stdout: '',
          stderr: '',
          truncated: false,
          error: `Host check runner failed: ${message}`,
        }));
      }
    } finally {
      ticket.cleanup();
    }

    return this._withLock(sessionId, async () => {
      if (entry.verifying !== ticket) {
        return { discarded: true, reason: 'cancelled', state: entry.state };
      }
      if (entry.state.state !== 'executing' || entry.state.activeStepId !== ticket.stepId) {
        entry.verifying = null;
        return { discarded: true, reason: 'state_changed', state: entry.state };
      }
      try {
        const recorded = recordStepAttempt(entry.state, results, this.now());
        await this._commit(entry, recorded.state);
        entry.verifying = null;
        const index = recorded.state.plan.steps.findIndex((item) => item.id === ticket.stepId);
        return {
          discarded: false,
          state: recorded.state,
          step: recorded.step,
          passed: recorded.passed,
          completed: recorded.completed,
          results: recorded.state.progress[index].lastAttempt.results,
        };
      } catch (error) {
        if (entry.verifying === ticket) entry.verifying = null;
        throw error;
      }
    });
  }

  /**
   * Human-only cancellation. Also recovers a corrupt state by moving the file
   * aside. An in-flight verification is aborted and can no longer commit.
   * @param {{ sessionId: string, cwd?: string }} input
   */
  async cancel({ sessionId, cwd }) {
    this._requireSession(sessionId);
    return this._withLock(sessionId, async () => {
      const entry = await this._ensureAsync(sessionId, cwd);
      if (entry.kind === 'corrupt') {
        this.armed.delete(sessionId);
        const backup = await quarantineStateFile(entry.file);
        this.entries.delete(sessionId);
        return { recovered: true, backup };
      }
      const wasArmed = this.armed.delete(sessionId);
      if (entry.kind === 'none') {
        if (wasArmed) {
          return { recovered: false, state: null, abortedChecks: false, disarmed: true };
        }
        throw new PlannerError('NO_ACTIVE_RUN', 'There is no Powerful Plan run to cancel.');
      }
      if (wasArmed && !ACTIVE_STATES.has(entry.state.state)) {
        return { recovered: false, state: null, abortedChecks: false, disarmed: true };
      }
      const next = cancelRun(entry.state, this.now());
      await this._commit(entry, next);
      const ticket = entry.verifying;
      entry.verifying = null;
      if (ticket) ticket.controller.abort(new Error('Run cancelled by user.'));
      return { recovered: false, state: next, abortedChecks: Boolean(ticket) };
    });
  }
}
