import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { validateStoredState } from './state.js';

/** @param {string} cwd @param {string} storageDir */
export function resolveStorageDir(cwd, storageDir) {
  return join(cwd, ...storageDir.split('/'));
}

/** @param {string} cwd @param {string} storageDir @param {string} sessionId */
export function stateFilePath(cwd, storageDir, sessionId) {
  const safe = createHash('sha256').update(sessionId).digest('hex').slice(0, 32);
  return join(resolveStorageDir(cwd, storageDir), `${safe}.json`);
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} file
 * @param {string} sessionId
 * @returns {{ kind: 'missing' | 'active' | 'corrupt', state?: any, error?: string }}
 */
export function loadStateFileSync(file, sessionId) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && /** @type {any} */ (error).code === 'ENOENT') {
      return { kind: 'missing' };
    }
    return { kind: 'corrupt', error: `cannot read state file: ${errorMessage(error)}` };
  }
  try {
    const parsed = JSON.parse(text);
    const state = validateStoredState(parsed, sessionId);
    return { kind: 'active', state };
  } catch (error) {
    return { kind: 'corrupt', error: errorMessage(error) };
  }
}

/**
 * @param {string} file
 * @param {string} sessionId
 */
export async function loadStateFile(file, sessionId) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && /** @type {any} */ (error).code === 'ENOENT') {
      return { kind: 'missing' };
    }
    return { kind: 'corrupt', error: `cannot read state file: ${errorMessage(error)}` };
  }
  try {
    const parsed = JSON.parse(text);
    const state = validateStoredState(parsed, sessionId);
    return { kind: 'active', state };
  } catch (error) {
    return { kind: 'corrupt', error: errorMessage(error) };
  }
}

/** @param {string} file @param {string} dir */
function tempPath(file, dir) {
  return join(dir, `.${basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
}

/**
 * Write through a temporary file in the same directory, then replace the
 * target. A reader never observes a half-written plan.
 *
 * @param {string} file
 * @param {any} state
 */
export async function writeStateFile(file, state) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = tempPath(file, dir);
  const text = `${JSON.stringify(state, null, 2)}\n`;
  try {
    await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

/** @param {string} file @param {any} state */
export function writeStateFileSync(file, state) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = tempPath(file, dir);
  const text = `${JSON.stringify(state, null, 2)}\n`;
  try {
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/**
 * Move an unreadable state file aside instead of deleting it. The user can
 * cancel a broken flow without losing the evidence.
 *
 * @param {string} file
 * @returns {Promise<string | null>}
 */
export async function quarantineStateFile(file) {
  const backup = `${file}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}.bak`;
  try {
    await rename(file, backup);
    return backup;
  } catch (error) {
    if (error && typeof error === 'object' && /** @type {any} */ (error).code === 'ENOENT') return null;
    throw error;
  }
}
