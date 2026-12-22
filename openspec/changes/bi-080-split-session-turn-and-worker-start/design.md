# Design assessment

## Context and grounding

The [proposal](proposal.md) gives the two functions' stages. The guarantees they keep are in the [agent runtime](../../../intake-server/src/agents/ARCHITECTURE.md): the lock order (capture, job and attempt, session row), the claim's [fence](../../../intake-server/src/agents/ARCHITECTURE.md#fenced-writes), the [held-capacity](../../../intake-server/src/agents/ARCHITECTURE.md#held-capacity-at-startup) check before the worker takes turns, and settlement only once the child is confirmed gone.
The [intake guidelines](../../../intake-server/CODE_GUIDELINES.md#make-decisions-and-effects-visible) ask that transactions show ordered steps with named results and that this order not be hidden in callbacks or retry helpers.

Nontrivial: the turn's stages share mutable values, and the worker's startup order is itself a safety property (lock before held-capacity check before DBOS launch).

## Goals and constraints

- `runSessionTurn(deps, attemptId, signal)` keeps its signature and result; `main` keeps its process behaviour, its stop records (`runEntrypoint`) and its exit codes.
- Every transaction keeps its statements and their order. The fence check stays the first statement of the claim and settlement transactions.
- The caller of each step shows the order: `runSessionTurn` and `main` read top to bottom as the sequence of steps, each step's result named.
- No step hides state in a closure: values that cross steps travel in named objects passed as arguments.

## Decisions and alternatives

### The turn's steps

New files in `agents/session/turn/` (which already holds `turn-error.ts` and `turn-runtime.ts`):

| Step                 | File                  | Input → result                                                                                                                                           |
| -------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claim                | `turn-claim.ts`       | `(deps, attemptId)` → `ClaimedTurn` or a `ClaimOutcome` (`cancelled`, `idle`, `archived`, `paused`, `waiting`, `queued` after the bounded slot wait)     |
| Controls             | `turn-controls.ts`    | `(deps, claimed, signal)` → `TurnControls`: the abort controller, deadline, attempt watch and raw-output capture, with one `teardown()` run on every exit |
| Send gate            | `turn-send-gate.ts`   | `(deps, claimed, progress)` → the `sendGate`, `openingChanged` and `holds` decisions, re-deciding the send under locks                                    |
| Drive                | `turn-drive.ts`       | `(deps, claimed, controls, progress)` → `TurnEnd`: `finished` or the caught error with the unstarted, startup-timeout and reap-pending marks               |
| Settle               | `turn-settle.ts`      | `(deps, claimed, progress, turnEnd)` → the settled state, using BI-031's `classifyTurnEnd` and `retainTurn` inside `retryFenceRefusal`, then the raw-output hand-off |

`runSessionTurn` becomes: claim; return early on an outcome; create controls; drive (which calls the send gate before the driver sends); tear down controls; settle; return the state. Each step's body moves verbatim from today's function (as in [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/design.md#move-code-verbatim-pass-state-explicitly)), so review can use `git diff --color-moved` and the written-lines rule counts the bodies as moved.

### One named value for what the turn learns

The `let` bindings that the driver's callbacks write and settlement reads become one `TurnProgress` object created after the claim and passed to drive and settle:

| Field                | Meaning                                                                 | Set by                                          | Read by                        |
| -------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------ |
| `owedAtStart`        | Continuation modes this turn owes, read in the claim                    | Claim; drive when a group's lot leaves          | Settle                         |
| `delivered`          | Highest inbox sequence offered                                          | Drive (lazily, inside error handling)           | Settle                         |
| `accepted`           | Highest sequence the CLI accepted                                       | Driver context callbacks                        | Settle (acknowledged on success) |
| `groupDelivery`      | A lot group's deliveries by lineage                                     | Driver context callbacks                        | Settle                         |
| `diagnostic`, `diagnosticStage` | The failure built once before settlement                     | `captureFailure` in drive                       | Settle, every fence-retry replay |
| `providerSessionId`, `cliVersion`, `actualModel` | What the provider reported                   | Driver context callbacks                        | Settle                         |
| `expired`            | The turn deadline fired                                                 | Controls' deadline timer                        | Drive's classification         |

These values are in memory for one turn only; nothing new is persisted, so no persisted-field lifecycle table applies. The table records the owner and readers so the move can be checked against them.

### The worker's configuration and phases

`agents/session/worker-config.ts` exports `readSessionWorkerConfig(env)`: every value `main` reads from `env` today (recover-only mode, the scheduler, agent and writer database URLs, the VM pair and port through `vmBridgeConfiguration`, evidence image and delivery modes, the blob root), with today's defaults and refusals, returning a typed `SessionWorkerConfig`. `main` calls it once and passes the result on. Helpers that take `process.env` as an argument today keep doing so.

`main` then calls, in today's order: `openWorkerPools(config)`, `takeSupervisorLock(pools, config)`, `startBridge(config, …)`, `recoverHeldCapacity(…)`, `buildRunnerDependencies(…)`, `registerSessionWorkflows(deps, shutdown)`, `launchScheduler(…)`, `runWorkerLoops(…)`, and in `finally` `shutdownWorker(…)`. The `let` values `finally` needs (`bridge`, `scheduler`, `launched`, the recheck promise) become one `WorkerResources` object the phases fill and `shutdownWorker` reads.

### Alternatives

- **An explicit turn state machine** (one transition function, as BI-031 does for `AgentChild`). Rejected here: the turn's stages run once each in a fixed order; a sequence of named steps states that more plainly. BI-031 already owns the transition-function work where events arrive in any order.
- **Leave the claim inline and split only drive and settle.** Rejected: the claim is the largest single stage, and Match holds and lot groups have each added to it.

## State, authority and failure behavior

No persisted state is added or changed. Authority is unchanged: the claim and settlement check the supervisor fence first; a cancelled or superseded attempt is never revived; a slot is released only once the child is confirmed gone. Failure handling is unchanged: settlement's classification is BI-031's, the fence-retry replays one diagnostic, and an exception in settlement still discards raw output before rethrowing.

Startup order is a safety property and stays as today: the supervisor lock, then held-capacity recovery, then DBOS launch, so a recovered turn is never admitted before its slot is decided.

## Verification strategy

Existing tests pin behaviour and run unchanged:

- Claim and send gate: `session-runner.service.send-gate.integration.test.ts`, `session-continuation.integration.test.ts`, `examine-lead.integration.test.ts`, `slots.service.integration.test.ts`, `src/agents/supervisor-fence.service.integration.test.ts`.
- Drive and settlement: `startup-timeouts.integration.test.ts`, `session-runner.service.raw-output.integration.test.ts`, `session-runner.service.unknown-input.integration.test.ts`, `src/agents/session-failures.integration.test.ts`, BI-031's settlement path tests, `sessions.service.functional.test.ts`, `src/agents/concurrent-relay-turns.functional.test.ts`.
- Worker start: `tests/agents/session-worker.functional.test.ts`, `session-worker-main.media-removal.functional.test.ts`, `src/agents/stale-slots.functional.test.ts`, `src/agents/step-instructions.functional.test.ts`, `src/agents/held-capacity.service.integration.test.ts`.

New tests:

- `worker-config.test.ts`: a table of environments with the configuration or refusal expected, written by hand, including each default, the recover-only switch, an invalid port and a missing pair, each refusal beside a valid control.
- Unit tests for each turn step's pure parts with fakes for the pool: the claim outcome mapping, the controls' teardown on each exit path (fake timers through the installed manual clock), and `TurnEnd` classification inputs. These fill `session-runner.service.ts`'s unit-test gap together with BI-031's pure tests.

Locally each PR runs the fast suite, typecheck, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations` and the integration and functional files above for the steps it moves, with `pnpm db:intake test:files`. Full tiers run in CI.

Core flows touched: none in behaviour; their flow tests are the evidence, unchanged:

- `processing-start`: `src/processing/routes.start.integration.test.ts`, `tests/agents/session-worker.functional.test.ts`.
- `agent-turn`: `src/agents/concurrent-relay-turns.functional.test.ts`, `tests/agents/shared-vm.functional.test.ts`.
- `agent-cancel-recover`: `src/agents/session/sessions.service.functional.test.ts`, `src/agents/stale-slots.functional.test.ts`.
- `agent-question-answer`: `src/agents/session/sessions.service.functional.test.ts`, `tests/agents/session-worker.functional.test.ts`.

## Migration, rollout and recovery

No migration, setting change or deployment step. A worker built from this change starts and settles as before, so builds may be swapped one for the other; rollback is reverting the PR. The [fence](../../../intake-server/src/agents/ARCHITECTURE.md#fenced-writes) rule that builds are never mixed for one actor is unaffected because no fenced write changes.

## Risks and open decisions

- **Ordering.** BI-031 PR-D (refused write) and PR-E (settlement module) edit the same function; this change starts after both merge. BI-028's publication-hint changes and `revalidate-stale-lots-in-session`'s and BI-072's claim and settlement edits: whichever lands second rebases, and if one is being implemented when this starts, let it merge first. BI-077 changes the claim's synthetic `/7` refusal and the synthetic route check in `main`, so both PRs wait for it.
- **Moved closures capture different values.** A step that used to read a `let` at call time could read a stale copy once passed as an argument. `TurnProgress` is one shared object, never copied; review checks each field's readers against the table.
- **Listener cleanup on every exit.** `teardown()` must run on the early returns and on a throw in settlement, as the current code removes `stopTurn` and `discardRawOutput`. A unit test covers each exit.
- **Decided (Mitch, 2026-12-22):** priority Medium.
