# Implementation and delivery tasks

## Plan context

- Change: `name-agent-failure-causes`, delivering [BI-032](../../../docs/PLANNED_FUNCTIONALITY.md#bi-032--name-the-cause-of-agent-failures) and ranked item 3 of the [technical debt register](../../../docs/tech-debt.md#3-failure-causes-are-lost-or-reported-generically).
- Plan: [proposal](proposal.md), [design](design.md) and the [`processing-agent-sessions` delta](specs/processing-agent-sessions/spec.md). The reuse recommendation is a custom codec over the existing normalizers, with no new dependency.
- Every branch and commit or PR subject carries the exact change name. Implementers read the shared and intake-server code guidelines, `intake-server/TESTING.md` and `intake-server/src/agents/ARCHITECTURE.md` first, as `AGENTS.md` requires.
- Adjacent plans: BI-029 (`capture-agent-raw-output`, PR #329) and BI-031 (`explicit-agent-turn-state`, PR #337). The design's [order table](design.md#order-against-bi-029-and-bi-031) says which of their slices each PR here must follow or should precede.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work; do not defer it to a later bookkeeping commit. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs; record them only afterward, before committing their evidence updates.

Record departures from this plan, unexpected challenges and open items in `notes.md` as they happen, with full ISO 8601 timestamps.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Describe failures by where they came from | Behaviour | None | "A failed VM turn is described by its cause"; "Failure categories follow where the failure came from" |
| 2. Type the no-connection failures | Behaviour | None | "A turn without a free VM connection goes back to the queue" (modified) |
| 3. Decide a session turn's error in one place | Behaviour | None | "A delivery failure doesn't replace an earlier failure" |
| 4. Characterize the VM turn-end frames | Test only | None | Design, "One turn-end codec for every hop" |
| 5. One turn-end codec | Refactor | Task 4 | Design, "One turn-end codec for every hop" |
| 6. Journal the turn's detail | Behaviour | Task 5 | "A turn recovered from the guest's journal keeps its cause"; "Memory exhaustion is its own failure" (modified) |
| 7. Name the cause in the decoder's summary | Behaviour (development tooling) | None | Design, "The decoder summary names the cause" |

Tasks 1, 2, 3, 4 and 7 are independent of each other. Only 5 and 6 are ordered.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Failures carry the category and guidance of where they came from, on host and VM, and no "no VM connection" failure is unclassified | Tasks 1 and 2 | Host-only failure-model and coordinator changes with one reviewable table; no runner image | None. Independent of BI-029 and BI-031 | `interactive-app` ← `fix/name-agent-failure-causes-categories`; `fix(name-agent-failure-causes): describe failures by where they came from` | Fast suite, typecheck, readability lint, format check, `pnpm contracts:check` unchanged, frontend tests; PG tier (`pg/startup-timeouts`, `pg/turn-capacity`, `pg/session-failures`); independent exact-head review; green CI |
| PR-B | A session turn keeps its first failure over a delivery failure, decided in one function for both adapters | Task 3 | One decision and its table; reviewed apart from the wire work | None. Should merge before BI-031 PR-D; either order with BI-029 PR-A (textual conflict only) | `interactive-app` ← `fix/name-agent-failure-causes-precedence`; `fix(name-agent-failure-causes): keep a turn's first failure over a delivery failure` | RED then GREEN table tests; adapter tests; fast suite, typecheck, lint, format; process tier; rebuilt runner image and the smoke default mode on a paired guest; review; green CI |
| PR-C | Every VM hop reads and writes a turn's end through one codec, with the same frames as today and an event for a dropped field | Tasks 4 and 5 | A behaviour-preserving refactor with the characterization that guards it, so review compares old and new frames | None. Should merge before BI-029 PR-C; if PR-C merges first, absorb its field (task 5) | `interactive-app` ← `refactor/name-agent-failure-causes-codec`; `refactor(name-agent-failure-causes): one codec for a VM turn's end` | Task 4's tests pass on the characterization commit and after; fast suite, typecheck, lint, format; process tier; rebuilt runner image and the smoke default mode; review; green CI |
| PR-D | A turn recovered from the journal keeps its cause and provider error, across guest and coordinator versions | Task 6 | A journal and probe format change with its own compatibility review | PR-C merged (internal order) | `interactive-app` ← `fix/name-agent-failure-causes-journal`; `fix(name-agent-failure-causes): keep a recovered turn's cause` | RED then GREEN journal, probe and PG tests; all tiers; rebuilt runner image and the smoke default mode; review; green CI |
| PR-E | The development decoder's summary names the error that stopped it | Task 7 | Tooling output, unrelated to the agent path | None | `interactive-app` ← `fix/name-agent-failure-causes-decoder-summary`; `fix(name-agent-failure-causes): name the cause in the decoder's summary` | `decoder-stop-report` tests, fast suite, typecheck, lint, format; review; green CI |

Each PR updates the architecture or deployment text it makes stale, so no document describes code that isn't merged.

## 1. Describe failures by where they came from

- PR delivery: PR-A.
- Outcome: a VM failed turn takes its category and guidance from its registered cause; `agent_output_capacity` and `agent_frame_capacity` are `resources`; `agent_process_failed`, `agent_input_closed` and `agent_delivery_failed` are `interrupted`; `agent_process_failed` has its own summary and recovery.
- Scope and approach: `agents/failure-model.ts` (`categories`, `codeDescriptions`, `described`, removing `DESCRIBING_CAUSES`), as the design's "Categories" decision describes. No contract change: every category and code already exists. Update `agents/ARCHITECTURE.md` where it says only the memory cause describes a failed turn (line 195) and wherever it names these categories.
- Prerequisites: None.
- Acceptance: the two added requirements' scenarios, including "No relay for the route keeps its guidance", "A failure stored before the change" and "An older build reads a failure stored after the change".
- TDD approach: a table test of every code's category and text, and tests that a registered cause describes `agent_turn_failed`, written first; they fail for the five remaps, the new description and the VM causes.
- Verification: `pnpm test:intake` (`session-failures`, `shared-vm-*`), `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`, `pnpm contracts:check` with no diff, `pnpm test:frontend`, and `pnpm db:intake test` for `pg/startup-timeouts`, `pg/turn-capacity` and `pg/session-failures`.
- Risks and decisions: the code description's wording is written and reviewed in the PR.

- [ ] 1.1 Baseline: run `session-failures`, `pg/startup-timeouts` and `pg/turn-capacity`, and confirm no frontend or fixture asserts a remapped category for one of the five codes.
- [ ] 1.2 RED: add the category table test and the cause-describes tests.
  - [ ] 1.2.1 Each registered cause under `agent_turn_failed` takes its own category and text, and keeps the code `agent_turn_failed`.
  - [ ] 1.2.2 A failed turn with a provider error keeps `provider_network`; an `agent_unknown` cause gives `internal`.
  - [ ] 1.2.3 Regression guards: `agent_vm_unavailable` keeps `provider_network` and its text; `agent_admission_timeout` keeps `timeout` and its text; the memory test is unchanged.
- [ ] 1.3 GREEN: change the table, the descriptions and `described`.
- [ ] 1.4 Run the PG tiers named above: the admission-timeout requeue on the host and the VM cause path, and the busy-route requeue, unchanged.
- [ ] 1.5 Update `agents/ARCHITECTURE.md`, then run the verification commands and record results on the PR.

## 2. Type the no-connection failures

- PR delivery: PR-A.
- Outcome: a route with no relay that is neither a tool worker nor a subscription, and a claimed connection that closes before the command is sent, fail with `agent_vm_unavailable` instead of an untyped error.
- Scope and approach: `noConnection` and the pre-send check in `agents/shared-vm/coordinator.ts` (`:1126–1139`, `:884–886`). The busy-route requeue (`SessionCapacityUnavailable`) and the subscription route's `agent_login_required` are unchanged.
- Prerequisites: None.
- Acceptance: the modified requirement's scenarios "No relay for a route without tools or a subscription" and "The connection closes before the command is sent", with "All of a provider's connections are busy" and "No relay for the route" unchanged.
- TDD approach: coordinator tests for both cases, failing on today's code with `agent_unknown`.
- Verification: as task 1, plus `pnpm db:intake test:process` for `process/concurrent-relay-turns`.
- Risks and decisions: none; the settled state is `failed` before and after.

- [ ] 2.1 Baseline: run the coordinator and concurrent relay tests.
- [ ] 2.2 RED: a synthetic-route turn with no relay, and a connection destroyed after the command is recorded and before it is sent, each expecting `agent_vm_unavailable`.
- [ ] 2.3 GREEN: return the typed error in both places.
- [ ] 2.4 Re-run the busy-route and no-relay tests unchanged, and the process tier.

## 3. Decide a session turn's error in one place

- PR delivery: PR-B.
- Outcome: `agents/session/turn-error.ts` exports `turnError`, which both adapters call once after teardown; a delivery failure stands only when it caused the body's error; the resume mapping and the memory promotion move into it; the Codex body reads a completion or terminal error it already holds before honouring its abort.
- Scope and approach: as the design's "One function decides a session turn's error" describes. In `session/session-adapters.ts`, the Claude and Codex `catch` blocks pass their facts (body error, first delivery failure with its error and whether it was a refused write, the local abort's reason, whether an early exit is a resume, `killedForMemory`). `memoryKillOr` becomes a row of the function, and its existing unit test moves with it. `AgentChild` is not changed. Update the precedence text in `agents/ARCHITECTURE.md` (line 195 and the session adapter section).
- Prerequisites: None. If BI-031 PR-D has merged, its refused-write rule becomes rows 1 and 4 here; if not, PR-D sets the refused-write fact.
- Acceptance: "A delivery failure doesn't replace an earlier failure", all scenarios; "Memory exhaustion is its own failure", "A write to the dying CLI fails first" unchanged.
- TDD approach: table tests of `turnError` first, against the new module, failing until it exists: one case per row, for each provider, including a child failure rethrown by the delivery write and a Codex abort reason. Adapter tests check the wiring with deterministic orderings. The interleaving of a Claude result read just before a delivery abort can't be forced through the fake CLI, so the table is its proof; the PR says so.
- Verification: `pnpm test:intake` (`session-effort`, the new `turn-error` test), typecheck, lint, format; `pnpm db:intake test:process`; rebuild the runner image and run `tooling/deployment/tests/dispatch/smoke.sh` in its default mode on a paired guest, output on the PR.
- Risks and decisions: a host session that failed on its own while a delivery also failed now settles `failed` rather than `interrupted`; the spec delta states it.

- [ ] 3.1 Baseline: run `session-effort`, including the memory, inbox-read and delivery-loop tests.
- [ ] 3.2 RED: add the `turnError` table tests and the Codex test where a failed completion arrives before the delivery failure.
- [ ] 3.3 GREEN: implement `turnError`, call it from both adapters, and reorder the Codex loop's abort check.
- [ ] 3.4 Re-run the existing adapter tests unchanged, the fast suite and the process tier.
- [ ] 3.5 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md`.

## 4. Characterize the VM turn-end frames

- PR delivery: PR-C.
- Outcome: tests that pin, for every outcome and field combination, the worker frame `workerFailure` writes and `workerOutcomeError` reads, the final frame `finalFrame` writes and the coordinator reads, and the probe answer and its decoding, passing on today's code.
- Scope and approach: a new test file, `intake-server/tests/shared-vm-turn-end.test.ts`, driving the current functions and, for the coordinator, `startSessionBridge` with the fake guest (`tests/support/fake-vm-guest.ts`). It records each frame as a parsed object and each rebuilt error's code, provider error and cause.
- Prerequisites: None.
- Acceptance: design, "One turn-end codec for every hop".
- TDD approach: characterization; the tests pass on today's code and must pass unchanged after task 5, apart from imports.
- Verification: `pnpm test:intake`.
- Risks and decisions: none.

- [ ] 4.1 Enumerate today's outcomes, provider error shapes and causes from `journal.ts`, `worker-outcome.ts`, `native-outcome.ts`, `guest-turn.ts` and `coordinator.ts`.
- [ ] 4.2 Write the characterization tests for the worker, final and probe hops.
- [ ] 4.3 Show one test discriminates by temporarily dropping the cause in `finalFrame`, restoring the file from a backup copy, not from git.

## 5. One turn-end codec

- PR delivery: PR-C.
- Outcome: `agents/shared-vm/turn-end.ts` holds `TurnEnd`, `turnEndOf`, the field encoder and reader, `turnEndError` and one encoder and reader per envelope; the tool worker, guest supervisor and coordinator use only it; a dropped field logs `turn_end_field_dropped`.
- Scope and approach: as the design describes. `nativeTurnOutcome` returns a `TurnEnd` and loses its two callbacks; `settledFailure` and the coordinator's inline decoding go; `worker-outcome.ts` is folded in or kept as the worker envelope. If BI-029 PR-C has merged, move its `raw_output` handling at each hop into the codec as an optional field of the worker and final envelopes, keeping its checks, its pre-send size rule and its event. Update the agents architecture where it describes the hops.
- Prerequisites: task 4.
- Acceptance: task 4's tests pass unchanged; design, "One turn-end codec for every hop".
- TDD approach: refactor under characterization; table tests of the codec's functions are written first against its interface, including each dropped-field reason and its event, with no value logged.
- Verification: fast suite with task 4's tests and the existing `shared-vm-worker-outcome`, `shared-vm-native-outcome`, `shared-vm-tool-client` and `shared-vm-journal` tests; typecheck, lint, format; `pnpm db:intake test:process` (`process/shared-vm-terminal`); rebuild the runner image and run the smoke default mode.
- Risks and decisions: the order against BI-029 PR-C is an open decision for the user (design, "Order against BI-029 and BI-031").

- [ ] 5.1 Write the codec's table tests against its interface.
- [ ] 5.2 Implement `turn-end.ts` and move each hop onto it.
- [ ] 5.3 Run task 4's tests and the existing tests unchanged.
- [ ] 5.4 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md`.

## 6. Journal the turn's detail

- PR delivery: PR-D.
- Outcome: a failed turn's fields are written to `<attemptId>-<turn>.detail` before its outcome line; the probe answer and a replayed command carry them; the coordinator rebuilds the same error as from the final frame; older guests and coordinators behave as today.
- Scope and approach: `agents/shared-vm/journal.ts` (`journalTurn` takes and returns a `TurnEnd`; `recordedEnd` replaces `recordedOutcome`; `MAX_JOURNAL_DETAIL_BYTES`), `guest-turn.ts` (probe answer, replay), the codec's probe and journal envelopes, and the coordinator's probe branch. The journal file's bytes don't change. Update the memory paragraph in `agents/ARCHITECTURE.md` and the journal paragraph of `tooling/deployment/README.md` (lines 233–235).
- Prerequisites: task 5.
- Acceptance: "A turn recovered from the guest's journal keeps its cause", all scenarios; "Memory exhaustion is its own failure", "The final report is lost".
- TDD approach: the process-tier probe test with a cause, and the journal unit tests, written first; they fail on today's code because a recovered failure has no cause and no detail record is written.
- Verification: `pnpm test:intake` (`shared-vm-journal`, the codec tests), `pnpm db:intake test` (a recovered admission timeout requeued as a startup timeout), `pnpm db:intake test:process` (`process/shared-vm-terminal`); typecheck, lint, format; rebuild the runner image and run the smoke default mode. The lost-report path on a real VM is covered only by the fake guest; the PR says so.
- Risks and decisions: BI-031 PR-D modifies the same requirement; whichever syncs second merges the two blocks as the design describes.

- [ ] 6.1 Baseline: run `shared-vm-journal`, `shared-vm-guest-claim` and `process/shared-vm-terminal`.
- [ ] 6.2 RED: add the tests.
  - [ ] 6.2.1 Journal: the detail record precedes the outcome; the journal file is exactly `digest\noutcome\n`; a probe and a replay return the detail; missing, oversized, malformed, other-digest and unregistered details give the outcome alone, with the event except when missing; a stop after the detail and before the outcome needs reconciliation.
  - [ ] 6.2.2 Probe, process tier: a fake guest answering with a cause stores the cause and its category; one answering without stores a generic failed turn.
  - [ ] 6.2.3 PG: a recovered admission timeout is requeued as a startup timeout.
- [ ] 6.3 GREEN: write and read the detail record and carry it in the probe answer.
- [ ] 6.4 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md` and the deployment README.

## 7. Name the cause in the decoder's summary

- PR delivery: PR-E.
- Outcome: `media-main.ts` prints a summary naming the stopped error's code, errcode or name and its message, or an unknown reason, after the unchanged JSON line.
- Scope and approach: `stopSummary(report)` in `media/stop-report.ts`; `dev/media-main.ts:48`; the sentence in `intake-server/ARCHITECTURE.md` (line 17).
- Prerequisites: None.
- Acceptance: design, "The decoder summary names the cause".
- TDD approach: tests in `decoder-stop-report.test.ts` for each report shape, and the existing child-process test's expected line, failing on today's fixed text.
- Verification: `pnpm test:intake` (`decoder-stop-report`), typecheck, lint, format.
- Risks and decisions: none.

- [ ] 7.1 RED: add the summary tests and update the child-process test's expected line.
- [ ] 7.2 GREEN: add `stopSummary` and use it in `media-main.ts`.
- [ ] 7.3 Update `intake-server/ARCHITECTURE.md` and run the verification commands.

## Delivery evidence and lifecycle follow-up

For each PR, before publication: update `notes.md` with departures and surprises, obtain an independent read-only review of the exact head and fix findings until clear, and attach evidence to the PR description (collapsed when three or more items). After publication: wait for green CI, then merge.

- [ ] PR-A reviewed independently at its exact head, PG results attached, CI green, merged.
- [ ] PR-B reviewed independently at its exact head, smoke output attached, CI green, merged.
- [ ] PR-C reviewed independently at its exact head, smoke output attached, CI green, merged.
- [ ] PR-D reviewed independently at its exact head, PG, process and smoke results attached, CI green, merged.
- [ ] PR-E reviewed independently at its exact head, CI green, merged.

Two steps after the five PRs, owned outside them:

- [ ] Status closeout, a docs-only change raised once all five merges are evidenced (each PR's merge commit recorded here): set item 3's status in `docs/tech-debt.md` and BI-032's in `docs/PLANNED_FUNCTIONALITY.md` to Done.
- [ ] Sync the delta into the main specs and archive the change, when authorized, after reconciling "Memory exhaustion is its own failure" with BI-031's delta if that has synced first; then update the index's OpenSpec link.
