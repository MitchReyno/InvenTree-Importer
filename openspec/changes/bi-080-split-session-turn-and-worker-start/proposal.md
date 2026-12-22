# Change proposal

## Problem and intended outcome

Two functions in the session worker hold several stages each (measured on `main` at `894db3ed`, 2026-12-22):

- `runSessionTurn` in `intake-server/src/agents/session/session-runner.service.ts` runs from line 869 to 1571, about 700 lines. Its inline `claim` closure alone is about 180 lines (876–1055). After the claim it builds the turn, starts the deadline, the attempt watch and raw-output capture, re-decides the send under locks (`sendGate`), runs the driver, classifies how the turn ended, settles with a fence retry and hands raw output to its writer, sharing about a dozen `let` bindings (`owedAtStart`, `delivered`, `accepted`, `diagnostic`, `providerSessionId`, `cliVersion`, `actualModel`, `next`, `unstarted`, `startupTimeout`, `expired`) across those stages.
- `main` in `session-worker-main.ts` runs from line 181 to 661, about 480 lines, with 14 `process.env` reads. It parses configuration, opens pools, takes the supervisor lock, starts the VM bridge, checks held capacity, builds the tool server and runner dependencies, registers DBOS workflows, launches, runs the recheck and sweep loops, and shuts down in a `finally`.

Both files changed often in the three months to 2026-12-22: `session-worker-main.ts` 51 commits, and the runner 55 (40 as `session-runner.ts` before its rename to `session-runner.service.ts`, 15 since).
The [guidelines](../../../CODE_GUIDELINES.md#separate-declarations-and-responsibilities) ask to split functions that hold several unrelated stages at meaningful boundaries while keeping the order visible.

The outcome: `runSessionTurn` reads as a short sequence of named steps with one explicit turn-progress value passed between them, and `main` reads as an ordered list of named startup phases taking one typed configuration that a pure function parses from the environment. Behaviour does not change.

## Change identity and linked items

- Canonical change name: `bi-080-split-session-turn-and-worker-start`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-031-explicit-agent-turn-state`](../bi-031-explicit-agent-turn-state/) (BI-031) PR-E creates `session/turn-settlement.ts` (`classifyTurnEnd`, `settlementPath`, `turnRetention`, `retainTurn`) out of this function's settlement, and PR-D changes the refused-write path through the runner. This change starts after both and builds on that module rather than repeating it.
  - [`bi-054-read-config-at-the-edges`](../bi-054-read-config-at-the-edges/) (BI-054, a brief) moves `process.env` reads out of non-entry files. `main` is an entry point, so its reads are allowed there; this change only gathers them into one parse. BI-054's scope does not cover that, so it is not folded in; the two touch different files except where `main` passes `process.env` to helpers (`devConfig`, `processingConfig`, `nativeAgentHost`, `configuredImageOperations`), which take it as an argument and stay as they are.
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) lets the synthetic bridge route run `/7`, which changes the claim's refusal of a synthetic `/7` attempt on the bridge (`session-runner.service.ts`, line 914 today) and the synthetic route check in `main` (`session-worker-main.ts`, lines 190–197); [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) (BI-011) PR-G removes the `/6` opening branches in the runner.
  - [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) (in progress) changes publication hints in the runner; [`bi-072-notify-sessions-of-overrides`](../bi-072-notify-sessions-of-overrides/) PR-G may change what settlement keeps pending; [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) changes how lots stay in running sessions.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/), [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/), [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/).

## Current behavior and evidence

- **Claim** (876–1055): a transaction that checks the supervisor fence first, reads the session and its lot group, checks the retained command's account binding, applies the claim gate and Match holds, and claims a slot; the caller waits up to `SLOT_WAIT_LIMIT_MS` for a slot, then returns `cancelled`, `idle`, `archived`, `paused` or `waiting` outcomes or a claimed turn.
- **Send gate and drive** (about 1230–1340): `openingChanged`, `holds` and `sendGate` decide again at the send, under the batch's capture lock, the attempt's row and Match, whether the turn may go; then the profile's driver runs (`deps.drivers` or `builtInDriver`). `TODO(#516)` sits here.
- **Turn end and settlement** (about 1340–1571): the `catch` classifies unstarted, startup-timeout and Research-reap-pending ends; the turn's controls are torn down; `settle` runs in `retryFenceRefusal`; raw output is stored after settlement. BI-031 PR-E moves the classification and retention decision into `turn-settlement.ts`.
- **Worker start** (`main`, 181–661): environment reads at lines 184, 198, 200, 206, 225, 229 and 342 among others, `vmBridgeConfiguration(process.env, …)`, then pools, lock, bridge, held capacity, tool server, DBOS workflows and queue, client, loops, and shutdown.
- **Tests pinning behaviour:** `session-runner.service.send-gate`, `.raw-output` and `.unknown-input` integration tests, `startup-timeouts`, `examine-lead`, `session-continuation` and `slots.service` integration tests, `sessions.service.functional.test.ts`, `src/agents/session-failures`, `supervisor-fence.service`, `held-capacity.service` integration tests, `stale-slots`, `step-instructions` and `concurrent-relay-turns` functional tests, BI-031's settlement path tests, and `tests/agents/session-worker.functional.test.ts` (the entry point's registered test) with `session-worker-main.media-removal.functional.test.ts`.
  `session-runner.service.ts` is on the unit-test gap list; `session-worker-main.ts` is a registered entry point.

## Scope and non-goals

In scope:

- `runSessionTurn` as a sequence of named steps in `agents/session/turn/`: claim, prepare the turn's controls, send gate, drive, and settle (calling BI-031's `turn-settlement.ts`), with a named `TurnProgress` value carrying what the driver reports.
- `readSessionWorkerConfig(env)`: a pure function returning the worker's typed configuration (every value `main` reads from the environment today, with today's defaults and refusals), with a unit test.
- `main` as ordered phases (`openWorkerPools`, `takeSupervisorLock`, `startBridge`, `recoverHeldCapacity`, `buildRunnerDependencies`, `registerSessionWorkflows`, `runWorkerLoops`, `shutdownWorker`), each taking explicit arguments.
- Update `intake-server/src/agents/ARCHITECTURE.md` (it names the state machine in `session/session-runner.service.ts`), `agents/session/README.md`, `agents/worker.md` and `docs/tech-debt.md` item 2 where they name moved code.

