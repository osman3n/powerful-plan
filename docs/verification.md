# Verification notes

Recorded on 2026-12-16 (Asia/Hong_Kong) on Windows 11 Pro with:

- Node.js `v24.19.0`, npm `11.17.0`
- DeepSeek Harness `0.3.0-rc.2` (`dsh --version`)
- Git `2.55.0.windows.3`
- No runtime dependencies installed

These are the checks actually run for this build, not a general claim of correctness.

## What was run

| Command | Result |
| --- | --- |
| `npm test` | **51 passed, 0 failed** |
| `npm run check` | `node --check index.js` passed; **51 passed, 0 failed** |
| `npm run test:unit` | **45 passed, 0 failed** |
| `npm run test:integration` | **5 passed, 0 failed** |
| `npm run bench` | **8/8** tested shortcuts refused; **0/8** admitted by Powerful Plan (advisory baseline: 0/8 refused, 8/8 admitted) |
| `npm pack --dry-run --json` | package includes locale metadata, benchmark, docs, tests, and scripts (no files fetched or published) |
| `npm run smoke:dsh` | passed; real DSH CLI booted in an isolated temporary `DSH_HOME` with plugin loaded and custom config composed |

The full suite takes about four seconds on this machine. Child-process tests really do spawn commands (passing checks, non-zero exits, a hung command that is timed out and killed, and a running command that is cancelled). No model provider, API key, or network is used by the tests or the smoke.

## What the tests cover

**State machine and plan validation (`lib/state.js`, `lib/plan.js`)**

- A new run is `planning` with no plan and no approval; empty/NUL goals are rejected.
- Proposal normalizes steps, mints stable ids, computes the revision token, and moves to `awaiting_approval`.
- A rejected proposal leaves the previous plan and revision untouched.
- Re-proposing invalidates the old approval token.
- Approval requires the exact current token and moves to `executing`.
- Execution has one active step at a time and requires the completed prefix.
- Failed checks never complete a step; only a passing final step completes the run; completion is terminal.
- Result sets must belong to the active step's checks and cannot pass if partial.
- Cancel converts the active step to pending without erasing attempt history.
- Tampering with an approved check command or a progress flag is detected as corrupt.
- A completed step cannot be edited into an unapproved executable plan.

**Host check runner (`lib/checks.js`)**

- Output clipping preserves short text and both ends of long text.
- A real passing command passes and captures stdout; a real non-zero command fails.
- Checks run in the supplied workspace directory and can see a supplied environment.
- A hung check times out and is recorded `timed_out`, never `passed`.
- Cancellation aborts a running check; an already-aborted check is not spawned.
- `runChecks` reports every ordinary failure and stops on cancellation.

**Service and approval (`lib/service.js`)**

- A run is persisted and starts read-only; only the human approval call changes approval.
- A changed proposal invalidates the old revision.
- Host checks are the only completion path; a failure keeps the step active.
- While verification is in flight, only status is allowed; cancel discards its result.
- Resuming from disk keeps the guard; deleting the already-loaded file does not unlock in-process.
- Sessions in one workspace are isolated.
- Corrupt state locks work tools and only human cancellation recovers it, preserving a `.bak`.
- A tampered approved plan is corrupt and recoverable only by cancellation.
- An armed bare command starts nothing and applies no guard until the first genuine user message. It is one-shot; injected context leaves it waiting; a second message cannot replace the goal.
- Cancelling an armed command disarms without altering a completed/cancelled run.
- An invalid message-derived goal consumes the arm, errors without starting a run, and a later valid message does not silently start a different run.

**Tools, command and policy (`lib/tools.js`, `lib/commands.js`, `lib/prompt.js`)**

- The four tools have strict input schemas and text output, and are the only agent-facing plan operations.
- Tool responses walk through proposal, approval, failed checks, passing checks, and completion.
- A cancelled in-flight verification is reported as discarded, never passed.
- The slash command describes itself and refuses sessions without a workspace.
- The human flow works through the command: goal, status, revision-bound approval, progress, cancel.
- Approval is human-only through the command and rejects a stale token after revision.
- The human can cancel a corrupt run and the damaged file is preserved as a backup.
- Bare `/powerful-plan` arms; a second bare command reports already armed; cancel disarms; a missing workspace is refused.
- `status` and `help` leave an armed command waiting; a second bare command still reports already armed.
- Goal extraction uses only genuine user text, joins text blocks in order, ignores injected plugin/tool context, and turns attachment-only messages into an explicit instruction to inspect the attachments.
- Unknown configuration keys and unsafe storage paths are rejected; extra read-only tools are explicit; delegation tools cannot be added to that allowlist.

**Plugin registration and guard (`index.js`, `test/plugin.test.js`)**

The fake DSH host follows the documented contracts: it resolves the agent's workspace through `ctx.get('sessions').get(agent.id).header.cwd`, just as real DSH does for an Agent object that carries only its id. Its tool runner consults the registered guard before each tool call, so the tests exercise enforcement, not only policy text.

