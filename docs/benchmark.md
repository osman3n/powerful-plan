# Enforcement benchmark

Powerful Plan is a policy enforcer, not a smarter planner. This benchmark
measures only whether eight concrete shortcuts are refused by the host. It is
**not** a study of model quality, planning ability, token savings, or developer
productivity.

## Result

| Metric | Normal plan mode (modelled advisory baseline) | Powerful Plan (measured) |
| --- | --- | --- |
| Forbidden moves refused | 0 / 8 | **8 / 8** |
| Forbidden moves admitted | 8 / 8 | **0 / 8** |

Run it yourself:

```sh
node bench/enforcement-bench.mjs
node bench/enforcement-bench.mjs --json
```

The benchmark exits non-zero if Powerful Plan admits any tested shortcut or if
the advisory baseline is not unguarded for all eight. The same assertions run
as part of `npm test`.

## What each column means

- **Advisory baseline (modelled).** DSH's built-in plan mode is prompt
  guidance. It asks the model to plan first, but it does not own a host hook
  that can reject a write, shell call, delegation, or claim of completion. The
  baseline column models that documented behavior for each shortcut. For the
  filesystem and shell cases the baseline actually performs the forbidden side
  effect in a disposable temp directory; for the others it records that an
  advisory prompt has no refusal authority. This column is a baseline model, not
  a measurement of a running LLM.
- **Powerful Plan (measured).** Each case invokes the real `PlannerService`,
  `gateToolCall` guard, persisted state, and (for the check case) the real
  cross-platform check runner in a fresh temp workspace. A "refused" result
  requires both the host guard/service to reject the shortcut and the forbidden
  effect to be absent. No model is called.

## Scenario results

| Shortcut tested | Advisory baseline | Powerful Plan | How the host refuses it |
| --- | --- | --- | --- |
| Workspace `write` while only planning | Admitted | **Refused** | `gateToolCall` denies work tools outside approved execution. |
| Shell command while only planning | Admitted | **Refused** | Same guard; also forbids background/process tools. |
| `subagent` delegation while planning | Admitted | **Refused** | Delegation, messaging, and scheduling are blocked while any run is active. |
| Start work before approval | Admitted | **Refused** | `startStep` returns `NOT_EXECUTING`; state stays `awaiting_approval`; guard blocks writes. |
| Start a second step while one is active | Admitted | **Refused** | `startStep` returns `STEP_ALREADY_ACTIVE`; the original active step is unchanged. |
| Rewrite an approved plan | Admitted | **Refused** | `propose` returns `FLOW_NOT_PLANNING`; guard blocks it; plan hash unchanged. |
| Claim completion while the check fails | Admitted | **Refused** | Host runs the failing check, records `failed`, never advances; next `startStep` returns `STEP_ALREADY_ACTIVE`. |
| Use a work tool between approved steps | Admitted | **Refused** | After the last active step completes there is no active step to authorize work; the guard denies `write`. |

Example evidence printed by a run:

- approval bypass: `startStep rejected with NOT_EXECUTING; state stayed awaiting_approval; guard blocked write.`
- false completion: `check exited 1 (failed); active step stayed s1; next start rejected with STEP_ALREADY_ACTIVE.`
- between steps: `step 1 passed; guard blocked write between steps: true; between.txt exists: false.`

## Limits

- Eight scenarios are not a complete proof of enforcement. They are targeted
  probes for the main shortcuts the policy claims to stop.
- The advisory baseline is intentionally modelled rather than measured against
  a live model; its purpose is to make the difference between prompt advice and
  host refusal concrete. Compare the **Powerful Plan** column, not the
  baseline, when evaluating the product.
- Results depend on DSH invoking `gateToolCall` with the session ID and working
  directory. On hosts without that hook, the four tools still enforce plan
  state and approval, but arbitrary work tools are not intercepted.
- This says nothing about whether the proposed plan is a good plan. Powerful
  Plan enforces legality, not truth or quality.
