# Change proposal

## Problem and intended outcome

An agent turn's lifecycle is spread across flags, timers and call sites that have to agree with each other. Recent fixes in these files took many review rounds, mostly over the order of events: the out-of-memory fix (#322) took ten, its timer follow-up (#332) four, and the synthetic lead's Review-edit fix (#334) fifteen. Relay, admission and capacity failures were found by running real batches, not by any automated test. Each new edge case is a potential race that reviewers have to find by reading.

The intended outcome, whose remaining technical debt is [#1179](https://github.com/MitchReyno/InvenTree-Importer/issues/1179):

- `AgentChild` has an explicit lifecycle state with one transition function, so the order of exit, close, output, input and timer events is decided in one place and can be tested without processes or real timers.
- The synthetic lead's persisted state has one transition function in place of its interdependent flags and hand-placed checkpoint writes, and its read, record, form and publish phases are separate named steps.
- The session runner decides in one place what a settled turn retains, for every way a turn can end.
- An operator message refused by an exiting CLI no longer discards the output the CLI completed before it exited. This is the one behaviour change, and it closes a limitation the memory-exhaustion change recorded.
- The opt-in real-VM smoke suite covers the scenarios that failed in real batches: relay capacity, admission timeouts and concurrent cancellation.

## Change identity and linked items

Change name: `bi-031-explicit-agent-turn-state`. Branches use a bundle suffix, for example `refactor/bi-031-explicit-agent-turn-state-child`; subjects follow `refactor(bi-031-explicit-agent-turn-state): …`.

Linked item: [BI-031](.openspec.yaml), planned here.

Related items:

- [BI-029](https://github.com/MitchReyno/InvenTree-Importer/pull/329) (`bi-029-capture-agent-raw-output`) added a recorder to `AgentChild` (its PR-A, [#362](https://github.com/MitchReyno/InvenTree-Importer/pull/362)) and stores a record of a settled turn (its PR-B, [#538](https://github.com/MitchReyno/InvenTree-Importer/pull/538)). Since [#629](https://github.com/MitchReyno/InvenTree-Importer/pull/629) that record is stored by a separate writer after settlement commits, not inside settlement. Two slices of this change follow it; see [Impact and dependencies](#impact-and-dependencies).
- BI-032 (failure causes) keeps two related gaps; see [Scope and non-goals](#scope-and-non-goals).
- [BI-022](../archive/2026-12-13-bi-022-agent-stage-inputs-outputs/) (`bi-022-agent-stage-inputs-outputs`) changes the session claim at activation (PR-G2). This change stays independent of it; see [Open decisions and assumptions](#open-decisions-and-assumptions).

## Current behavior and evidence

**`AgentChild`** (`intake-server/src/agents/child/child.ts`) tracks its lifecycle in `failure`, `ended`, `exitSeen`, `killSent`, `exitedForMemory` and `memoryDrainDeadline`, plus the escalation and drain timers. Seven process and stream callbacks, `send()`, `next()` and `close()` each read and write those fields. The rules the memory-exhaustion change (archived `2026-12-06-report-agent-memory-exhaustion`) and #332 established are spread across them:

- The out-of-memory count is sampled at the CLI's own `exit`, not at `close`.
- After a memory exit, a read waits at most `MEMORY_EXIT_DRAIN_MS` (200 ms) against a `performance.now()` deadline; an early wake timer is re-armed; later output and error output are discarded.
- `killSent` is set before every `SIGKILL` the app sends (two places).
- A memory exit replaces only `agent_input_closed`, and `send()` rethrows an earlier failure.
- The Claude adapter starts no delivery poll once the CLI has exited.

The archived design records one limitation it left open: an operator write in flight when the kernel kills the CLI makes `AgentChild` record `agent_input_closed` from the stdin error, which discards the queued frames and all later output, and the adapter aborts the turn. A final frame still draining is lost. The same happens when the CLI exits normally just after a write starts: a turn whose result the CLI had written, but the adapter not yet read, is stored as a delivery failure and resumed.

`AgentChild` is also used by probes, logins and the model catalogue (`claude.ts`, `codex.ts`, `model-catalog/`, `shared-vm/codex-login.ts`); they must keep their behaviour.

**Synthetic lead** (`session/synthetic-lead/synthetic-lead.ts`, 1,566 lines since `synthetic-lead-removal-and-notes` merged in #349). `syntheticLeadTurn` reads the batch, records observations, forms lots, marks photos examined, handles Review's removal and revision notices and publishes identities in one function. Its checkpoint (`synthetic-lead.json`) holds observations whose state is spread over `lotId`, `unformed`, `published`, `operatorEdited`, `fromNote` and `null` entries, plus `pending`, `identityPublished`, `examined`, `items`, `itemTexts`, `itemFromNote`, `estimateSent`, `selectedFrom` and `proposalLots`. It is written by twelve hand-placed `checkpoint()` calls, most after a write lands, one when items are first read, one when an operator edit is first seen and one unconditionally once lots are formed. Loading it also upgrades older checkpoints: it fills missing maps and `examined`, turns an earlier `estimateFrom` into `estimateSent`, and drops counts the quantity contract refuses. The revision and a forgotten lot are changed in memory and saved by whichever checkpoint comes next. The fixture agent is used by the synthetic profile and by the real-VM smoke test.

**Session runner** (`session/session-runner.service.ts`, checked at `4a27d15f`). Failures are retained at three call sites: a pending reap, normal settlement and `interruptSessionState`. A fourth, the retired-profile refusal inside the claim, went with the retired profiles in [#1063](https://github.com/MitchReyno/InvenTree-Importer/pull/1063). How a driver error becomes a diagnostic and a next state is decided in the turn's `catch`, and whether that diagnostic is kept is decided again inside `settle`, for example dropping a startup timeout's diagnostic when the attempt is no longer live. Whether the turn's raw output is kept is a third decision: each return of `settle` carries its own `stores` flag, and the pending reap discards the capture by hand.

**Smoke suite** (`tooling/deployment/tests/dispatch/smoke.sh`). The default mode runs the sealed-session test and one synthetic session against a real paired guest. `INTAKE_TEST_VM_LIFECYCLE=controlled` runs one concurrent-cancellation test with two relays. Relay capacity, lane offers, the startup gate and the admission-timeout requeue are covered only by unit tests, a fake guest (`src/agents/concurrent-relay-turns.functional.test.ts`) and the relay's own tests (`tooling/tests/relay-turns.test.cjs`). The VM capacity constants (`turn-capacity.ts`) are estimates from container ceilings and have not been measured (archived `fit-vm-turns-to-capacity` notes).

## Scope and non-goals

Included:

- Characterization tests for `AgentChild`, the synthetic lead and each settlement path, before each refactor.
- The `AgentChild` lifecycle state and transition function, keeping every rule listed above and BI-029's recorder tap points.
- The synthetic lead's persisted-state transition function and phase functions, with the checkpoint file format unchanged.
- One settlement-path classification and one retention decision in the session runner, covering failure diagnostics and whether BI-029's raw-output record is kept. How that record is captured and stored does not change.
- The refused-write fix in `AgentChild`, as an option only the Claude session adapter turns on, with its spec delta.
- Relay capacity, admission and two cancellation scenarios in the opt-in smoke suite on a real paired VM, a hard deadline for the smoke script, and a manual memory measurement procedure.
- The turn's claim and slot wait, and the worker's first configuration block, each moved unchanged into its own module with unit tests, so a claim or a configuration error can be tested without driving a turn or starting the worker (task 9, approved by Mitch on 2026-12-23).
- Documentation: `agents/ARCHITECTURE.md`, `TESTING.md`, the deployment README and `.openspec.yaml`.

Not included:

- **Which of a turn's failures wins.** BI-032 decided error precedence in one place ([#512](https://github.com/MitchReyno/InvenTree-Importer/pull/512)). The refused-write fix keeps a refusal out of the delivery failure handler; a failed inbox poll still goes to it.
- **Journal recovery losing the failure cause.** Assigned to BI-032 ([#1180](https://github.com/MitchReyno/InvenTree-Importer/issues/1180)). It needs a journal format change across guest and coordinator versions.
- **The coordinator's turn lifecycle** (`runTurn`'s `dispatched` flag and its reap and journal probes). BI-029 PR-C changes the same code, and item 3 owns the outcome frame codec across the VM hops. The new smoke scenarios exercise it as it is.
- **The refused-write fix for other `AgentChild` users.** Only the Claude session adapter opts in. The Codex adapter doesn't read the out-of-memory count or guard its delivery on the CLI's exit, and probes, logins and catalogue reads keep reporting a refused write at once.
- **Synthetic lead behaviour.** The refactor keeps the lead's behaviour, including its open known issues (#393, #394, #396, #397, #410, #411 and #412), which stay with their own follow-ups. The stateful fake server is separate work, [#1196](https://github.com/MitchReyno/InvenTree-Importer/issues/1196).
- **Running the smoke suite in CI.** CI has no Lima VM or paired guest. CI runs the fast suite and, when a change selects the intake checks, the PG and process tiers (`.github/workflows/test.yml`); only the real-VM smoke modes stay opt-in and local.
- **Changing the VM capacity constants.** The measurement informs a later decision by the user.

Compatibility: no migration, contract, wire frame or guest protocol change. The checkpoint file keeps its shape, so a session's checkpoint written before the change is read the same way after it, and after a rollback.

## Reuse and dependency assessment

The repository has no state-machine library (`intake-server/package.json`, root `package.json`). Each machine is small: `AgentChild` has three sub-states, a failure and two flags, and about a dozen events; the lead's checkpoint has about fifteen kinds of change.

| Option and relevant version                                                                                           | Goal fit and strengths                                                                                                                                                                                        | Limitations, risks and total adoption cost                                                                                                                                                                                                                                                                                                                                                                           | Primary evidence and date checked                                                                                                         | Unknowns / proof of fit                                                                              |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| XState 5.33.5 (MIT, no runtime dependencies)                                                                          | Typed machines, actors, visual inspection; delayed transitions; a mature, maintained project                                                                                                                  | Its delayed transitions are timer events, which is the early-firing problem #332 fixed; the drain rule must compare `performance.now()` with a deadline at every output event, so the machine would still need guards on an injected clock. Process and stream callbacks, the synchronous `killSent`-before-`SIGKILL` ordering and per-line framing stay in our code. A new dependency and concepts for two machines | `npm view xstate` on 2026-12-07 (version 5.33.5, licence MIT, no dependencies); [XState v5 documentation](https://stately.ai/docs/xstate) | Whether its actor clock could replace every timer was not prototyped; not needed if rejected         |
| Extend the current classes in place                                                                                   | No new structure                                                                                                                                                                                              | Leaves the flags and hand-placed writes that caused the review rounds                                                                                                                                                                                                                                                                                                                                                | Current code                                                                                                                              | None                                                                                                 |
| Custom: a discriminated-union state, one pure transition function returning effects, a thin interpreter (recommended) | Total over state and event, testable without processes or timers, uses the existing exhaustive-`switch` lint rule (`tooling/eslint/typed-rules.mjs`); the clock and the out-of-memory sample are event inputs | Our code to maintain; the transition table must be reviewed for totality                                                                                                                                                                                                                                                                                                                                             | `CODE_GUIDELINES.md` ("Separate parsing, validation and decisions from … effects"; the exhaustive-switch rule)                            | The transition tests must reproduce every ordering the process-level tests cover; task 4 checks this |

Recommendation: the custom transition functions. The decisions that went wrong were about time and order, which a library would leave to guards we write anyway; a pure function with the clock as an input makes those orderings testable directly. The smoke scenarios reuse the existing controlled runner targets, relay and fixtures, and need no new tool.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: "Memory exhaustion is its own failure" now reads the output a dying CLI completed when an operator write fails first, and a new requirement covers an in-turn message refused by an exiting CLI. Everything else in this change preserves behaviour and adds no requirement.

## Impact and dependencies

- **Intake server:** `agents/child/child.ts` and a new lifecycle module; `session/session-adapters.ts` (Claude adapter, refused write only); `session/synthetic-lead/synthetic-lead.ts` and a new checkpoint module; `session/session-runner.service.ts` and a new settlement module. Tests sit beside their subjects, as [the placement rules](../../../intake-server/TESTING.md#layout-and-scripts) say.
- **Deployment tooling:** `tooling/deployment/tests/dispatch/smoke.sh`, the controlled fixtures `tests/fixtures/vm-lifecycle-worker.mjs` and `session-agent.cjs`, new process tests gated on the smoke environment, and the deployment README.
- **BI-029 order:** BI-029 PR-A had to merge before the `AgentChild` refactor, and BI-029 PR-B before the settlement refactor. Both have merged. The [design](design.md#bi-029-first-for-the-two-slices-it-touches) explains why.
- **Task 9:** moves code from `session/session-runner.service.ts` to `session/turn/turn-claim.service.ts` and from `session/session-worker-main.ts` to `session/worker-config.ts`. It waits for PR-E. The host profile and bridge retirement PRs of [`bi-077-move-agent-profiles-to-stage-inputs`](../archive/2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/), which changed the same code, have merged ([#1164](https://github.com/MitchReyno/InvenTree-Importer/pull/1164), [#1289](https://github.com/MitchReyno/InvenTree-Importer/pull/1289)).
- **Coordinated work:** BI-028 (`bi-028-push-agent-activity-live`) changed publication hints in `session-runner.service.ts`, and BI-022 PR-G2 the claim; both are in `main`. The settlement refactor keeps publication order and does not touch the claim. Fixes for the lead's open known issues will change `synthetic-lead.ts`; whichever lands second rebases.

## Open decisions and assumptions

- **Order against the synthetic lead follow-ups.** Settled: `synthetic-lead-removal-and-notes` merged first (#349), so PR-A characterizes and refactors the lead as it left it, including its removal, Undo and note-correction state.
- **BI-022 sealing.** Settled: BI-022 is archived, and the claim no longer retains a retired-profile diagnostic, so nothing here depends on where settings are sealed.
- **A controlled memory-kill scenario.** Exercising the kernel's out-of-memory kill on the real VM needs a fake Claude CLI that exceeds the tool worker's memory limit on the subscription route; the `controlled-provider` fake CLI this change uses doesn't. Recommendation: leave it out; the manual sampler gives sizing evidence only, not kill coverage, and the gap is recorded as #421. Needs the user if wanted.
- **Priority.** BI-031 is filed under Maintenance, High, beside BI-030. Assumption.
- **Known issues.** Left open by this change: #420 (a refused write loses a finished turn today; this change fixes Claude only) and #421 (no real-VM memory-kill coverage). Overlapping register entries: #390 (an intermittent hang in `child.functional.test.ts`, which PR-B and PR-C run in their Linux loops); #391 (an intermittent failure in `session-adapters.effort.functional.test.ts`, a task 4 check); and the lead's #386, #387, #388, #393, #394, #396, #397 and #398 to #401 and #410 to #412, whose behaviour PR-A preserves. The scope and bar for review are in [notes](notes.md).
- **Smoke scenarios use controlled workers and fake CLIs.** They prove control flow on the real VM, relay, containers and transport, not provider behaviour or memory pressure. Assumption, stated in the design's limits.
