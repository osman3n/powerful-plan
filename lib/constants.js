export const SCHEMA_VERSION = 1;
export const STORAGE_DIR = '.dsh/powerful-planner';
export const DEFAULT_CHECK_TIMEOUT_MS = 120_000;

export const LIMITS = Object.freeze({
  goalChars: 2_000,
  steps: 30,
  titleChars: 80,
  instructionsChars: 4_000,
  checksPerStep: 8,
  commandsTotal: 100,
  commandChars: 1_000,
  instructionsTotalChars: 24_000,
  outputChars: 3_000,
});

export const STATES = Object.freeze([
  'planning',
  'awaiting_approval',
  'executing',
  'completed',
  'cancelled',
]);

export const ACTIVE_STATES = new Set(['planning', 'awaiting_approval', 'executing']);
export const PLAN_STATES = new Set(['awaiting_approval', 'executing', 'completed']);
export const PROGRESS_STATUSES = new Set(['pending', 'active', 'completed']);
export const CHECK_STATUSES = new Set([
  'passed',
  'failed',
  'timed_out',
  'spawn_error',
  'aborted',
]);

export const TOOL_NAMES = Object.freeze({
  status: 'powerful_planner_status',
  propose: 'powerful_planner_propose',
  startStep: 'powerful_planner_start_step',
  verifyStep: 'powerful_planner_verify_step',
});

export const PLAN_TOOLS = new Set(Object.values(TOOL_NAMES));
export const COMMAND_NAME = 'powerful-planner';
export const POLICY_SECTION_NAME = 'powerful-planner:policy';
export const POLICY_ORDER = 42;

/**
 * Read-only tools known to DSH and its common built-in plugins. Planning is
 * default-deny, so an unrecognised tool is refused rather than guessed safe.
 * Deployments can extend this set explicitly with `extraReadOnlyTools`.
 */
export const READ_ONLY_TOOLS = new Set([
  'read',
  'grep',
  'glob',
  'web_search',
  'web_fetch',
  'research',
  'cache_search',
  'skill',
  'ask_user_question',
  'session_search',
  'session_trace',
  'session_event_search',
  'session_event_read',
  'session_event_trace',
  'mnemon_recall',
  'mnemon_document_search',
  'mnemon_related',
  'mnemon_memory_bodies',
  'mnemon_status',
  'list_agents',
  'list_subagent_models',
  'agent_teams_status',
  'job_list',
  'job_output',
  'schedule_list',
  'schedule_view',
  'get_goal',
]);

/**
 * Tools that can start, steer, or schedule work outside the guarded session.
 * A child agent has its own session id and is not subject to this plan.
 */
export const DELEGATION_TOOL_NAMES = new Set([
  'subagent',
  'subagent_fork',
  'workflow',
  'ralph',
  'send_message',
  'schedule_create',
  'schedule_edit',
]);
export const DELEGATION_TOOL_PREFIXES = Object.freeze(['agent_teams_', 'team_task_']);

export function isDelegationTool(name) {
  return (
    DELEGATION_TOOL_NAMES.has(name) ||
    DELEGATION_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}
