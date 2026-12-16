# Design: Powerful Plan

This note explains what the plugin is trying to be, the host rules behind it, and the places where it deliberately stops. It is a headless-only companion experiment; Graphy Planner's canvas and graph work are out of scope.

## 1. What "plan mode" means here

DeepSeek Harness can ask a model to stay in a planning style through prompt instructions, and Graphy Planner runs an editable graph with a host-enforced cursor on top of its own canvas. Powerful Plan is a third, narrower thing: a **headless DSH plugin that runs one user-started planning session at a time, per DSH session**.

It borrows the part of Graphy Planner that matters most — the model is expected to read state and the host must be able to refuse a move the state does not allow — but it does not borrow the graph. The approved plan is a linear sequence of steps with optional shell checks. Its "plan mode" is the interval from the human starting a run until the human approves one exact proposed plan. During that interval the host guard keeps the session read-only. After approval, the same guard enforces the execution rhythm.

The human can begin that interval in one line with `/powerful-plan <goal>`, or naturally with `/powerful-plan` followed by the goal as the next ordinary message. The bare command only **arms** a one-shot in-memory marker; it starts no run and leaves the agent unguarded only until the next user message. DSH calls the plugin's `agent/pre-step` hook before each model turn. The plugin first lets the rest of the hook chain decide whether the turn will enter, and only then consumes the marker when that turn has a genuine user-authored message. It starts the planning run before returning control to the agent, so the model never gets a turn to act on the goal without the guard in place. Injected plugin or tool context cannot trigger it, and later user messages cannot replace the goal. Local slash commands do not become user messages: `status` and `help` leave the arm waiting, while `cancel` explicitly disarms it. This mirrors the everyday feel of a plan-mode command without relaxing the host rules.

This is an experiment in **host-enforced procedure**, not in richer planning representations. If branching or arbitrary dependencies turn out to be the useful part, Graphy Planner already owns that problem; this repository should stay small.

## 2. Relationship to Graphy Planner

| | Graphy Planner (`@osman3n/dsh-plan-graph`) | Powerful Plan (`@osman3n/dsh-powerful-plan`) |
| --- | --- | --- |
| Shape | Editable plan graph with UI/canvas | Headless linear plan with no UI |
| Planning | The graph and its rules; the model may edit structure | Read-only interval; the model proposes, the human approves |
| Approval | Graph-specific cursor/approval flow | One revision-bound token for one exact proposed plan |
| Completion | Graph-specific advance/evidence rules | Host-spawned checks for the active step; only real results complete it |
| Storage | Graphy Planner's own `.dsh/plan-graph` data | Its own `.dsh/powerful-plan` directory |

They are separate bundles and can technically be installed in one profile, but they are not integrated and a task should use one workflow, not both at once. Powerful Plan never reads or writes Graphy Planner's state, never imports its sources, and does not register any canvas, widget, projection, or other UI. The only shared ideas are the general DSH extension points and the "legality, not truth" stance.

## 3. Authority and state

A run is keyed by DSH session and by the workspace that session is in. Each run has one of five states: `planning`, `awaiting_approval`, `executing`, `completed`, or `cancelled`. There is no run at all for a session that has never started one, and no guard applies there. An armed command is not a run: it is a per-session marker held only in the live plugin instance, so it creates no file, applies no guard, and is lost on restart. The human can disarm it with `/powerful-plan cancel`; doing so changes no recorded state, including an already finished run.

Durable state is one JSON document per session at:

```text
<workspace>/<storageDir>/<hash-of-session-id>.json
```

