import { spawn, spawnSync } from 'node:child_process';
import { LIMITS } from './constants.js';

const MAX_CAPTURE_CHARS = 64 * 1024;

/**
 * Keep a bounded, useful excerpt: both the start and the end of long output.
 * @param {string} text
 * @param {number} limit
 */
export function clipOutput(text, limit = LIMITS.outputChars) {
  if (text.length <= limit) return { text, clipped: false };
  const marker = '\n...[output truncated]...\n';
  if (limit <= marker.length + 2) return { text: text.slice(-limit), clipped: true };
  const available = limit - marker.length;
  const headLength = Math.min(Math.floor(available / 3), text.length);
  const tailLength = available - headLength;
  return {
    text: text.slice(0, headLength) + marker + text.slice(-tailLength),
    clipped: true,
  };
}

/** @param {import('node:child_process').ChildProcess} child */
function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5_000,
      });
    } catch {
      // Fall through to the direct kill below.
    }
  } else {
    try {
      // The check is launched in its own process group, so this also kills
      // pipelines and grandchildren on POSIX.
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // Fall through to the direct kill below.
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Already gone.
  }
}

/**
 * Run one approved shell command in the workspace. Non-zero exit, spawn
 * failure, timeout, or cancellation can never produce status "passed".
 *
 * @param {string} command
 * @param {{
 *   cwd: string,
 *   timeoutMs: number,
 *   signal?: AbortSignal,
 *   outputChars?: number,
 *   env?: NodeJS.ProcessEnv,
 * }} options
 */
export function runCheck(command, options) {
  const { cwd, timeoutMs, signal, outputChars = LIMITS.outputChars, env = process.env } = options;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const base = {
      command,
      exitCode: null,
      signal: null,
      durationMs: 0,
      stdout: '',
      stderr: '',
      truncated: false,
    };
    if (signal?.aborted) {
      resolve({
        ...base,
        status: 'aborted',
        durationMs: Math.max(0, Date.now() - startedAt),
        error: 'Cancelled before the check started.',
      });
      return;
    }

    let child;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      resolve({
        ...base,
        status: 'spawn_error',
        durationMs: Math.max(0, Date.now() - startedAt),
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let captureTruncated = false;
    let done = false;
    let timedOut = false;
    let aborted = false;
    let timeoutTimer;
    let hardKillTimer;

    const append = (/** @type {string} */ chunk, /** @type {'stdout' | 'stderr'} */ stream) => {
      const current = stream === 'stdout' ? stdout : stderr;
      const remaining = MAX_CAPTURE_CHARS - current.length;
      if (remaining <= 0) {
        captureTruncated = true;
        return;
      }
      const piece = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
      if (chunk.length > remaining) captureTruncated = true;
      if (stream === 'stdout') stdout += piece;
      else stderr += piece;
    };

    const scheduleHardKill = () => {
      if (hardKillTimer) return;
      hardKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
      }, 1_500);
      hardKillTimer.unref?.();
    };

    const terminate = () => {
      killTree(child);
      scheduleHardKill();
    };

    const onAbort = () => {
      if (done || aborted) return;
      aborted = true;
      terminate();
    };

    const finish = (
      /** @type {number | null} */ exitCode,
      /** @type {NodeJS.Signals | null} */ exitSignal,
      /** @type {Error | undefined} */ spawnError = undefined,
    ) => {
      if (done) return;
      done = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (hardKillTimer) clearTimeout(hardKillTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      const out = clipOutput(stdout, outputChars);
      const err = clipOutput(stderr, outputChars);
      let status;
      if (timedOut) status = 'timed_out';
      else if (aborted) status = 'aborted';
      else if (spawnError) status = 'spawn_error';
      else if (exitCode === 0 && exitSignal === null) status = 'passed';
      else status = 'failed';
      /** @type {Record<string, any>} */
      const result = {
        ...base,
        status,
        exitCode: typeof exitCode === 'number' ? exitCode : null,
        signal: exitSignal ?? null,
        durationMs: Math.max(0, Date.now() - startedAt),
        stdout: out.text,
        stderr: err.text,
        truncated: captureTruncated || out.clipped || err.clipped,
      };
      if (timedOut) result.error = `Timed out after ${timeoutMs}ms; the process tree was terminated.`;
      else if (aborted) result.error = 'Cancelled; the process tree was terminated.';
      else if (spawnError) result.error = spawnError.message;
      resolve(result);
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => append(String(chunk), 'stdout'));
    child.stderr?.on('data', (chunk) => append(String(chunk), 'stderr'));
    child.on('error', (error) => finish(null, null, error));
    child.on('close', (code, exitSignal) => finish(code, exitSignal));

    timeoutTimer = setTimeout(() => {
      if (done || timedOut) return;
      timedOut = true;
      terminate();
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run every check in order. A normal failure does not skip later checks, so
 * one attempt reports every broken invariant. Cancellation stops early.
 *
 * @param {string[]} commands
 * @param {{ cwd: string, timeoutMs: number, signal?: AbortSignal }} options
 */
export async function runChecks(commands, options) {
  const results = [];
  for (const command of commands) {
    if (options.signal?.aborted) break;
    results.push(await runCheck(command, options));
  }
  return results;
}
