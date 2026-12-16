# Powerful Plan

[English](README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md)

A stricter, **headless plan mode** for [DeepSeek Harness](https://github.com/deepseek-ai/DeepSeek-Harness) (DSH). It is a DSH plugin with no UI. It adds a slash command, four plan tools, a small policy prompt section, and a host-enforced tool guard.

The idea is simple: while planning, the agent may investigate but cannot change the workspace. The human approves one exact plan revision. During execution the host lets the agent work on one step at a time, runs that step's checks itself, and only a real passing check result completes the step.

This is a sibling experiment to Graphy Planner (`@osman3n/dsh-plan-graph`), not a replacement or an add-on for its canvas. It shares the core concern — the host, not the model's good intentions, decides which moves are legal — but does not copy Graphy Planner code, its graph model, its UI, or its stored data. See [docs/design.md](docs/design.md) for the relationship and the boundaries.

## What it guarantees

When a run exists in a session:

- **Read-only planning.** Only an explicit allowlist of read-oriented tools, status, and the proposal tool are available. Writes, shell commands, unknown tools, and agents that could delegate work are refused by the host guard. The policy text tells the agent the same thing; the guard is what enforces it.
- **Revision-bound approval.** Proposing a plan creates a revision like `r1:0a1b2c3d`, derived from the plan and its checks. Only the human slash command can approve that exact revision. If the agent revises the plan, the old revision stops matching. The agent has no approve tool and cannot start a step before approval.
- **One active step.** After approval, the plan is immutable. The agent cannot start a new step until the current one is finished, and it has to say which step it is starting. Between steps, ordinary work tools are locked.
- **Host-run checks are the only way to complete a step.** `powerful_plan_verify_step` asks the plugin to execute the checks. The plugin spawns the commands in the workspace with a timeout, captures a bounded output excerpt, and records the exit result. A failing, timed-out, unspawnable, or cancelled check never passes. Check output is evidence shown to the model, not a success claim supplied by the model.
- **No work while checks are in flight.** The guard temporarily closes every tool except `powerful_plan_status`. A user cancellation aborts the check process tree and discards whatever it was about to return. Completion is a terminal state.
- **Corruption fails closed.** Unreadable state in a session that has a live run locks work tools. The human can run `/powerful-plan cancel`, which saves the damaged file as a backup and unlocks the session. Deleting an already-loaded state file does not unlock the in-process guard.

"Legality, not truth" applies here too. The host enforces the rules above and records real command exit codes. It does **not** know whether the plan is a good plan, whether a passing check proves the intended outcome, or whether the workspace was already correct. The human still has to read the plan and its checks before approving.

## Benchmark: does the host actually refuse shortcuts?

In a deterministic enforcement benchmark, eight forbidden moves were attempted against Powerful Plan's real guard, service, state, and check runner:

| Metric | Normal plan mode (modelled advisory baseline) | Powerful Plan (measured) |
| --- | --- | --- |
| Forbidden moves refused | 0 / 8 | **8 / 8** |
| Forbidden moves admitted | 8 / 8 | **0 / 8** |

The baseline models DSH's built-in plan mode as prompt-only guidance; the Powerful Plan column is measured by `bench/enforcement-bench.mjs` in temporary workspaces with no model call. This is a narrow host-policy benchmark — **not** a claim about planning quality, model intelligence, or developer productivity. It checks shortcuts such as writing during planning, skipping approval, starting a second step, rewriting the approved plan, claiming success while a check fails, and using work tools between steps. Read the method, per-case evidence, and limits in [docs/benchmark.md](docs/benchmark.md), or run `npm run bench`.

## Install

Requires Node 22 or newer and a DSH installation that provides `tools.guard`, `tools.register`, `systemPrompt.section`, `commands.register`, and the `agent/pre-step` event. The plugin has no runtime dependencies.

Link this checkout into a DSH profile:

```powershell
dsh plugin --profile <profile> add "link:C:/Users/osman_lam/Projects/Basic/powerful plan"
```

`link:` keeps this repository as the only copy. DSH adds `@osman3n/dsh-powerful-plan` to that profile's bundles because `package.json` declares the bundle patch. Start a new session in that profile (restart DSH if it was already running). The plugin is asleep until someone starts a run. It does not enable itself in every session, change the default approval policy, or register any UI.

The plugin activates only for a slash command from the human. Run `/powerful-plan <goal>` to start immediately, or just `/powerful-plan` to arm next-message goal capture; the next ordinary user message becomes the goal and starts read-only planning before the agent's turn. The agent's tools are enough to propose a plan, start a step, verify a step, and report status; they contain no approval action.

## Use

Start a run with a goal:

```text
/powerful-plan add an input validation layer to the import command and prove it with tests
```

Or arm plan mode first and describe the goal in your next message:

```text
/powerful-plan
add an input validation layer to the import command and prove it with tests
```

The bare command does not start an unguarded model turn. It waits for your next ordinary user message, uses its text as the goal, and starts read-only planning before the agent responds. Only that first message is consumed; injected plugin or tool context is ignored, and later messages cannot replace the goal. Attachment-only messages become a short explicit instruction to inspect the attachments. `/powerful-plan cancel` disarms without starting a run. A goal beginning with a reserved word (`status`, `approve`, `cancel`, `help`) can be sent as the armed message, or wrapped directly as `/powerful-plan start <goal>`.

1. The plugin creates a run in `planning`. The agent can read, search, inspect sessions, and use other known read-only tools. It cannot edit, run commands, or delegate. Ask it to investigate and propose a plan; it calls `powerful_plan_propose` with steps, instructions, and optional shell checks.
2. Read the proposal and revision in the conversation or with `/powerful-plan status`. Approve that exact text:

   ```text
   /powerful-plan approve r1:0a1b2c3d
   ```

   A changed proposal gets a new revision and the old approval command fails. Starting a second run while one is active is refused; cancel first.
3. The agent calls `powerful_plan_start_step` for the next pending step. It may use ordinary work tools while that step is active. When it believes the step is done, it calls `powerful_plan_verify_step`; the host runs every check for that active step. If all pass, the step completes and the next one can start. If any fail, the step stays active and the agent can fix and retry (or report the failure).
4. The run finishes only after the final step's host checks pass. `/powerful-plan cancel` is always available to the human and ends the run; an in-flight check is aborted and discarded.

Commands:

| Command | Effect |
| --- | --- |
| `/powerful-plan help` | Show the usage text. |
| `/powerful-plan status` | Show state, goal, revision, steps, checks, and bounded latest results. Allowed for the agent too, through `powerful_plan_status`. |
| `/powerful-plan` | Arm one-shot goal capture. The next ordinary user message becomes the goal and starts a planning run; status/help in between leave it armed, while cancel disarms. |
| `/powerful-plan cancel` | End the active run and unlock work tools, or disarm an armed command without changing a recorded run. Also the recovery path for corrupt or unreadable state; the damaged file is preserved. |
| `/powerful-plan <goal>` | Start a planning run immediately with that goal, no plan, and no approval. |
| `/powerful-plan start <goal>` | Same immediate start, for a goal whose first word would otherwise be read as a command. |
| `/powerful-plan approve <revision>` | Lock the plan if and only if the token matches the current proposal exactly and the run is awaiting approval. |

Agent tools:

| Tool | When | What it does |
| --- | --- | --- |
| `powerful_plan_status` | Always, including during verification and corrupt state. | Returns bounded status. |
| `powerful_plan_propose` | Planning and awaiting approval. | Replaces the proposed plan with an ordered list of steps (1–30) and checks; mints a new revision. |
| `powerful_plan_start_step` | Executing, only when no step is active. | Marks the next pending step active. |
| `powerful_plan_verify_step` | Executing, only for the active step. | Runs that step's approved checks through the host and records their results. |

A failed verification does not erase progress. A plan that needs changing after approval must be cancelled and replaced with a fresh run; that is deliberate so approval always means the final list of commands.

## Configuration

The bundle patch (`cordis.patch.yml`) inserts one plugin. Override its options in your profile's patch layer by targeting `id: powerful-plan`:

```yaml
- id: powerful-plan
  config:
    storageDir: .dsh/powerful-plan
    checkTimeoutMs: 300000
    extraReadOnlyTools:
      - mcp__docs__search
```

| Option | Default | Meaning |
| --- | --- | --- |
| `storageDir` | `.dsh/powerful-plan` | Workspace-relative directory for per-session state. Absolute paths, drive letters, and `..` segments are rejected by the config schema; backslashes are normalized to `/`. |
| `checkTimeoutMs` | `120000` | Per-check timeout from 1000 to 3600000 ms. A timeout kills the spawned process tree and is recorded as `timed_out`, never as a pass. |
| `extraReadOnlyTools` | `[]` | Extra tool names the guard may allow during planning/awaiting approval. This is an explicit trust decision: add only tools you know cannot write, execute work, or delegate. Delegation tool names and `agent_teams_`/`team_task_` tools are rejected in this list because they would escape the guard. |

`READ_ONLY_TOOLS` in [lib/constants.js](lib/constants.js) is the default allowlist. It includes the everyday read/search tools, web research, read-only session/memory/goal queries, skills, `ask_user_question`, and inspection of existing jobs/schedules/agent status. Anything not listed is denied while planning. MCP tools are not assumed read-only just because their names look harmless; opt them in explicitly.

The state file is plain JSON at `<workspace>/<storageDir>/<session-hash>.json`. It is a workspace artifact for inspection and recovery, not a secret. The plugin trusts its own in-memory record while the process is alive; outside edits to the file are overwritten on the next save, and state written by something else before plugin reload is validated against invariants but cannot prove who authored it. See the limitations in [docs/design.md](docs/design.md).

## Development and tests

```powershell
npm test                 # 51 deterministic tests: state machine, tools, checks, command flow, goal capture, plugin guard, benchmark, package metadata
npm run test:unit        # library and tool/command tests
npm run test:integration # plugin tests with a fake DSH host that applies the registered guard
npm run bench            # enforcement benchmark: advisory baseline vs Powerful Plan
npm run bench:json       # same result as machine-readable JSON
npm run check            # syntax check plus the whole suite
npm run smoke:dsh        # real DSH CLI boot in a throwaway DSH_HOME; no model call
```

The test suite needs no network, no model credentials, and no installed Graphy Planner. It does spawn real child processes for checks (including a timeout and a cancellation test) and uses temporary workspaces. `npm run smoke:dsh` creates a fresh headless profile under a temporary `DSH_HOME`, links this checkout, confirms the composed config contains the plugin, and boots `dsh --profile smoke --help` with plugin activation. It never touches your own DSH profile and never starts a model turn. Pass `-- --keep` to the smoke command to inspect the throwaway directory.

Most recorded evidence and known gaps are in [docs/verification.md](docs/verification.md). The enforcement benchmark is explained in [docs/benchmark.md](docs/benchmark.md). The reasoning behind the state machine and guard table is in [docs/design.md](docs/design.md).

## What this is not

- It is not a UI and registers no canvas, widget, panel, or projection.
- It is not a graph planner. It has an ordered list of steps, not branches, joins, or arbitrary dependency edges. Graphy Planner's UI and graph design are being worked on separately.
- It is not a sandbox. During an active step, ordinary DSH permissions and whatever the user approved still govern what commands can do. A check command runs with the host user's privileges and can have side effects; review commands before approving them.
- It does not verify that a check actually tests what its title claims. The exit status is real, but a weak or vacuous check still passes. The human owns that judgment.
- It is not a secret store or a tamper-proof ledger. See the limits above and in the design notes.