The document records schema version, session id, run id, flow state, goal, revision, the current plan and its hash, approval fields, the active step id, per-step progress, and timestamps. The plan revision starts at zero and increments on every accepted proposal. A token is built from the revision and the first eight characters of a hash over the goal and plan (including each step's title, instructions, and checks). Validation recomputes the hash and token from the plan, so editing the stored `approvedRevision`, swapping a check command, or toggling a progress flag by hand makes the document invalid.

For the lifetime of the plugin instance, the in-memory entry is authoritative. Every mutation is made on a validated clone and written through an atomic temp-file rename before the new state is exposed. Reads from disk happen on first use. A guard never re-reads a file on each tool call. Consequently, a model that shells out to rewrite or delete the file while a run is active does not change the in-memory rules, and deleting the file does not unlock the session. This is not cryptographic tamper-proofing: a state file planted before a plugin reload can only be checked for internal consistency and may be accepted as a historical record. The plugin is an honesty-and-procedure fence, not a security boundary against a user with file access.

Unreadable JSON, an unsupported schema, a torn plan, or a mismatched invariant is corruption. Corruption in a session that has a loaded run fails closed: every work tool is refused, status remains readable, and only the human cancel command can recover it. Cancel moves the damaged file aside as a timestamped `.corrupt-*.bak` and deletes the in-memory entry. A corrupt file for a session with no run does not lock that session; a later start or read of that session's file reports the corruption to the human command path and does not begin a new run.

State belongs in the workspace because sessions are workspace-bound and a restart may resume them. The trade-off is that the running agent has filesystem authority during execution. In-memory authority protects the current process, not human-owned storage against a hostile process. The design assumes the model follows the host rules and the human approves what they actually read.

## 4. The guard

`ctx.tools.guard` receives every tool execution that has an agent. The plugin resolves the session id and workspace from the published Agent shape (id) through DSH's `sessions` service, with a direct fallback. If no session id or no workspace can be resolved, no run can be looked up and the guard is dormant. If a lookup throws, the plugin refuses with a fail-closed message.

The decision is pure and ordered:

1. **No run, or a terminal run (`completed`, `cancelled`).** No restriction. The plugin's own service still refuses invalid plan operations such as starting a step outside an approved active run.
2. **A host verification is in flight.** Only `powerful_plan_status` is allowed. Everything else is refused, including read tools and plan tools. This keeps the agent from racing the checks it just requested.
3. **`powerful_plan_status`.** Always allowed while a run is active.
4. **Delegation, messaging, and scheduling.** `subagent`, `subagent_fork`, `workflow`, `ralph`, `send_message`, `schedule_create`, `schedule_edit`, and all `agent_teams_*`/`team_task_*` tools are refused throughout a run. A child agent has its own session and would not inherit this guard. The model may still read `list_agents`, `agent_teams_status`, `job_list`, `job_output`, and schedule listings while planning, because those do not start or steer work.
5. **Planning or awaiting approval.** The status tool, the proposal tool, and an explicit read-only allowlist are allowed. Everything else, including unknown MCP tools, is refused by default. The read-only set lives in `lib/constants.js`; a deployment can add specific tool names with `extraReadOnlyTools`, and configuration rejects known delegation tools from that list. In planning the proposal tool is always available; in awaiting approval it is available so the agent can revise, which mints a new revision and invalidates the old approval token.
6. **Executing with no active step.** Only `powerful_plan_start_step`, `powerful_plan_status`, and `ask_user_question` are allowed. The proposal tool is refused because an approved plan is immutable. This is why ordinary work has to begin by naming the next step.
7. **Executing with an active step.** Ordinary non-delegation work tools are allowed. `powerful_plan_start_step` is refused because a step is already active; `powerful_plan_propose` stays refused. The status and verify tools are allowed.

The guard's wall of text is shown to the model as the denial reason. The same change of state is stated in the policy section so a well-behaved model rarely runs into the wall. The policy section is advisory text only; the guard is the enforcement.

Corruption takes a separate branch: allow only status, deny all other tools including plan tools, and tell the model that the human must cancel. The index also catches unexpected errors from the service's guard check and fails closed with a logged error.

The guard is registered after the four tools, the policy section, the slash command, and the pre-step goal-capture hook, and its registration is owned by the plugin's Cordis effect cleanup. DSH calls the guard for tool executions; it does not replace DSH's permission, sandbox, or approval systems. During execution those systems still apply as configured.

## 5. Approval binding and immutability

Only the human slash command can approve. There is no approval tool. The approval operation validates the stored record first, requires state `awaiting_approval`, and compares the supplied token with the token computed from the current goal, plan, revision, and hash. Any mismatch leaves the state untouched and returns an error naming the exact expected form.

A successful approval stores the token and timestamp, switches to `executing`, and leaves the plan untouched. From then on the plugin refuses every `propose`, whether the agent asks before, during, or between steps. The only way to get a different plan is for the human to cancel and start a new run. This is stricter than a graph editor and intentional: approval means the human accepted this ordered list, including these exact check commands. A failed check does not change the plan and does not require reapproval.

A completed plan cannot be un-completed through any tool or command. Starting a new run is allowed only when there is no active run in that session; completed or cancelled runs are replaced on a new goal.

## 6. Host-run checks

`powerful_plan_verify_step` carries no "passed" flag, no exit code, and no check results. The service finds the active step, marks the session entry as verifying with a unique ticket, and runs the approved checks in order through a host helper. The tool handler awaits that result; the guard closes work tools while the ticket is live. The model receives text; it does not produce the result record.

Each check is spawned as a shell command in the session workspace, inheriting the host process environment and using the configured per-check timeout. stdout and stderr are collected up to a character budget and clipped to a bounded head-and-tail excerpt; the result records command, exit status, signal, duration, clipped output, whether clipping occurred, and an optional spawn error. A numeric status of 0 with no signal is required for `passed`. A non-zero status is `failed`, a timeout produces `timed_out` after the process tree is terminated, a zero exit with a signal is not accepted as a pass, a spawn failure is `spawn_error`, and a cancellation is `aborted`. In `runChecks`, checks run in listed order; a normal failure does not stop later checks from reporting, so the model sees multiple pieces of evidence, but any non-passing result makes the attempt fail. A cancellation stops the loop as soon as it is observed.

Checks run outside the state lock so a human can cancel while they are in flight. The verifying ticket is held on the in-memory entry, not just in the state file. The guard checks that ticket before allowing any tool. Cancellation aborts the ticket's controller, kills the process tree, converts the verifying record to `cancelled`, discards any late return through a per-run/per-ticket check, and converts the active step back to pending while keeping failed attempt history where applicable. A cancellation that arrives before a verify handler gets to run also wins: the tool reports that the run was cancelled or in flight was discarded, rather than a pass. Only after all checks pass and the ticket is still current does the service record the attempt and mark the step completed. On the final step it sets state to `completed`.

The result recorded is exactly the result the host produced from that run; command text is re-read from the stored plan, not trusted from the model's call. The stored accepted state must pass validation, including progress alignment, completion prefix, and the presence of real-looking passed results for completed steps.

## 7. Failure handling

- **Normal failed check.** Step stays `active`; the attempt is stored as the last attempt with `passed: false`; the model may fix the work and call verify again. There is no hidden retry limit, so the human uses status or cancel to intervene.
- **Timeout.** Only the check's process tree is terminated, the attempt fails as `timed_out`, and the plugin moves on to the next check. The timeout is per check, not per verification.
- **Cancellation during verification.** As above: abort, discard, reset the active step to pending, state `cancelled`. Cancelled runs are terminal and unlocked.
- **Corrupt or unreadable state.** Work tools locked; status readable; cancel available. The human command reports a failed start if corruption is found before a new run; cancel can preserve a backup and recover. Damaged files are never silently replaced.
- **Workspace cannot be resolved.** Slash commands report that a workspace session is needed; the guard stays dormant; no state is invented.
- **Registration or goal capture fails.** Missing `agent/pre-step` support fails plugin activation rather than leaving a bare command that can silently start unguarded turns. If reading or starting the planning run throws from the pre-step hook, the error is allowed to propagate so the model turn does not enter; the plugin does not swallow a failed guard handoff.
- **Crash or restart.** The next plugin instance reads durable state on first use. Approval and guard restrictions still apply. An execution interrupted by process death is not magically complete; a step that was active remains active, and verification is requested again (unless the human cancels or the state is found corrupt). A verification in flight at process death has no in-memory ticket after reload, so it is not considered "verifying"; the guard's in-process lock is not persisted.
- **Startup failure during registration.** The plugin disposes what it already registered (`cleanup` runs reverse order) and rethrows so activation does not appear successful.

## 8. Deliberate limits

- **Not a truth oracle.** Passing checks prove commands exited 0, not that the checks are sufficient or that the plan is sound. The host can enforce procedure; it cannot decide whether the goal was truly achieved. This is the same "legality, not truth" line Graphy Planner draws, taken to a smaller extreme.
- **Checks are trusted code.** Commands were proposed by the model and approved by the human, but they execute with the host user's authority. They can be slow, destructive, network-using, or dependent on mutable files. A model can edit test files during an active step before asking the host to verify; the host records the exit code, not the provenance of what the test exercises. Freezing tree snapshots or signing check suites would be a different, heavier design.
- **Linear, not a graph.** No branches, joins, cycles, or arbitrary prerequisites. One active step, completed in list order. Parallel work and conditional plans are out of scope.
- **One run per session.** Starting another requires cancel or completion. Separate sessions in one workspace are isolated by session key and hash.
- **Goal capture is one-shot and in memory.** Only the next entering turn's genuine user message is considered; injected context and subsequent messages are ignored. `status` and `help` between arming and that message leave the marker in place. A process restart or `/powerful-plan cancel` drops the marker, and no run is created until a goal is actually consumed. Goals remain bounded; an invalid message-derived goal errors the turn rather than starting a run with different text.
- **No resume of a verifying check on restart.** A network/process failure can leave an execution paused; call verify again, or cancel.
- **File-level limits are deliberate.** Goals, steps, titles, instructions, checks, command lengths, and captured output are bounded. The exact values are in `lib/constants.js` and validated in `plan.js` and `tools.js`.
- **No UI.** No projection, card, status widget, or canvas. The conversation, slash commands, and four text tools are the whole surface.
- **Not a sandbox or permission replacement.** DSH's permission system still controls what an active step may do. This plugin adds plan-shaped restrictions on top of it; it does not grant capabilities.

These limits are honest gaps of the first version, not hidden promises. `docs/verification.md` records what was actually exercised and what remains unverified.