Non-goals:

- Any behaviour change: claim order, lock order, fence checks, publication order, settlement states, raw-output timing and startup order stay.
- Settlement's classification and retention (BI-031 PR-E), and the refused-write fix (BI-031 PR-D).
- Moving `process.env` reads out of non-entry files (BI-054) or changing any setting's name or default.

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                               | Goal fit and strengths                                                                    | Limitations, risks and total adoption cost                                         | Primary evidence and date checked                                              | Unknowns / proof of fit                          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------ |
| Named steps over BI-031's settlement module (recommended) | Reuses BI-031's classification; each step testable; order stays visible in the caller    | Waits for BI-031 PR-D and PR-E                                                    | `bi-031-explicit-agent-turn-state/design.md` and `tasks.md` tasks 5–7, 2026-12-22 | The final shape of `turn-settlement.ts`         |
| A state-machine or workflow library for the turn          | Explicit transitions                                                                      | DBOS already delivers the command; a second engine would hide the order the guidelines ask to show | `intake-server/CODE_GUIDELINES.md` "Make decisions and effects visible"      | Not applicable                                   |
| A config library (schema-validated env) for the worker    | Typed parsing                                                                             | The repo parses config in `config.ts` helpers with explicit refusals; one more vocabulary | `processingConfig`, `devConfig` in the current source                          | Not applicable                                   |

No external package is recommended.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** `agents/session/session-runner.service.ts`, new files in `agents/session/turn/`, `agents/session/session-worker-main.ts` and a new `agents/session/worker-config.ts`.
- **Docs:** as listed in scope.
- **State:** none persisted; the design lists the turn's in-memory values and their new owner.
- **Ordering:** after BI-077; the turn part also after BI-031 PR-D and PR-E.

## Open decisions and assumptions

- **Assumption:** BI-031 PR-E lands as its design describes. If it changes shape, task 2 adapts to whatever module it delivers and records the departure.
- **Decided (Mitch, 2026-12-22):** priority Medium.
