import {
  DEFAULT_CHECK_TIMEOUT_MS,
  DELEGATION_TOOL_NAMES,
  DELEGATION_TOOL_PREFIXES,
  STORAGE_DIR,
} from './constants.js';

const CONFIG_KEYS = new Set(['storageDir', 'checkTimeoutMs', 'extraReadOnlyTools']);

/**
 * @param {unknown} input
 * @returns {{ storageDir: string, checkTimeoutMs: number, extraReadOnlyTools: string[] }}
 */
export function normalizeConfig(input) {
  if (input === undefined) input = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Powerful Planner config must be an object.');
  }
  const raw = /** @type {Record<string, any>} */ (input);
  for (const key of Object.keys(raw)) {
    if (!CONFIG_KEYS.has(key)) throw new TypeError(`Unknown Powerful Planner config key "${key}".`);
  }
  const storageDir = normalizeStorageDir(raw.storageDir ?? STORAGE_DIR);
  const checkTimeoutMs = raw.checkTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  if (!Number.isInteger(checkTimeoutMs) || checkTimeoutMs < 1_000 || checkTimeoutMs > 3_600_000) {
    throw new TypeError('checkTimeoutMs must be an integer between 1000 and 3600000.');
  }
  const tools = raw.extraReadOnlyTools ?? [];
  if (!Array.isArray(tools) || tools.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9_.:-]+$/.test(name))) {
    throw new TypeError('extraReadOnlyTools must be an array of tool names (letters, digits, underscore, dot, colon, hyphen).');
  }
  const delegation = tools.find(
    (name) => DELEGATION_TOOL_NAMES.has(name) || DELEGATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix)),
  );
  if (delegation !== undefined) {
    throw new TypeError(
      `extraReadOnlyTools cannot allow delegation tool "${delegation}"; delegated agents run outside this host guard.`,
    );
  }
  return {
    storageDir,
    checkTimeoutMs,
    extraReadOnlyTools: [...new Set(tools)],
  };
}

/** @param {unknown} value */
function normalizeStorageDir(value) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('storageDir must be a non-empty relative path.');
  const text = value.trim().replace(/\\/g, '/');
  if (
    text.includes('\0') ||
    text.includes(':') ||
    text.startsWith('/') ||
    /^[A-Za-z]:/.test(text) ||
    text.split('/').some((part) => part === '..')
  ) {
    throw new TypeError('storageDir must stay inside the workspace (no drive letters, absolute paths, or .. segments).');
  }
  const parts = text.split('/').filter((part) => part.length > 0 && part !== '.');
  if (parts.length === 0) throw new TypeError('storageDir must name a directory inside the workspace.');
  return parts.join('/');
}

export const Config = {
  '~standard': {
    version: 1,
    vendor: 'powerful-planner',
    validate(value) {
      try {
        return { value: normalizeConfig(value) };
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error), path: [] }] };
      }
    },
  },
};
