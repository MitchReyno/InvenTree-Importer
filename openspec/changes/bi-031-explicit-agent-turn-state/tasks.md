# Implementation and delivery tasks

## Plan context

- Change: `bi-031-explicit-agent-turn-state`, delivering [BI-031](.openspec.yaml) and the technical debt in [#1179](https://github.com/MitchReyno/InvenTree-Importer/issues/1179) (what a settled turn keeps, PR-E) and part of [#1192](https://github.com/MitchReyno/InvenTree-Importer/issues/1192) (task 9).
- Plan: [proposal](proposal.md), [design](design.md), and the [`processing-agent-sessions` delta](specs/processing-agent-sessions/spec.md) for the one behaviour change (task 5). The reuse recommendation is custom transition functions with no new dependency.
- Every branch and commit or PR subject contains `bi-031-explicit-agent-turn-state`.
- Before writing, changing or reviewing code, read `AGENTS.md`, `CODE_GUIDELINES.md` and `intake-server/CODE_GUIDELINES.md` in the same session, and `intake-server/TESTING.md` for test work. Name them in any delegated brief.
- Long test runs get a hard maximum runtime and a stall watchdog; run each suite once, save its output to a file and read that.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work; do not defer it to a later bookkeeping commit. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs; record them only afterward, before committing their evidence updates.

Within a PR that holds both a characterization task and its refactor, the characterization commit comes first, and the PR description shows its tests passing on that commit before the refactor.

## Task map and dependencies

| Task                                                   | Type             | Prerequisites                                                       | Acceptance                                           |
| ------------------------------------------------------ | ---------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| 1. Characterize the synthetic lead                     | Test only        | None                                                                | Design, "Synthetic lead" verification                |
| 2. One transition function for the lead's state        | Refactor         | Task 1                                                              | Design, "Synthetic lead: one transition function…"   |
| 3. Characterize the `AgentChild` lifecycle             | Test only        | None                                                                | Design, "`AgentChild` characterization"              |
| 4. `AgentChild` lifecycle machine                      | Refactor         | Task 3; BI-029 PR-A merged                                          | Design, "`AgentChild`: sub-states…" and "Invariants" |
| 5. Keep a turn's output when the CLI refuses a message | Behaviour        | Task 4                                                              | Spec delta, all scenarios                            |
| 6. Characterize every settlement path                  | Test only        | BI-029 PR-B merged                                                  | Design, "Settlement today"                           |
| 7. One retention decision for settled turns            | Refactor         | Task 6                                                              | Design, "Settlement: BI-029's path list…"            |
| 8. Real-VM smoke scenarios and memory sampler          | Test and tooling | None                                                                | Design, "Smoke scenarios on the real VM"             |
| 9. The claim and the worker's configuration            | Refactor         | PR-E merged; BI-077's host profile and bridge retirement PRs merged | Task 9 below                                         |

Tasks 1, 3 and 8 can start at once. Task 9 comes from the cancelled `bi-080-split-session-turn-and-worker-start` and was approved by Mitch on 2026-12-23; it does not gate any other task. Tasks 6 and 7 don't depend on tasks 3 to 5.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                     | Task/checklist coverage | Why this boundary is sensible                                                                                                           | Prerequisites and merge order                                                         | Base, branch and subject                                                                                                                                           | Verification and merge gates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The synthetic lead's persisted state has one transition function and its turn runs as four named steps, with unchanged behaviour and checkpoint format        | Tasks 1 and 2           | One module and its tests; the characterization is reviewed with the refactor it guards                                                  | None. `synthetic-lead-removal-and-notes` has merged (#349), so it builds on that code | `main` ← `refactor/bi-031-explicit-agent-turn-state-synthetic-lead`; `refactor(bi-031-explicit-agent-turn-state): give the synthetic lead one state transition`    | Fast suite, typecheck, readability lint, format check; PG and process tiers; tests passing on the characterization commit; independent exact-head review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| PR-B   | Process-level characterization tests for every `AgentChild` ordering, passing on today's code                                                                 | Task 3                  | Test-only, in a new file, so it can land before BI-029 PR-A and check it too                                                            | None. Before BI-029 PR-A if possible                                                  | `main` ← `test/bi-031-explicit-agent-turn-state-child-characterization`; `test(bi-031-explicit-agent-turn-state): characterize the agent child lifecycle`          | Fast suite; Linux `--init` runs table on the PR; review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| PR-C   | `AgentChild` driven by one pure transition function, all users unchanged, BI-029's taps kept                                                                  | Task 4                  | The core refactor alone, so review compares old and new behaviour without a behaviour change mixed in                                   | BI-029 PR-A merged; PR-B merged (internal order)                                      | `main` ← `refactor/bi-031-explicit-agent-turn-state-child`; `refactor(bi-031-explicit-agent-turn-state): drive the agent child from one transition function`       | Fast suite with PR-B's and BI-029's child tests unchanged, including its throwing-recorder and wrapper-start tests and its stderr test checking the retained stderr text with the read and refused byte counts; the record handed off only through the `RawOutputSink`, never on a failure value; the `{ command, capture_ms }` envelope, greeting and coordinator dispatch untouched; Linux `--init` runs; typecheck, lint, format; process tier; rebuilt runner image and a guest turn; review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                |
| PR-D   | A message the exiting CLI refuses no longer discards the turn's output, on host and guest; the spec delta stays in the change until sync                      | Task 5                  | The only behaviour change, reviewed against its spec scenarios                                                                          | PR-C merged (internal order)                                                          | `main` ← `fix/bi-031-explicit-agent-turn-state-refused-write`; `fix(bi-031-explicit-agent-turn-state): keep a turn's output when the CLI refuses a message`        | RED then GREEN transition, adapter and runner tests; PG test for the requeue; Linux `--init` runs; all tiers; rebuilt runner image and a guest-side refused-write check; review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| PR-E   | Every settlement path classified once, and one table deciding what each retains                                                                               | Tasks 6 and 7           | One decision and the tests that pin each path; reviewed with BI-029's storage in place                                                  | BI-029 PR-B merged. Independent of PR-B to PR-D                                       | `main` ← `refactor/bi-031-explicit-agent-turn-state-settlement`; `refactor(bi-031-explicit-agent-turn-state): decide what a settled turn retains in one place`     | PG and process tiers with every path test passing on the characterization commit and after; `classifyTurnEnd` stays pure, reading no sink and awaiting no capture; only `retainTurn` reads raw output, from the `RawOutputSink` after the runner's bounded post-classification wait, never from the error; BI-029's sink tests and its outcome-latch regressions pass unchanged: worker shutdown during a stalled finalization of a failed host turn settles `failed`, not `interrupted`, with no record (its task 2.2.15); a finalizer past its 500 ms budget leaves the outcome unchanged (2.2.11); and, once BI-029 PR-C has merged, a worker shutdown during each post-terminal trailer wait keeps the original `failed` result, and a valid trailer arriving after the result reached the runner and after `turnControl.abort()` is still stored (its task 4); fast suite, typecheck, lint, format; review; green CI |
| PR-F   | Capacity, admission and two cancellation modes on a real VM, each on its own runner image, a deadline and watchdog for the smoke script, and a memory sampler | Task 8                  | Tooling, fixtures and runner targets only, no production code; its evidence needs a VM, so it is reviewed apart from the code refactors | None                                                                                  | `main` ← `test/bi-031-explicit-agent-turn-state-vm-smoke`; `test(bi-031-explicit-agent-turn-state): run relay capacity, admission and cancellation on the real VM` | Each mode's run on a dedicated qualification VM on the PR; skipped-not-passed dry runs; `pnpm test:dev` and `lint:tooling`; the intake-server fast suite, typecheck and format check for the fixtures and process tests; review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| PR-G   | The claim as a named step and `readSessionWorkerConfig(env)` (task 9)                                                                                         | Task 9                  | Two small behaviour-preserving moves, kept apart from the settlement refactor                                                           | PR-E merged; BI-077's host profile and bridge retirement PRs merged                   | `main` ← `refactor/bi-031-explicit-agent-turn-state-claim`; `refactor(bi-031-explicit-agent-turn-state): claim a session turn in its own step`                     | Fast suite, typecheck, readability lint, format check, `pnpm test:obligations`; the claim's integration files and the session worker's functional suite (`src/agents/session/session-worker-main.functional.test.ts` once BI-077's bridge retirement PR has moved it) locally; review; green CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## 1. Characterize the synthetic lead

- PR delivery: PR-A.

- Outcome: tests that pin how the lead resumes after a failure at any write and how it reads every checkpoint shape, so task 2 can show it changed nothing.

- Scope and approach: `intake-server/tests/integration/local/agents/synthetic-lead.test.ts` stays as it is; its exact call scripts are the call-sequence net. A new `src/agents/session/synthetic-lead/synthetic-lead.resume.test.ts` adds:
  - a failure-injection test on a reference batch (two photos, one marking on both, a `/6` count, one stale `propose_lot` reply and a refused recording), run once uninterrupted, then failed at each point and retried. Failed just after a completed checkpoint: the retry repeats no saved write and misses none. Failed after a remote write but before its checkpoint (a proposal before `settle()` saves it, an identity before its key is saved): the test records what today's retry repeats or skips, as the expected result. A `/7` variant of the batch fails the turn just before and just after the one checkpoint a successful identity proposal writes, and checks that no intermediate file (new key without settled readings or owned proposal) is ever durable;
  - the item-cache save on first read and the unconditional `examined` save, each pinned;
  - checkpoint fixtures for a missing checkpoint, each older shape (no `examined`, no `readFrom` or `fromNote`, none of the newer maps, an earlier `estimateFrom` with `estimateDue` and `estimatePending`, a refused count, the older `identityPublished` key), each checked by what the next turn writes; and a checkpoint written by today's lead itself, driven through publication and settlement, then a removal notice and an Undo, checking that the settled lot keeps its stated identity and its observations keep their lot. A checkpoint with several keys for one lot is covered only as compatibility input, and only if task 1.1 finds a release that wrote one.

- Prerequisites: None.

- Acceptance: design, verification, "Synthetic lead".

- TDD approach: characterization, not RED/GREEN. The tests must pass on today's code. To show they discriminate, temporarily remove one `checkpoint()` call and confirm the failure-injection test fails, restoring from a backup copy, not `git checkout`.

- Verification: `pnpm --filter @invimport/intake-server exec tsx --test 'tests/integration/local/agents/synthetic-lead-*.test.ts'`; the fast suite.

- Risks and decisions: the reference batch must be small enough to run once per write call quickly; keep it to the cases listed.

- [x] 1.1 Read the guidelines listed in the plan context. List every `checkpoint()` call and every in-memory change saved later, and check them against the design's event list.

- [x] 1.2 Write the failure-injection test and the checkpoint fixtures; run them on today's code.

- [x] 1.3 Show the failure-injection test catches a missing checkpoint, then restore the code from its backup.

- [x] 1.4 Run the fast suite and record the counts.

## 2. One transition function for the lead's state

- PR delivery: PR-A.

- Outcome: `session/synthetic-lead-state.ts` owns the persisted state and its one transition function; `syntheticLeadTurn` runs `examinePhotos`, `formLots`, `markExamined` and `publishIdentities` in order; no hand-placed checkpoint writes remain.

- Scope and approach: as the design describes. The codec decodes today's JSON into statuses and encodes back to the same shape. Events are saved at once or with the next save exactly as today. The phase functions take explicit inputs and return the latest read and whether the turn is incomplete; no phase reads another's local variables.

- Prerequisites: task 1.

- Acceptance: design, "Synthetic lead: one transition function…"; task 1's tests and the `synthetic-lead-*.test.ts` files pass unchanged. Each lot's stated identity survives settlement and is replaced or cleared only as the design's state table says, and older `readFrom` and key forms are not rewritten on load.

- TDD approach: refactor under characterization. New unit tests for `applyLeadEvent` and the codec are written first, against the new module's interface, and fail until it exists.

- Verification: the lead tests; the fast suite; typecheck; `pnpm lint:readability`; `pnpm format:check`; the PG and process tiers, which run synthetic sessions (`pnpm db:intake test`, `pnpm db:intake test:functional`).

- Risks and decisions: a fix for one of the lead's known issues may land first; then rebase and keep its behaviour, adding its state as a status. The refactor does not fix those issues.

- [x] 2.1 Write unit tests for `applyLeadEvent` (each event from each status it applies to) and for the codec (each fixture from task 1, and a round trip).

- [x] 2.2 Add the state module and store; move the turn onto it, one phase at a time, running the lead tests after each.

- [x] 2.3 Remove the remaining `checkpoint()` calls and the flags they guarded; check no phase shares a mutable local with another.

- [x] 2.4 Update the synthetic lead's paragraph in `intake-server/src/agents/ARCHITECTURE.md` if it describes the checkpoint; run the markdown check.

- [x] 2.5 Run every check in the verification list and put the counts on the PR.

## 3. Characterize the `AgentChild` lifecycle

- PR delivery: PR-B.

- Outcome: process-level tests in `intake-server/src/agents/child/child.lifecycle.functional.test.ts` covering every ordering the design lists, passing on today's code.

- Scope and approach: scripted fake CLIs with `node -e`, as `child.functional.test.ts` does, and the same `within` read deadline and `finally` cleanup. Cases: exit before and after the last output; close before and after a memory exit's deadline; output and error output after the deadline but before the timer, with the mocked clock; an early drain timer; a failure followed by a memory exit; a write refused by a CLI that dies, and by one that exits 0 after a result; cancellation before and after output; a group that ignores `SIGTERM`; each limit refusal; `json` framing with a trailing body and with a malformed one; a `send` after `close`; the last queued frame read after the drain deadline with the clock advanced but the timer not dispatched, then the memory exit on the next read; a group that needs several reap kills.

- Prerequisites: None.

- Acceptance: design, verification, "`AgentChild` characterization".

- TDD approach: characterization. For two cases (the early drain timer and the refused-write discard), temporarily break the code path and confirm the test fails, restoring from a backup.

- Verification: the new file and `child.functional.test.ts` on macOS; then 30 runs in `node:24.22.2-bookworm` with `docker run --init`, each under `timeout 60`, with a Linux install of the workspace, recording pass, fail and hang counts on the PR.

- Risks and decisions: today's refused-write behaviour is pinned here and deliberately changed in task 5; mark those cases so task 5's diff shows the change.

- [x] 3.1 Read the guidelines and `intake-server/TESTING.md`. List the orderings against the design's event table.

- [x] 3.2 Write the tests; run them on today's code.

- [x] 3.3 Show two cases discriminate, restoring the code from backups.

- [x] 3.4 Run the Linux `--init` loop and the fast suite; record the results.

## 4. `AgentChild` lifecycle machine

- PR delivery: PR-C.

- Outcome: `agents/child/child-lifecycle.ts` holds the state, `transition`, `sendCheck`, `readStep(state, queued, now)` and `nextLine`; `AgentChild` is its interpreter, with the same public API, and BI-029's recorder obligations are effects at the same points: provider start, byte accounting of every stdout and stderr chunk before filtering, each accepted stderr chunk and the stderr-limit refusal, the partial buffer recorded before it is cleared, and every recorder call guarded.

- Scope and approach: as the design describes. The interpreter samples the out-of-memory count in its `exit` listener only when `needsOomSample` says so, stamps every event with `performance.now()`, stores the next state, then runs effects in order. `close()`'s reap loop keeps its deadline and repeated kills, each through `reapTick`; `stopping` never suppresses them.

- Prerequisites: task 3 merged; BI-029 PR-A merged, so its recorder and tests exist.

- Acceptance: design, "`AgentChild`: sub-states…" and "Invariants"; task 3's tests, `child.functional.test.ts`, BI-029's child tests (including the throwing-recorder and wrapper-start tests, and the test of retained stderr text with read and refused byte counts) and the tests of the eight call sites pass unchanged: both session adapters, Claude's auth-status check (`json` framing) and probe, the Codex probe, both catalogue readers and the Codex login.

- TDD approach: transition tests first, against the new module's interface, failing until it exists. They cover each event in each reachable state, each invariant, and that `killGroup` never appears without `killSent` set in the same result, plus the design's seeded randomised sequence test.

- Verification: the child, adapter (`session-adapters.effort.functional.test.ts`), probe, login and catalogue tests; the Linux `--init` loop; the fast suite; typecheck; readability lint; format check; the process tier.

- Risks and decisions: effect order within one event must match today's statement order; compare them case by case in review. The characterization net does not yet pin three orderings ([#473](https://github.com/MitchReyno/InvenTree-Importer/issues/473)) or a non-fatal decoder ([#474](https://github.com/MitchReyno/InvenTree-Importer/issues/474)); PR-C's characterization commit adds those cases first, so they pass on today's code before the refactor. The drain cases mock the global `setTimeout` and call `close()` under it without a `within` bound (`child.lifecycle.functional.test.ts`, the close-before-or-after case), which today stays bounded only because `close()` waits with `timers/promises`, imported before the mock; the interpreter's reap tick must keep that wait, or the case must bound `close()`, else it stalls until the runner's 60 s timeout.

- [x] 4.1 Map each of today's fields, timers and branches to a sub-state, event or effect, including each BI-029 tap point; note any that doesn't fit and stop to revise the design.

- [x] 4.2 Write the transition, read-step and framing tests.

- [x] 4.3 Implement the module and switch `AgentChild` onto it.

- [x] 4.4 Run the characterization, user and BI-029 tests unchanged, and the Linux `--init` loop.

- [x] 4.5 Update the `AgentChild` paragraph in `intake-server/src/agents/ARCHITECTURE.md` (memory exhaustion section) to name the lifecycle module; run the markdown check.

- [x] 4.6 Run every check in the verification list and put the results on the PR. CI's tiers on `26a49b9a` are in the [post-merge review](notes.md#pr-c-post-merge-review).

## 5. Keep a turn's output when the CLI refuses a message

- PR delivery: PR-D.

- Outcome: with `send(..., { onRefusal: 'awaitExit' })`, which only the Claude adapter's operator-message delivery passes, a refused write no longer fails the child or aborts the turn; the outcomes match the design's table, per route, and the spec delta.

- Scope and approach: `agents/child/child-lifecycle.ts` (the `inputRefused` event applied by whichever notification of an `'awaitExit'` write comes first, before its promise settles, with the companion a no-op once `input` is refused; the default path unchanged, the callback rejecting only the `send()`; the `input.refused` state, its deadline and wait effect), `send()`'s option, and the Claude adapter's delivery in `session/session-adapters.ts`: a refused write returns not delivered, records the refusal and stops the loop; a failed poll still fails the delivery. Opening and admission writes, and every other call site, keep `'fail'`.

- BI-032's precedence PR merged first (`bi-032-name-agent-failure-causes` PR-B, [#512](https://github.com/MitchReyno/InvenTree-Importer/pull/512)), so the adapter no longer has `failDelivery` or `memoryKillOr`. Its delivery failures go through `deliveryFailureHandler` into the turn's `TurnEnding`, and `turnError` (`session/turn-error.ts`) maps them after teardown. This PR adds a `refusal` fact to that record and records its refusal there, not as a delivery failure, maps an expired wait in `turnError`'s row 4, and does that change's task 3.5 (the four refused-write cases, and the switched output-after-refusal and deployed stop-wins assertions), as its [design](../bi-032-name-agent-failure-causes/design.md#one-function-decides-a-session-turns-error) describes.

- Prerequisites: task 4.

- Acceptance: every scenario of "An in-turn message the exiting CLI refuses keeps the turn's output" and the modified "A write to the dying CLI fails first".

- TDD approach: RED first:
  - transition and child tests for the refusal: from the callback, from the stream and both in either order; the second notification arriving late, after the write is no longer in flight, with a final frame still queued, which must be read; on the default path, a callback-only refusal that rejects the `send()` without failing the child, as today; with `'awaitExit'`, a callback-only refusal (no `error` event follows) that latches `input` as refused and keeps the output, as the opt-in control;
  - an adapter test that the Claude delivery attempts no write once the CLI's exit is observed, so it never reaches the callback-only refusal, and returns not delivered; output read, exit decides, deadline fails and stops, early wait timer re-arms; an earlier failure keeps winning; cancellation during the wait; exit and deadline in the same tick;
  - adapter tests with a deterministic fixture that proves the delivery write was attempted and refused before the final frame was read, asserting `failDelivery` and `onDelivered` aren't called, for each row of the design's outcome table, failing today because the output is discarded;
  - runner tests asserting the stored state and cause for each row on the host and VM routes, with a successful turn settling as any successful turn does: queued when the attempt is live and the refused item is still deliverable at settlement; for a group instruction, which both delivery paths record as released before the write (`session-runner.ts:1326–1359`, `lot-delivery.ts:197–218`), an ungroup after that release but before settlement leaves the refused item pending, because ungroup withdraws only unreleased items (`instructions.ts:266–275`), so the session is queued; separately, an ungroup before release withdraws the instruction and no write is attempted for it; every case reaches its state through the production delivery and ungroup paths, never by writing a withdrawal in SQL; and a pair on `read_inbox`: when the agent fetched the item without passing its cursor or token back, it stays pending and the session is queued; when the agent passed its cursor or token back, acknowledging it, the session is finished if there is no other pending input, open question or owed continuation; waiting for input with an open question; queued with a continuation owed; login only on the subscription route; a process failure only with no earlier terminal error or cancellation; the attempt cancelled after the refusal and before settlement, stored `cancelled` on both routes whatever the CLI wrote; a frame-limit failure before a refused write and a memory kill, which keeps the frame-limit failure;
  - task 3's refused-write cases updated to the new outcome only where the option is on, and unchanged for `'fail'`;
  - a PG test that a finished turn with the refused item pending is queued again, and the item is redelivered once.
  - [#420](https://github.com/MitchReyno/InvenTree-Importer/issues/420) updated in the same PR: its in-flight case closed for Claude, its Area and Direction narrowed to the Codex adapter's two paths (a steer in flight when the CLI exits, and a steer written between the exit and the output's close), and its status left Open.

- Verification: the RED failures recorded with their messages, then GREEN; the Linux `--init` loop; all tiers; typecheck, lint, format; a rebuilt personal runner image and one guest-side turn whose delivery write is refused.

- Risks and decisions: the fixture must refuse the write at the moment intended; the archived notes record one that seemed to and didn't, so the test asserts the refusal happened. An older guest image keeps today's behaviour on VM turns until rebuilt; the PR says so.

- [ ] 5.1 Baseline: run the adapter, child and session tests and record the counts.

- [ ] 5.2 RED: write the tests above and record each expected failure.

- [ ] 5.3 GREEN: implement the state, the option and the adapter change; run the tests.

- [ ] 5.4 Update the memory-exhaustion section of `intake-server/src/agents/ARCHITECTURE.md`, which states today's limitation; run the markdown check.

- [ ] 5.5 Run every check in the verification list and put the results on the PR.

## 6. Characterize every settlement path

- PR delivery: PR-E.

- Outcome: a PG test for each of BI-029's seven paths checking the retained failure row, the settled state, the slot, the capability, the turn count and publication, passing on the code as BI-029 PR-B leaves it, with raw-output retention on and off.

- Scope and approach: reuse `intake-server/tests/agents/agents/session-retirement`, `intake-server/tests/agents/agents/startup-timeouts`, `intake-server/tests/agents/agents/turn-capacity`, `intake-server/tests/functional/pg/agents/session-failures`, `intake-server/tests/agents/agents/supervisor-fence` and `intake-server/tests/system/process/agents/stale-slots` where they already assert a path, and BI-029's per-path raw-output tests. Add a `integration/pg/agents/turn-settlement.test.ts` for whatever is missing, including a startup timeout whose attempt was cancelled meanwhile (no failure), a startup-timeout requeue with no snapshot, a stale settlement after the turn count moved, a replay after a fence refusal keeping one failure row, and a refused reap-diagnostic insert that publishes nothing.

- Prerequisites: BI-029 PR-B merged.

- Acceptance: design, "Settlement today"; each row has at least one test.

- TDD approach: characterization. Show one new test discriminates by temporarily retaining the failure on the stale path, restoring from a backup.

- Verification: `pnpm db:intake test` and `pnpm db:intake test:functional`, with a hard deadline.

- Risks and decisions: none beyond BI-029's merge.

- [ ] 6.1 Map each path to the tests that already assert it and list the gaps.

- [ ] 6.2 Write the missing tests; run them on the pre-refactor code.

- [ ] 6.3 Show one discriminates, restoring the code from a backup.

## 7. One retention decision for settled turns

- PR delivery: PR-E.

- Outcome: `session/turn-settlement.ts` with `classifyTurnEnd`, `settlementPath`, `turnRetention` and `retainTurn`; all four failure-retention sites and BI-029's raw-output call go through `retainTurn`.

- Scope and approach: as the design describes. If BI-029 PR-B as merged already classifies its paths, adopt that classification; otherwise add `SettlementPath` with BI-029's seven rows and move PR-B's two storage calls onto it, so there is one list. The claim's retired-profile branch and `interruptSessionState` change only their retention call. `classifyTurnEnd` reads no sink; the runner keeps BI-029's order of classifying first, then awaiting the pending capture for at most 500 ms, then settling. Lock order, publication ordering (the timeout helper publishes before returning; the reap path only when its diagnostic was kept), the fence retry, the retention switch, savepoints, statement timeouts and the requeue helpers stay as they are.

- Prerequisites: task 6.

- Acceptance: design, "Settlement: BI-029's path list…"; task 6's tests and the BI-029 outcome-latch regressions named in PR-E's gate pass unchanged.

- TDD approach: refactor under characterization; pure tests of the three functions written first against their interfaces.

- Verification: the PG and process tiers; the fast suite; typecheck; lint; format check.

- Risks and decisions: BI-028 or BI-022 PR-G2 may have changed `session-runner.ts` by then; rebase, and keep the claim change to the retention call.

- [ ] 7.1 Write the pure tests for `classifyTurnEnd`, `settlementPath` and `turnRetention`, including every row of the design's table, and a PG test that a settlement replayed after a fence refusal stores the diagnostic built before the first attempt, with its timestamp and IDs unchanged.

- [ ] 7.2 Implement the module and move each retention site onto `retainTurn`.

- [ ] 7.3 Run task 6's tests unchanged and the tiers.

- [ ] 7.4 Update the settlement description in `intake-server/src/agents/ARCHITECTURE.md` (state machine and failure diagnostics); run the markdown check.

- [ ] 7.5 Run every check in the verification list and put the results on the PR.

## 8. Real-VM smoke scenarios and memory sampler

- PR delivery: PR-F.

- Outcome: `smoke.sh` runs the `capacity`, `admission`, `gate-cancel` and `greeting-cancel` modes, each as its own run on the runner image the design names, against a real paired VM with a hard deadline and stall watchdog, and a sampler records turn memory during a run.

- Scope and approach:
  - `tooling/deployment/tests/dispatch/smoke.sh`: the four new modes (`capacity`, `admission`, `gate-cancel` and `greeting-cancel`), each with its runner target, relay settings and test file; a deadline per step and one for the whole mode, a watchdog that ends a step when no output arrives for a set time, and a separately bounded cleanup that removes and then confirms gone only this run's containers and pairing directory. The modes' relays forward no provider status or catalogue connection, and a guard on every `limactl` call fails the run if anything would start a process in, or connect to, the VM's other containers. As merged, the guard runs in every mode, the default and `controlled` modes included, and forwarding is turned off in any mode on a VM that holds other containers (notes, review round 3); on a VM without them it refuses a forwarding relay's own pumps ([#477](https://github.com/MitchReyno/InvenTree-Importer/issues/477)).
  - `intake-server/tests/fixtures/vm-lifecycle-worker.mjs`: a hold mode keyed by the opening text. Not needed: its existing sibling loop holds a turn until a `finish sibling` delivery (notes, departures).
  - `intake-server/tests/fixtures/session-agent.cjs`: a slow control-reply mode configured before spawn by a file in the session's private directory, with a "once" option and a hold-until-released option for the admission reply, for the start report (`system/init`) and for the turn after admission; these settings are independent of the fixture's mode, which is `guest-tools` in every admission and gate case so its `system/init` reports exactly the sealed manifest's built-ins and the adapter reaches `onStarted`; the turn text arrives too late to select it, and a record of each control request it receives, so each case asserts the delayed admission request reached it.
  - A synthetic Claude credential for the `admission` and `gate-cancel` modes, whose `controlled-provider` tool worker refuses a subscription turn with `agent_login_required` before spawning the CLI when `/run/claude-store` holds no token (`native-turn.ts:29–45`): `smoke.sh` writes a store holding an inert sentinel token with the existing `credentialStore(...).change()` helper (`shared-vm/claude-credential.ts`, as `src/agents/shared-vm/model-catalog.functional.test.ts` and `provider-status.functional.test.ts` use it) in the run's temporary directory and copies it into the isolated pairing directory's `claude-store`, owned by uid 1000, before the relays start. No real account or token is read or copied.
  - Runner wiring so the smoke run passes `bridge.turnCapacity`, and a warm-up turn that primes it with a real greeting before the capacity cases queue work.
  - The gate barrier, using fixtures only: a first `controlled-provider` turn with a delayed admission reply holds the gate. Readiness is checked only before the second turn's driver is entered: the first CLI reached its held admission reply (a marker the fixture writes in its session directory), the session limit and turn capacity leave room for a second DB claim, and the second route has an open offer. The test notes the time, starts the second turn, waits for its call into the driver (seen by the test's wrapper around `bridge.driver`), then keeps a 15 s window open with the first CLI still held. Both gate deadlines (`startupHoldMs` and `startupWaitMs`) and the first CLI's delayed reply exceed the whole 25 s of observation and settlement. The witness is the second turn's own lane: a pass-through in front of the coordinator records each lane's `go`, and the relay's `guest_launch` line ties that lane to its guest's run ID. In the normal run no lane may start for the second turn in the window. In the bypass run (`startupHoldMs: 0` through the existing `turnTiming` parameter), its lane's `go`, the relay's launch and that launch's container `create` event must all land inside the same window, with the first turn still held at admission when they are seen. Neither run rechecks readiness after the driver is entered. In the normal run it then cancels the second turn with the first CLI still held and, within a bounded 10 s, requires the second session settled `cancelled` with its slot released, no command recorded and still no lane started, and the first turn still held when it settles, before releasing the first. The bypass run cancels the second and releases the first once its witness is complete.
  - The pre-greeting barrier, in the guest: a `controlled-greeting` target in `tooling/deployment/images/runner.Dockerfile`, built from `controlled-lifecycle`, whose shell entrypoint fixture `intake-server/tests/fixtures/held-guest-main.sh`, run under `tini`, execs the egress and worker commands at once and holds only the `guest-main.ts` invocation while a hold marker exists in `/run/bench-pair`. The test sets the marker only after the sibling has greeted (its command is recorded), takes the held turn's container name from the relay's launch on its lane, requires from the engine's event log that `<name>`, `<name>-egress` and `<name>-peer` were each created and started and none has exited, and that the peer's `held` line is in `docker logs`, before cancelling. It cancels within 15 s of driver entry and requires those three container IDs destroyed within 10 s more, inside the 45 s peer wait, then checks no command was recorded, the slot was released and the sibling finished. A mutation that makes the pre-greeting wait ignore cancellation must fail the removal deadline. A hook in the coordinator can't serve: `turnConnection` is what launches the guest, and `recordChild` runs after greeting.
  - New process tests, skipped unless the smoke environment selects them: `tests/agents/shared-vm-capacity.functional.test.ts` (one case with VM capacity binding, one with relay lanes binding; each refuses to run unless its limit is strictly the lowest, counts admitted guest turns apart from claimed sessions, and holds the occupied turns until its own condition is proved: with VM capacity binding, the extra session's invocation has returned `queued` after its bounded slot wait without ever claiming; with relay lanes binding, the extra session has claimed and then been requeued with no command recorded; after release, each case drives the queued session again, by invoking the runner or by running the supervisor's wake sweep, and asserts it finishes; each case's control with its limit lifted must fail), `tests/agents/shared-vm-admission.functional.test.ts` (each requeued attempt driven again; counted retries, final diagnostic and gate order asserted; in the two-turn case the first fake CLI holds its admission reply until released, no lane starts for the second turn while it is held, at admission and again while it holds its start report, although the second has a free lane and has entered the driver. After release, the first turn's provider-start report must reach the coordinator, and only after that, and before the gate's own hold on the first turn would end, the second turn's lane must start and its launch's guest be created; the first stays held inside its turn, and the second reaches admission while the first is live, before both are released; the same case with the gate bypassed must fail), and `tests/agents/shared-vm-gate-cancel.functional.test.ts` and `tests/agents/shared-vm-greeting-cancel.functional.test.ts`, one barrier case each, each checking that run's containers are removed.
  - A `bench.fixture-target` label on each controlled target in `runner.Dockerfile`, and a check in `smoke.sh` that refuses a mode whose image label doesn't match it; each mode's PR evidence names its image ID and label.
  - `tooling/deployment/tests/measure-turn-memory.sh`: read-only sampling of each turn container's `memory.peak` and `memory.current` and the VM's `MemAvailable`, each sample under a deadline.
  - `tooling/deployment/README.md` and `intake-server/TESTING.md`: how to run each mode, what it shows, and what it doesn't.

- Prerequisites: None. A dedicated qualification VM and the controlled runner images, built as the deployment README describes.

- Acceptance: design, "Smoke scenarios on the real VM".

- TDD approach: these are qualification tests against a real VM, so a failing run on today's code isn't expected; each new process test is first run without the smoke environment to show it is skipped, then run in its mode. For one assertion per mode, temporarily break the fixture (for example, hold a turn past release) and confirm the mode fails. For `gate-cancel`, also disable only the queued waiter's abort listener in `shared-vm/startup-gate.ts` and confirm the normal run fails, restoring the file from a backup copy, not `git checkout`; record the result on the PR.

- Verification: each mode's output on the PR, with the VM's size, the configured lanes and session limit, the reported capacity and the runner image IDs; `pnpm test:dev` if relay tests are touched; `pnpm lint:tooling`; the intake-server fast suite, typecheck and `pnpm format:check`.

- Risks and decisions: the admission mode takes several minutes because the admission bound is 45 s; that is accepted rather than adding a production override. A real-provider memory run needs the user's go-ahead and accounts; it is offered on the PR, not run by default.

- [x] 8.1 Read the deployment README's smoke and relay sections. Confirm how the fake provider is admitted on the direct route, which control reply a delay makes admission time out, how `bridge.turnCapacity` reaches the runner, and whether a VM-side directory is visible to a guest for the hold marker (if not, use the hold-every-guest fallback the design describes).

- [x] 8.2 Add the fixture modes and the process tests; run each without the smoke environment and confirm it is skipped.

- [x] 8.3 Add the modes, deadline and watchdog to `smoke.sh`, and the sampler.

- [x] 8.4 Run each mode on a dedicated qualification VM, each as its own run on its matching image (the label check passing); show one assertion per mode fails when the fixture is broken, then restore it. As run: on the personal VM `bench-agent-m1-local` with an isolated pairing directory and synthetic credentials, not a dedicated VM; its personal services were left untouched (see notes).

- [x] 8.5 Update the deployment README and `intake-server/TESTING.md`; run the markdown check.

- [x] 8.6 Put each mode's output, the VM size and image IDs on the PR, and state what isn't covered.

## 9. The claim and the worker's configuration

- PR delivery: PR-G. Mitch approved it on 2026-12-23. It comes from the cancelled [`bi-080-split-session-turn-and-worker-start`](../bi-080-split-session-turn-and-worker-start/).

- Outcome:
  - `agents/session/turn/turn-claim.service.ts` holds the claim transaction and the bounded slot wait from `runSessionTurn`.
  - `agents/session/worker-config.ts` holds `readSessionWorkerConfig(env)` over `session-worker-main.ts`'s first block, before the first pool opens. Later environment reads stay in `main`.

- Scope and approach: verbatim moves. First derive each moved body's free variables, throws, imports and importers with `pnpm typecheck:intake` and the import graph, and record them in `notes.md`. Stop and return to the design on an upward import or a cycle.

- Known traps, from PR #1143's review rounds:
  - **Shared helpers.** The claim calls about nine private runner helpers that other runner code also calls, such as `setSessionState`, `publish`, `turnPending` and `openingManifest`. Move them to a lower-level module first, or reuse the home PR-E gives them, so neither file imports the other.
  - **The wait's early return.** A worker shutdown or the slot-wait limit returns `'queued'` from `runSessionTurn` itself. The extracted wait must return a result union that includes it, and the caller must return `'queued'` at once. Test both cases through `runSessionTurn` as well as the wait.
  - **Failures.** The claim's first call, the supervisor fence, can throw `SupervisorLockLostError`; it and the claim's other throws must reach the caller unchanged. `devConfig(env)` refuses a bad origin, credential reference or secrets directory before `processingConfig` runs; keep that order when several settings are invalid.
  - **Testing.** Give the wait an injection point for a fake claim. Keep unit files out of `pnpm db:intake test:files`, which takes integration and functional files only.
  - **Out of scope.** Drive, classification, teardown and `main`'s later phases stay inline. Their state and listener lifetimes are shared.

- Prerequisites: PR-E merged. BI-077's host profile PR, which changes the worker's host-profile predicate in `main`, merged. BI-077's bridge retirement PR, which removes the synthetic pairing configuration and its route check from inside the block this task extracts, merged. The two can merge in either order; task 9 starts after both.

- **The claim's synthetic bridge wait stays.** BI-077 keeps the claim's `waiting` for a synthetic `/7` input on the bridge setting until BI-011's `/6` removal (PR-G) takes it out. Task 9 moves that check unchanged. Whichever of task 9 and BI-011 PR-G lands second rebases.

- Acceptance: the integration and functional suites the derivation lists pass unchanged, including the session worker's functional suite at its path after BI-077's bridge retirement PR (`src/agents/session/session-worker-main.functional.test.ts` in BI-077's plan, `tests/agents/session-worker.functional.test.ts` before it); the new unit tests cover the wait's outcomes and each configuration refusal beside a valid control.

- TDD approach: characterization; write the unit tests against the extracted functions first, with hand-written expected values.

- Verification: as PR-G's gate.

- Risks and decisions: none beyond the known traps. `bi-079-split-session-tool-handlers` PR-A (#1233) has already moved `evidenceImageMode`, which `main` imports, to `agents/tools/image-delivery.service.ts`.

- [x] 9.1 Record Mitch's decision on this task in `notes.md`.

- [ ] 9.2 Derive and record the moved bodies' dependencies; move the shared helpers, then the claim and wait, then the configuration block, with their tests.

- [ ] 9.3 Run every check in PR-G's gate and put the results on the PR.

## Delivery evidence and lifecycle follow-up

For each PR, before publication: update `notes.md` with departures and surprises, obtain an independent read-only review of the exact head and fix findings until clear, and attach evidence to the PR description (collapsed when three or more items). After publication: wait for green CI, then merge.

- [ ] PR-A reviewed independently at its exact head, CI green, merged.

- [x] PR-B reviewed independently at its exact head, CI green, merged. Merged in [#378](https://github.com/MitchReyno/InvenTree-Importer/pull/378) (`48c0555c`) after three review rounds without a clean one; its post-merge review is in [notes](notes.md#pr-b-post-merge-review).

- [x] PR-C reviewed independently at its exact head, Linux runs attached, CI green, merged. Merged in [#385](https://github.com/MitchReyno/InvenTree-Importer/pull/385) (`aeda3e6c`) after four review rounds without a clean one; its post-merge review is in [notes](notes.md#pr-c-post-merge-review).

- [ ] PR-D reviewed independently at its exact head, Linux runs attached, CI green, merged.

- [ ] PR-E reviewed independently at its exact head, PG and process results attached, CI green, merged.

- [x] PR-F reviewed independently at its exact head, smoke runs attached, CI green, merged. Merged in [#381](https://github.com/MitchReyno/InvenTree-Importer/pull/381) (`87ba2111`) after three review rounds without a clean one; its post-merge review is in [notes](notes.md#pr-f-post-merge-review).

- [ ] PR-G reviewed independently at its exact head, CI green, merged.
  Two steps after the seven PRs, owned outside them:

- [ ] Status closeout, a docs-only change raised once all seven merges are evidenced (each PR's merge commit recorded here): set BI-031's status in `.openspec.yaml` to Done, and check that #1179 is closed and #1192 describes only what is left.

- [ ] Spec sync and archive, a separate step run only when the user authorizes it: sync the delta into `openspec/specs/processing-agent-sessions/spec.md`, archive the change, and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
