# Change proposal

## Problem and intended outcome

Two functions in the session worker hold several stages each (measured on `main` at `765e9c8a`, 2026-12-22):

- **`runSessionTurn`** in `intake-server/src/agents/session/session-runner.service.ts` runs from line 869 to 1571, about 700 lines.
  - Its inline `claim` closure (876–1055) and the bounded slot wait after it (1056–1075) decide whether a turn runs at all.
  - Everything after that builds the turn, drives it, classifies how it ended and settles it. Those stages share `let` bindings, listeners and the turn's abort controller.
- **`main`** in `session-worker-main.ts` runs from line 181 to 661, about 480 lines, with 14 `process.env` reads.
  - Its first block (183–200) parses and checks configuration before any resource opens.
  - Pools, the supervisor lock, the bridge, DBOS workflows, the recheck loop and shutdown then share one set of `let` bindings and a single `drivingTurns()` tracker.

In the three months to 2026-12-22, `session-worker-main.ts` had 51 commits and the runner 55 (40 as `session-runner.ts` before its rename, 15 since).

The outcome is deliberately narrow, after review round 1 showed the wider split could not keep behaviour:

- The claim becomes a named step: a claim transaction plus a bounded wait, each with explicit inputs and a typed outcome.
- `main`'s first block becomes a pure `readSessionWorkerConfig(env)` with unit tests for its refusals.

The rest of `runSessionTurn` is left to [`bi-031-explicit-agent-turn-state`](../bi-031-explicit-agent-turn-state/), whose design already separates one-time classification from transaction-dependent settlement. The rest of `main` stays as it is (design, "Dropped extractions"). Behaviour does not change.

## Change identity and linked items

- Canonical change name: `bi-080-split-session-turn-and-worker-start`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - **BI-031** owns the turn's end: classifying it before teardown, freezing the diagnostic across fence retries, and the settlement module from its PR-E. This change does not touch that code.
  - [`bi-054-read-config-at-the-edges`](../bi-054-read-config-at-the-edges/) (BI-054, a brief) moves `process.env` reads out of non-entry files. `main` is an entry point and may read the environment. `readSessionWorkerConfig` takes `env` as an argument and is called only from `main`.
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077):
    - Its bridge PR turns the claim's blanket `waiting` for a synthetic `/7` input on a bridge worker into a route comparison (`session-runner.service.ts`, line 914 today).
    - Its cutover PR changes `main`'s host-key predicate.
    - It keeps the startup check that the pairing matches the synthetic route (lines 190–197).
  - [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) (BI-011) PR-G removes `/6` branches in the runner.
  - [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/) moves `evidenceImageMode`, which `main` imports.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/), [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/).

## Current behavior and evidence

- **Claim** (876–1055) is a transaction that:
  - checks the supervisor fence first (`deps.fence`);
  - reads the session and its lot group;
  - checks the retained command's account binding (`config.actorId`, `targetId`, `targetContextId`);
  - applies the synthetic route check (`config.profileId`, `config.syntheticRoute`), the claim gate and Match holds;
  - claims a slot through `deps.turnCapacity`.

  It returns `'cancelled'`, `'waiting'`, `['idle', state]`, `'archived'`, `'paused'`, a claimed turn or nothing (no slot). It throws `session_not_queued`, `session_command_binding_invalid` and `agent_input_invalid`, and publishes events inside the transaction.
- **The bounded wait** (1056–1075) re-claims every `SLOT_WAIT_MS` until a slot is free, the worker `signal` aborts or `SLOT_WAIT_LIMIT_MS` passes. It returns `'queued'` in the last two cases. The caller maps the claim outcomes to its own returns.
- **Worker configuration** (183–200) runs these checks in order:
  - reads `INTAKE_AGENT_RECOVER_ONLY`;
  - parses `processingConfig(devConfig(env), env)` and refuses a missing channel secret;
  - reads `vmBridgeConfiguration(env, profileId)` and refuses a synthetic profile whose bridge setting disagrees with its route;
  - parses the scheduler URL, the native agent host and the agent database URL.

  `rawOutputEvents.enable()` runs first, at 182. The first pool opens at 204.
- **Tests pinning behaviour:**
  - integration tests: `session-runner.service.send-gate`, `session-continuation`, `examine-lead`, `slots.service`, `src/agents/supervisor-fence.service` and `startup-timeouts`;
  - `tests/agents/session-worker.functional.test.ts`, the entry point's registered test.

  `session-runner.service.ts` is on the unit-test gap list.

## Scope and non-goals

In scope:

- `agents/session/turn/turn-claim.ts` with `claimSessionTurn(deps, attemptId)`, the claim transaction moved verbatim, and `awaitSessionTurn(deps, attemptId, signal)`, the bounded wait, which returns the same union `runSessionTurn` maps today.
- `agents/session/worker-config.ts` with `readSessionWorkerConfig(env)`, lines 184–200 moved verbatim and returning `{ recoverOnly, config, vmBridge, schedulerUrl, host, agentDatabaseUrl }`.
- Colocated unit tests for both, and the tech-debt entry.

Non-goals:

- Any behaviour change.
- Splitting the rest of `runSessionTurn`: drive, classification, teardown, settlement and raw-output hand-off. BI-031 owns that.
- Splitting `main`'s later phases or moving environment reads made after the first pool opens.

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Extract the claim and the first config block (recommended) | Two self-contained stages with explicit inputs and typed outcomes; unit-testable | Leaves most of both functions in place | The code at `765e9c8a`; review round 1 findings 5–8, 2026-12-22 | None |
| Named steps for the whole turn and named startup phases | Shorter functions | Round 1 showed the steps share mutable state, listeners and a tracker whose order and lifetime a split would change | Findings 5–8 | Rejected |
| A state-machine or workflow library | Explicit transitions | DBOS already delivers the command; a second engine would hide the order | `intake-server/CODE_GUIDELINES.md` "Make decisions and effects visible" | Not applicable |

No external package is recommended.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** `session-runner.service.ts`, a new `turn/turn-claim.ts`, `session-worker-main.ts` and a new `worker-config.ts`.
- **Docs:** no current doc names the claim closure or the config block; `docs/tech-debt.md`'s "Most-changed large files" entry is updated to say what was split and what BI-031 owns.
- **State:** none persisted.
- **Ordering:** the claim PR waits for BI-077's bridge PR; the config PR waits for BI-077's cutover PR.

## Open decisions and assumptions

- **Decided (Mitch, 2026-12-22):** priority Medium.
- **Assumption:** BI-031 PR-E lands as designed. This change does not depend on it, because it stops at the claim.