- `apply` registers only headless parts (tools, policy section, command, pre-step goal-capture hook, guard, cleanup) in dependency order and disposes them cleanly.
- The registered pre-step hook calls the rest of the chain first. Only an entering turn with a genuine user message consumes the arm and starts `planning` before the model turn; ordinary later messages do not change the goal, and arming during an active run fails with `ACTIVE_RUN`.
- Through the registered plugin, the host refuses real work tools before approval. After a human approval, the host runs real checks; only a passing result completes the step.
- A fresh plugin instance resumes from disk and still blocks work before approval.
- While a registered verify tool runs host checks, the guard closes all work tools. User cancellation aborts/discards the result.
- The policy text is present only when a run exists, and is dynamic for its state.

**Enforcement benchmark (`bench/enforcement-bench.mjs`, `test/benchmark.test.js`)**

- Eight shortcuts are attempted: write and shell while planning, delegation while planning, starting work before approval, starting a second step, rewriting an approved plan, claiming completion while a check fails, and using a work tool between steps.
- Powerful Plan's column drives the real service, guard, state, and check runner in isolated temp workspaces. All eight are refused and no forbidden effect occurs; this is checked both by the standalone CLI and by `npm test`.
- The advisory baseline is explicitly modelled as prompt-only DSH plan mode, not measured against a live model. The filesystem/shell baseline cases perform their side effect in temp directories; the other cases record that there is no host refusal authority. This is a narrow enforcement comparison, not a model-quality or productivity benchmark.

**Package metadata and localisation (`test/package.test.js`, `locale/*.json`)**

- Package name, bundle patch, exports, repository URLs, and keywords remain installable.
- `locale/en.json`, `zh.json`, `zh-Hans.json`, `zh-Hant.json`, and `zh-TW.json` are valid locale files with a one-line description and the `Powerful Plan` title.
- The `files` whitelist includes localized metadata, benchmark, marketplace staging, scripts, tests, and docs; `npm pack --dry-run --json` confirmed those paths are packed.

## Real DSH boot smoke

`npm run smoke:dsh` performs this in a newly created temp directory:

1. Creates a fresh headless profile `smoke` in a temporary `DSH_HOME` with `dsh --profile smoke --from-default-profile headless --help`.
2. Installs this checkout with `dsh plugin --profile smoke add link:<repo>/`.
3. Writes the documented profile override into the temporary profile's `cordis.patch.yml`: `checkTimeoutMs: 30000` and an explicit `extraReadOnlyTools` entry.
4. Runs `dsh --profile smoke --dump-config`; asserts the composed config includes `@osman3n/dsh-powerful-plan`, `id: powerful-plan`, `checkTimeoutMs: 30000`, and `mcp__smoke_read`.
5. Runs `dsh --profile smoke --help`, the real CLI boot with plugin activation, and asserts exit status 0 and no planner diagnostic on stderr.
6. Removes the temporary directory unless `--keep` is passed.

The observed output was:

```text
DSH smoke passed: isolated profile created, plugin linked, config override composed, real CLI booted with no planner diagnostics.
```

This shows that the package manifest, bundle patch, plugin entry point, config schema, and real DSH boot agree, including the new pre-step registration. It does **not** run a model turn inside the live DSH app.

## Plugin-market staging pre-check

- The catalog entry is staged at [`marketplace/osman3n__powerful-plan.yml`](../marketplace/osman3n__powerful-plan.yml) with category `workflow` and factual English/Chinese descriptions. Release steps are in [`marketplace/README.md`](../marketplace/README.md).
- The entry was copied into a clean clone of `awesome-dsh-plugin/awesome-dsh-plugin` and checked with `npm ci` followed by `node scripts/generate-readme.mjs`, the catalog's own validation path. The generator exited 0 and regenerated both catalog READMEs (`15715 entries`) with the new row.
- The temporary catalog clone was restored afterward; those generated README changes are not part of the submission. Only the one staged entry file belongs in a future PR.
- No pull request was opened and nothing was published. The GitHub repository is still private. Its metadata on 2026-12-15 reported creation at `2026-12-15T08:01:19Z`, so the catalog's minimum age of one day is not met before `2026-12-16T08:01:19Z`; making it public requires the owner's explicit approval.

## Limits of this evidence

- **No live model-in-the-loop DSH conversation was run.** The in-process integration tests use a fake host that applies the guard, the pre-step chain, and the documented DSH extension contracts. The real CLI smoke covers installation and activation, not a human/agent conversation with a model provider; the bare-command next-message path was exercised through the registered hook and fake host, not by typing into the live GUI.
- **Windows only in practice.** Process-tree termination on Windows uses `taskkill /T /F`; the POSIX process-group branch exists in code but was not executed on this machine. The smoke and tests are written portably, but only this environment was measured.
- **One DSH version.** Contracts were checked against installed DSH `0.3.0-rc.2`. Future DSH versions may change tool/command/prompt APIs.
- **Checks prove exit status, not intent.** Real commands are run and their real exit status is recorded. Nothing verifies that a test is meaningful, that it was not weakened during an active step, or that the plan truly achieves the goal. During execution the agent has normal filesystem authority.
- **No security audit against a hostile model or hostile workspace.** The guard fails closed on state errors and blocks known delegation routes, but state storage is in the workspace and the plugin is a procedure fence, not an OS sandbox. The default read-only allowlist is a judgment call for DSH 0.3 tools; unknown tools are denied while planning and can be added explicitly only by the human configuring the plugin.
- **No UI was built or tested**, by design, and Graphy Planner's files, canvas, and `.dsh/plan-graph` state were not used by this repository or its tests.
