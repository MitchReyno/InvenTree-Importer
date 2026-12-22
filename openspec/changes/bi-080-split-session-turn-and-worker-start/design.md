# Design assessment

## Context and grounding

The [proposal](proposal.md) describes the two stages extracted. The guarantees they keep come from the [agent runtime](../../../intake-server/src/agents/ARCHITECTURE.md):

- the claim's [fence](../../../intake-server/src/agents/ARCHITECTURE.md#fenced-writes) is its first statement;
- lock order is capture, job and attempt, then the session row;
- startup refuses a bad configuration before it opens anything.

## Goals and constraints

- `runSessionTurn(deps, attemptId, signal)` and `main` keep their signatures, results, exit codes and stop records.
- Moved bodies are unchanged. Values they read from the enclosing function become explicit parameters.
- Every throw stays a throw, with the same error and message, at the same point.

## Decisions and alternatives

### Extractions

| Unit | File | Moved from | Called from |
| --- | --- | --- | --- |
| `claimSessionTurn(deps, attemptId)` | `agents/session/turn/turn-claim.ts` | The `claim` closure (876–1055), as one transaction | `awaitSessionTurn` |
| `awaitSessionTurn(deps, attemptId, signal)` | `agents/session/turn/turn-claim.ts` | The bounded wait (1056–1064) | `runSessionTurn`, at the same point; the outcome mapping (1066–1075) stays in `runSessionTurn` |
| `readSessionWorkerConfig(env)` | `agents/session/worker-config.ts` | `main` lines 184–200 | `main`, right after `rawOutputEvents.enable()`, before the first pool opens |

### Moved-code contracts

These were traced from the code at `765e9c8a`; each PR re-traces them first.

**A. Inputs and shared state.**

- **Claim.**
  - It reads `deps.pool`, `deps.config` (`actorId`, `targetId`, `targetContextId`, `profileId`, `syntheticRoute`), `deps.fence`, `deps.turnCapacity`, `deps.host` and `attemptId`, all passed through `deps`.
  - It writes rows and publishes events inside its own transaction.
  - It shares no mutable value with the rest of the turn.
  - Its result, the claimed turn (`current`), is the only value that crosses back.
- **Wait.** It reads the worker `signal` (the shutdown signal, not the turn's controller, which does not exist yet), the module clock, `SLOT_WAIT_MS` and `SLOT_WAIT_LIMIT_MS`.
- **Config.**
  - It reads only `env`.
  - It returns `recoverOnly`, `config`, `vmBridge`, `schedulerUrl`, `host` and `agentDatabaseUrl`, which `main` destructures into the same `const` names.
  - It touches none of `main`'s `let` bindings or the `drivingTurns()` tracker.

**B. Failure contract.**

- **Claim.** `session_not_queued`, `session_command_binding_invalid` and `NativeSessionError('agent_input_invalid')` keep propagating out of the transaction to `runSessionTurn`'s caller, as today. Its return values are unchanged.
- **Config.** `session_agent_configuration_required` (twice), and whatever `processingConfig`, `vmBridgeConfiguration`, `schedulerDatabaseUrl`, `nativeAgentHost` (`private_agent_state_required`) and `localDatabaseUrl` throw, keep propagating to `runEntrypoint`, in the same order and before any pool opens.

**C. Dependency direction.**

- `session-runner.service.ts` imports `turn/turn-claim.ts`, which imports repositories and services the claim already uses, never the runner.
- `session-worker-main.ts` imports `worker-config.ts`, which imports the config helpers. `vmBridgeConfiguration` moves from `session-worker-main.ts` (line 158) into `worker-config.ts`, its only caller.

**D. Order.**

- **Claim.** The claim and wait run first in `runSessionTurn`, as today, before the turn's controller, listeners or capture exist.
- **Config.** `readSessionWorkerConfig` runs where line 184 runs: after `rawOutputEvents.enable()` and before the first `database(...)` call at 204.
- **Later reads stay in place.** Reads made after resources open stay in `main`: the writer URL (206), the evidence image and delivery modes (225, 229) and the blob root (342). Moving them would change which failure happens first.

**E. Registries.**

- `gaps.txt` keeps `session-runner.service.ts`'s unit-test gap. The new files carry their own unit tests.
- `turn-claim.ts` runs SQL, so it owes integration coverage. Register it in `testedBy` with `session-runner.service.send-gate.integration.test.ts`, which reaches the claim.
- `clock-rule.json` lists `session-worker-main.ts` as an entry point. `worker-config.ts` reads no clock, so no entry changes. `turn-claim.ts` uses the injected module clock, as the claim does today.

### Dropped extractions

Review round 1 (findings 5 to 8) showed that the wider split would change behaviour. The following stay where they are:

- **Drive, classification, teardown and settlement.**
  - Classification has to run before the turn's controller is aborted (`session-runner.service.ts:1345–1419`). Settlement retries only the transaction-dependent part, and reap-pending has its own exit.
  - The raw-output discard listener outlives the stop listener until capture completes (`:1208`, `:1417`, `:1532–1552`).
  - The send gate aborts the turn's controller (`:1318`) and narrows `owedAtStart`.
  - BI-031's design already separates one-time classification from settlement. Its PR-E is the right place to reshape this code.
- **`main`'s later phases.**
  - The phases share one `drivingTurns()` tracker, registered by the command and retry workflows (`:494`, `:513`), read by the settled-turn recheck (`:565`) and awaited at shutdown (`:618–621`).
  - They also share `ownerLost`, and `rawOutputWriter` is assigned after the scheduler launches.
  - Passing that state through a resources object would rebuild the closure under another name without separating any responsibility.

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. Authority is unchanged: the fence check is still the claim transaction's first statement, and startup still refuses a bad configuration before opening anything.

## Verification strategy

Existing tests pin behaviour and run unchanged:

- Claim and wait: `session-runner.service.send-gate.integration.test.ts`, `session-continuation.integration.test.ts`, `examine-lead.integration.test.ts`, `slots.service.integration.test.ts`, `src/agents/supervisor-fence.service.integration.test.ts`, `startup-timeouts.integration.test.ts`.
- Worker start: `tests/agents/session-worker.functional.test.ts`.

New tests:

- `worker-config.test.ts`: a hand-written table of environments and the configuration or refusal expected. It covers each refusal beside a valid control, including a missing channel secret, a synthetic route that disagrees with the bridge setting, and a relative state root.
- `turn-claim.test.ts`: the wait's outcomes with the manual clock and a fake claim (slot found, worker shutdown, limit passed).

Locally each PR runs:

- the fast suite and typecheck;
- `pnpm lint:readability`, `pnpm format:check` and `pnpm test:obligations`;
- the files above through `pnpm db:intake test:files`.

Full tiers run in CI.

Core flows touched: none in behaviour. Their flow tests are the evidence:

- `processing-start`: `src/processing/routes.start.integration.test.ts`, `tests/agents/session-worker.functional.test.ts`.
- `agent-cancel-recover`: `src/agents/session/sessions.service.functional.test.ts`, `src/agents/stale-slots.functional.test.ts`.

## Migration, rollout and recovery

No migration, setting change or deployment step. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.**
  - The claim PR waits for BI-077's bridge PR, which edits the claim's synthetic route check.
  - The config PR waits for BI-077's cutover PR, which edits `main`'s host-key predicate. It also coordinates with BI-079's PR-A, which moves the `evidenceImageMode` import; whichever lands second rebases.
  - BI-011 PR-G and BI-072 may edit the claim; whichever lands second rebases.
- **Decided (Mitch, 2026-12-22):** priority Medium.
