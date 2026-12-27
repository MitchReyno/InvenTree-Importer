# Implementation and delivery tasks

## Plan context

- Change: `bi-032-name-agent-failure-causes`, delivering [BI-032](.openspec.yaml) and [#1180](https://github.com/MitchReyno/InvenTree-Importer/issues/1180) (PR-D).
- Plan: [proposal](proposal.md), [design](design.md) and the [`processing-agent-sessions`](specs/processing-agent-sessions/spec.md) and [`shared-vm-execution`](specs/shared-vm-execution/spec.md) deltas. The reuse recommendation is a custom codec over the existing normalizers, with no new dependency.
- Every branch and commit or PR subject carries the exact change name. Implementers read the shared and intake-server code guidelines, `intake-server/TESTING.md` and `intake-server/src/agents/ARCHITECTURE.md` first, as `AGENTS.md` requires.
- Adjacent plans: BI-029 (`bi-029-capture-agent-raw-output`, plan merged in #329) and BI-031 (`bi-031-explicit-agent-turn-state`, plan merged in #337). The design's [order table](design.md#order-against-bi-029-and-bi-031) says which of their slices each PR here must follow or should precede.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its corresponding completed work. Stage the `tasks.md` update in the same commit as that work; do not defer it to a later bookkeeping commit. Keep incomplete actions and parents with unfinished required subtasks unchecked. Review, publication, CI and merge actions remain pending until the actual event occurs; record them only afterward, before committing their evidence updates.

Record departures from this plan, unexpected challenges and open items in `notes.md` as they happen, with full ISO 8601 timestamps.

## Task map and dependencies

| Task                                          | Type                            | Prerequisites | Acceptance                                                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Describe failures by where they came from  | Behaviour                       | None          | "A failed VM turn is described by its cause"; "Failure categories follow where the failure came from"; "Resume advice is offered only where a session can resume"; "The session page says what continues a stopped session" (#490) |
| 2. Type the no-connection failures            | Behaviour                       | None          | "A turn without a free VM connection goes back to the queue" (modified)                                                                                                                                                            |
| 3. Decide a session turn's error in one place | Behaviour                       | None          | "A delivery failure doesn't replace an earlier result"                                                                                                                                                                             |
| 4. Characterize the VM turn-end frames        | Test only                       | None          | Design, "One turn-end codec for every hop"                                                                                                                                                                                         |
| 5. One turn-end codec                         | Refactor                        | Task 4        | Design, "One turn-end codec for every hop"                                                                                                                                                                                         |
| 6. Journal the turn's detail                  | Behaviour                       | Task 5        | "A turn recovered from the guest's journal keeps its cause"; "Memory exhaustion is its own failure" (modified); `shared-vm-execution` "Guest-reported provider error" (modified)                                                   |
| 7. Name the cause in the decoder's summary    | Behaviour (development tooling) | None          | Design, "The decoder summary names the cause"                                                                                                                                                                                      |

Tasks 1, 2, 3, 4 and 7 are independent of each other. Only 5 and 6 are ordered.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                              | Task/checklist coverage | Why this boundary is sensible                                                                                   | Prerequisites and merge order                                                                                                                                                                                                                                                                                                                                       | Base, branch and subject                                                                                                                          | Verification and merge gates                                                                                                                                                                                                                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | Failures carry the category and guidance of where they came from, on host and VM, and no "no VM connection" failure is unclassified                                    | Tasks 1 and 2           | Host-only failure-model and coordinator changes with one reviewable table; no runner image                      | None. Independent of BI-029 and BI-031                                                                                                                                                                                                                                                                                                                              | `main` ← `fix/bi-032-name-agent-failure-causes-categories`; `fix(bi-032-name-agent-failure-causes): describe failures by where they came from`    | Fast suite, typecheck, readability lint, format check, `pnpm contracts:check` unchanged, frontend tests; PG tier (`intake-server/tests/integration/pg/agents/startup-timeouts`, `intake-server/tests/integration/pg/agents/turn-capacity`, `intake-server/tests/functional/pg/agents/session-failures`); independent exact-head review; green CI |
| PR-B   | A session turn follows whichever of the provider, the CLI process or the delivery decided first, recorded when it happens and mapped in one function for both adapters | Task 3                  | One decision and its table; reviewed apart from the wire work                                                   | None. On its own it keeps a success over a late host inbox-read failure on both providers, and Claude's drain past it; the same for a late refused write needs BI-031 PR-D's `awaitExit`. Either order with BI-031 PR-D (whichever merges second runs the refused-write cases and the output-after-refused-write test) and with BI-029 PR-A (textual conflict only) | `main` ← `fix/bi-032-name-agent-failure-causes-precedence`; `fix(bi-032-name-agent-failure-causes): settle a turn by its first recorded result`   | RED then GREEN table tests; adapter tests; fast suite, typecheck, lint, format; process tier; rebuilt runner image and the smoke default mode on a paired guest; review; green CI                                                                                                                                                                |
| PR-C   | Every VM hop reads and writes a turn's end through one codec, with the same frames as today and an event for a dropped field                                           | Tasks 4 and 5           | A behaviour-preserving refactor with the characterization that guards it, so review compares old and new frames | None. Either order with BI-029 PR-C, whose task 4 allows both; codec first preferred. If BI-029 PR-C merges first, absorb its trailer, negotiation and bounded reader as a separate frame type (task 5)                                                                                                                                                             | `main` ← `refactor/bi-032-name-agent-failure-causes-codec`; `refactor(bi-032-name-agent-failure-causes): one codec for a VM turn's end`           | Task 4's tests pass on the characterization commit and after; fast suite, typecheck, lint, format; process tier; rebuilt runner image and the smoke default mode; review; green CI                                                                                                                                                               |
| PR-D   | A turn recovered from the journal keeps its cause and provider error, across guest and coordinator versions                                                            | Task 6                  | A journal and probe format change with its own compatibility review                                             | PR-C merged (internal order)                                                                                                                                                                                                                                                                                                                                        | `main` ← `fix/bi-032-name-agent-failure-causes-journal`; `fix(bi-032-name-agent-failure-causes): keep a recovered turn's cause`                   | RED then GREEN journal, probe and PG tests; all tiers; rebuilt runner image and the smoke default mode; `tooling/deployment/tests/guest-restart.sh` and `journal-recovery.sh` on a qualification VM; review; green CI                                                                                                                            |
| PR-E   | The development decoder's summary names the error that stopped it                                                                                                      | Task 7                  | Tooling output, unrelated to the agent path                                                                     | None                                                                                                                                                                                                                                                                                                                                                                | `main` ← `fix/bi-032-name-agent-failure-causes-decoder-summary`; `fix(bi-032-name-agent-failure-causes): name the cause in the decoder's summary` | `decoder-stop-report` tests, fast suite, typecheck, lint, format; review; green CI                                                                                                                                                                                                                                                               |

Each PR updates the architecture or deployment text it makes stale, so no document describes code that isn't merged.

## 1. Describe failures by where they came from

- PR delivery: PR-A.

- Outcome: a VM failed turn takes its category and guidance from its registered cause; `agent_output_capacity` and `agent_frame_capacity` are `resources`; `agent_process_failed`, `agent_input_closed` and `agent_delivery_failed` are `interrupted`; `agent_process_failed` has its own summary, and an `interrupted` failure's recovery follows the session as it is when read: its state, its attempt still being current, and its batch being paused or archived (#490).

- Scope and approach: `agents/failure-model.ts` (`categories`, `codeDescriptions`, `described`, removing `DESCRIBING_CAUSES`), as the design's "Categories" decision describes. No contract change: every category and code already exists. Update `agents/ARCHITECTURE.md` where it says only the memory cause describes a failed turn (line 195) and wherever it names these categories.

- Prerequisites: None.

- Acceptance: the two added requirements' scenarios, including "No relay for the route keeps its guidance", "A failure stored before the change" and "An older build reads a failure stored after the change".

- TDD approach: a table test of every code's category and text, and tests that a registered cause describes `agent_turn_failed`, written first; they fail for the five remaps, the new description and the VM causes.

- Verification: `pnpm test:intake` (`session-failures`, `shared-vm-*`), `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`, `pnpm contracts:check` with no diff, `pnpm test:frontend`, and `pnpm db:intake test` for `intake-server/tests/integration/pg/agents/startup-timeouts`, `intake-server/tests/integration/pg/agents/turn-capacity` and `intake-server/tests/functional/pg/agents/session-failures`.

- Risks and decisions: the code description's wording is written and reviewed in the PR.

- [x] 1.1 Baseline: run `session-failures`, `intake-server/tests/integration/pg/agents/startup-timeouts` and `intake-server/tests/integration/pg/agents/turn-capacity`, and confirm no frontend or fixture asserts a remapped category for one of the five codes.

- [x] 1.2 RED: add the category table test and the cause-describes tests.
  - [x] 1.2.1 Each registered cause under `agent_turn_failed` takes its own category and text, and keeps the code `agent_turn_failed`.
  - [x] 1.2.2 A failed turn with a provider error keeps `provider_network`; an `agent_unknown` cause gives `internal`. The provider error part was later revised for #1131 (see `notes.md`).
  - [x] 1.2.3 Regression guards: `agent_vm_unavailable` keeps `provider_network` and its text; `agent_admission_timeout` keeps `timeout` and its text; the memory test keeps its memory assertions unchanged, and its non-memory contrast (`session-failures.policy.test.ts:180–184`, a wrapped `agent_process_failed` expected as `provider_network`) moves into the category table expecting `interrupted` and the new guidance.

- [x] 1.3 GREEN: change the table, the descriptions and `described`.

- [x] 1.4 Run the PG tiers named above: the admission-timeout requeue on the host and the VM cause path, and the busy-route requeue, unchanged.
  - Ran on PR-A: `intake-server/tests/integration/pg/agents/startup-timeouts`, `intake-server/tests/integration/pg/agents/turn-capacity` and `intake-server/tests/functional/pg/agents/session-failures`, unchanged apart from one added `session-failures` read test. The admission-timeout retry case drives a wrapped VM error (`agent_turn_failed` caused by `agent_admission_timeout`) through the runner; the host's unwrapped admission timeout is checked only for its diagnostic text, in the fast `session-failures` test, not through a retry. The busy-route requeue is `intake-server/tests/integration/pg/agents/turn-capacity`'s first case. The full PG tier is left to CI.

- [x] 1.5 Update `agents/ARCHITECTURE.md`, then run the verification commands and record results on the PR.

## 2. Type the no-connection failures

- PR delivery: PR-A.

- Outcome: a route with no relay that is neither a tool worker nor a subscription, and a claimed connection that closes before the command is sent, fail with `agent_vm_unavailable` instead of an untyped error.

- Scope and approach: `noConnection` and the pre-send check in `agents/shared-vm/coordinator.ts` (`:1126–1139`, `:884–886`). The busy-route requeue (`SessionCapacityUnavailable`) and the subscription route's `agent_login_required` are unchanged.

- Prerequisites: None.

- Acceptance: the modified requirement's scenarios "No relay for a route without tools or a subscription" and "The connection closes before the command is sent", with "All of a provider's connections are busy" and "No relay for the route" unchanged.

- TDD approach: coordinator tests for both cases, failing on today's code with `agent_unknown`.

- Verification: as task 1, plus `pnpm db:intake test:functional` for `intake-server/tests/system/process/agents/concurrent-relay-turns`.

- Risks and decisions: none; the settled state is `failed` before and after.

- [x] 2.1 Baseline: run the coordinator and concurrent relay tests.

- [x] 2.2 RED: a synthetic-route turn with no relay, and a connection destroyed after the command is recorded and before it is sent, each expecting `agent_vm_unavailable`.

- [x] 2.3 GREEN: return the typed error in both places.

- [x] 2.4 Re-run the busy-route and no-relay tests unchanged, and the process tier.
  - Ran on PR-A: the fast `shared-vm-turn-capacity` tests (busy route, tool route with no relay, subscription route needing a sign-in) and, from the process tier, only `intake-server/tests/system/process/agents/concurrent-relay-turns`. The rest of the process tier is left to CI.

## 3. Decide a session turn's error in one place

- PR delivery: PR-B.

- Outcome: `agents/session/turn/turn-error.ts` holds `TurnEnding`, a first-wins record of the turn's first failure and its source (provider, child or delivery), with a provisional success that only outranks a later delivery failure, and `turnError`, which both adapters call once after teardown to map that record to the turn's result; the resume mapping and the memory promotion move into it; a non-aborting write refusal is a separate fact; external aborts stay with the runner.

- Scope and approach: as the design's "One function decides a session turn's error" describes. In `session/session-adapters.ts`, the Claude body keeps its output drain and the checks after it; a delivery failure after the success frame is kept as a fact and no longer aborts the turn; each adapter records the provider's failure, or sets the provisional success, where the body interprets it (Claude's frame loop; for Codex, the body after it has validated the `turn/start` reply, with the pump only queueing notifications as today); Codex keeps its teardown after a success; the delivery write function sets `refusedWrite` when its `send()` rejects, independently of the delivery loop; each adapter records the child's failure where it is observed, and a delivery failure where the delivery loop catches it, after reading the child's recorded failure through a new read-only accessor on `AgentChild`. The Codex loop checks the external signal and the latch separately instead of one `turnSignal.throwIfAborted()`. `memoryKillOr` becomes a row of the function, and its existing unit test moves with it. Update the precedence text in `agents/ARCHITECTURE.md` (line 195 and the session adapter section).

- Prerequisites: None. If BI-031 PR-D has merged, record its refusal as the `refusal` fact and move its after-teardown rule into row 4; if not, PR-D does that when it lands.

- Acceptance: "A delivery failure doesn't replace an earlier result", all scenarios; "Memory exhaustion is its own failure", "A write to the dying CLI fails first" unchanged.

- TDD approach: table tests of `TurnEnding` and `turnError` first, against the new module, failing until it exists: one case per row, for each provider. Adapter tests force each order deterministically with the fake CLI and a controllable inbox. Each is marked RED (fails on today's code) or characterization (passes today and guards the new code); the RED gates are the Claude success followed by a held inbox read rejected during the drain, the success-then-refusal after a late inbox failure, the in-flight child failure, the stop-wins write, the output after a refused write, the Codex steer refused before the completion and the Claude drain's child failure after a held read. The cases: provider failure raised first, then a failing inbox read (characterization: both adapters already select the body's error before teardown); a CLI that exits cleanly without a result while an inbox read is held, with the read rejected during teardown after the body has thrown, on both adapters (`agent_result_missing`, a host session `failed`: a characterization that passes today and guards the `body` record);  a failing inbox read first while a success result is already buffered in the CLI's output (characterization); a Claude success first, then a held inbox read rejected during the drain (RED: today `agent_delivery_failed`); a success frame followed by a tool-policy refusal in a later frame, with no delivery failure, still failing as `agent_tool_refused` (a regression guard that the success stays provisional); the same after an inbox-read failure that came after the success (RED: today the abort clears the queued refusal and gives `agent_delivery_failed`); a success frame and a refusal frame written in one chunk after the CLI has closed its stdin and the delivery write has been refused, so they arrive after the child has failed, with the fixture confirming the write separately from the result (`agent_delivery_failed`, where today's code gives `agent_input_closed`; task 3.5 changes it once BI-031 PR-D is in); a Codex successful completion, failed completion and terminal `error`, each buffered before a refused `turn/start` reply and before one with no turn ID, failing as `agent_request_refused` and `agent_protocol_invalid`; a Codex steer write refused before the completion is interpreted (`agent_delivery_failed`, where today's code gives `agent_input_closed`) and one refused during teardown after it (success, as today); a Claude delivery write on the default refusal path, where a refused write fails the child, a valid item whose write the test holds in the app's write buffer until `stopDelivery()` has resolved, then refused by a CLI that closed its input first (`agent_delivery_failed` through `refusedWrite`), and the same order through `runSessionTurn` at the process tier (`src/agents/session/sessions.functional.test.ts`, Claude), pinning the retained `agent_delivery_failed`, the session `interrupted` and the item still pending, where today's code gives `agent_input_closed` and `failed`; both force the order rather than time it, holding the write until the adapter has stopped delivery and failing if the write settles first; a child failure before the delivery's poll (a regression guard; today's result depends on which handler runs first, which the in-flight case below forces); a Codex inbox read held in flight while the body interprets a successful completion and tears down, with the child recording a failure during teardown and the read then rejecting while `stopDelivery()` waits for it (success, as today: the callback checks `succeeded` before the child), and the same held read on Claude after its success frame (the drain records the child's failure, where today's code gives `agent_delivery_failed`); a child failure recorded while the delivery's inbox read is already in flight, with the read then rejecting before the body has observed the child's failure (`agent_frame_capacity`, not `agent_delivery_failed`), forced deterministically with a held poll, through each adapter with the body's read of the child's failure held until the poll has failed, and as a unit test of the loop's recording against a stub child; through the fake CLI without that hold the body reads the failure first, so that version is a characterization; a Claude write refused through the real child, followed by the kernel's kill for memory (`agent_memory_exhausted`, as today); a refused write the delivery handles before the body reads the closed input, held deterministically, on both adapters (`agent_delivery_failed`, as today); a non-zero exit after the success (Claude `agent_process_failed`, Codex a successful turn, both as today); an external cancellation during a delivery failure.

- Verification: `pnpm test:intake` (`session-effort`, the new `turn-error` test), typecheck, lint, format; `pnpm db:intake test:functional`; rebuild the runner image and run `tooling/deployment/tests/dispatch/smoke.sh` in its default mode on a paired guest, output on the PR.

- Risks and decisions: a host session whose provider decided first settles as the provider decided (`failed`, or a successful turn with its undelivered item still pending) rather than `interrupted`; a Claude write refused after stopping won settles `interrupted` with `agent_delivery_failed` rather than `failed` with `agent_input_closed`, deliberately (design, "A refused write, recorded at the write boundary"); the spec delta states both.

- [x] 3.1 Baseline: run `session-effort`, including the memory, inbox-read and delivery-loop tests.

- [x] 3.2 RED: add the `TurnEnding` and `turnError` table tests, the adapter ordering tests above and the process-tier stop-wins regression.

- [x] 3.3 GREEN: implement the record and `turnError`, add the child's failure accessor, record from both adapters, and split the Codex loop's abort check.

- [x] 3.4 Re-run the existing adapter tests unchanged, apart from the `memoryKillOr` unit test, which moves to `turnError`'s row 8 with the same cases; then the fast suite and `src/agents/session/sessions.functional.test.ts` locally (the full process tier runs in CI).

- [x] 3.5 Whichever of this PR and BI-031 PR-D merges second: on the Claude adapter, test a refused write followed by a success, by an earlier authentication failure, by a memory kill with no earlier result, and by the wait expiring; change the output-after-refused-write test from 3.2 to expect `agent_tool_refused`. The fixtures release the CLI's frames (`output-after-refused-write`) or exit cleanly (`stop-wins`) once the test has confirmed the write refusal, independently of teardown; PR-B adds those triggers, and on the default path they leave today's results unchanged, so the current default-path tests keep their regressions; keep the stop-wins adapter test on the path where a refused write fails the child (Codex, or the Claude default refusal mode passed explicitly), and switch the Claude deployed-route stop-wins adapter and process-tier assertions to a successful turn with the item still pending.

- [x] 3.6 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md`.

## 4. Characterize the VM turn-end frames

- PR delivery: PR-C.

- Outcome: tests that pin, for every outcome and field combination, the worker frame `workerFailure` writes and `workerOutcomeError` reads, the final frame `finalFrame` writes and the coordinator reads, and the probe answer and its decoding, passing on today's code. They include the asymmetric cases: a cause on a tool-policy refusal (sent by both, dropped by `workerOutcomeError`, kept by the coordinator), a provider error on a refusal (dropped by the supervisor, kept by the coordinator) and an unavailable resume, characterized per hop as HEAD emits it: the worker frame `{ outcome: 'resume_unavailable' }` and the final frame `{ failure: 'resume_unavailable' }`, with a cause injected into either frame dropped by both readers.

- Scope and approach: a new test file, `intake-server/src/agents/shared-vm/shared-vm-turn-end.functional.test.ts`, driving each hop's encoder and reader through one binding per hop at the top of the file (today `workerFailure` and `workerOutcomeError`, `nativeTurnOutcome` with its callbacks and `finalFrame`) and, for the coordinator, `startSessionBridge` with a guest peer that sends each final frame and probe answer, as the inline peer in `src/agents/shared-vm-terminal.functional.test.ts` does (`tests/support/fake-vm-guest.ts` sends only `{ done: true }` and answers probes with `worker_removed`). It records each frame as a parsed object and each rebuilt error's code, provider error and cause, so the assertions don't depend on the functions' signatures.

- Prerequisites: None.

- Acceptance: design, "One turn-end codec for every hop".

- TDD approach: characterization; the tests pass on today's code and must pass after task 5 with only the per-hop bindings rebound to the codec's encoders and readers.

- Verification: `pnpm test:intake`.

- Risks and decisions: none.

- [x] 4.1 Enumerate today's outcomes, provider error shapes and causes from `journal.ts`, `worker-outcome.ts`, `native-outcome.ts`, `guest-turn.ts` and `coordinator.ts`.

- [x] 4.2 Write the characterization tests for the worker, final and probe hops, including the asymmetric cases.

- [x] 4.3 Show one test discriminates by temporarily dropping the cause in `finalFrame`, restoring the file from a backup copy, not from git.

## 5. One turn-end codec

- PR delivery: PR-C.

- Outcome: `agents/shared-vm/turn-end.ts` holds `TurnEnd`, `turnEndOf`, the shared field normalization, and one encoder and reader per envelope with that envelope's own emission and acceptance rules (the design's table); the tool worker, guest supervisor and coordinator use only it; a dropped field logs `turn_end_field_dropped`.

- Scope and approach: as the design describes. `nativeTurnOutcome` returns a `TurnEnd` and loses its two callbacks; `settledFailure` and the coordinator's inline decoding go; `worker-outcome.ts` is folded in or kept as the worker envelope; `turnEndOf` gives an unavailable resume no cause, as neither hop emits one today. If BI-029 PR-C has merged, move its trailer into the codec as its own optional frame type, never a field of the worker or final envelope, keeping each rule where the design's BI-029 table puts it: the terminal frame sent unchanged and settled from alone; the trailer sent only on a turn that negotiated it (the greeting capability and `{ command, capture_ms }` envelope, and the tool-worker image-label opt-in); the schema and 4 MiB check in the trailer encoder; the bounded reader that owns the socket after the terminal result is latched, waiting at most 500 ms and dropping only the capture on a late or corrupt trailer; the invalid-record and withheld-route drops in that reader; no trailer on the probe, journal or replay; and its `raw_output_dropped` event and reason codes. Update the agents architecture where it describes the hops.

- Prerequisites: task 4.

- Acceptance: task 4's tests pass with only their bindings rebound; design, "One turn-end codec for every hop".

- TDD approach: refactor under characterization; table tests of the codec's functions are written first against its interface, including each dropped-field reason and its event, with no value logged.

- Verification: fast suite with task 4's tests and the existing `shared-vm-worker-outcome`, `shared-vm-tool-client` and `shared-vm-journal` tests; the `shared-vm-native-outcome` tests migrated to assert the returned `TurnEnd` in place of the string and callbacks, including that a pending reap still escapes; typecheck, lint, format; `pnpm db:intake test:functional` (`intake-server/tests/system/process/agents/shared-vm-terminal`); rebuild the runner image and run the smoke default mode.

- Risks and decisions: none. BI-029's task 4 supports either order (design, "Order against BI-029 and BI-031").

- [x] 5.1 Write the codec's table tests against its interface, per envelope; if BI-029 PR-C has merged, test each trailer rule at the encoder or reader that runs it, through a real `Frames` pair: an unchanged terminal frame on a negotiated turn, no trailer on an unnegotiated one, and a stalled or corrupt trailer leaving the latched outcome unchanged. At both receiving hops, the guest supervisor and the coordinator, the trailer is held behind a barrier and the test shows the terminal result already returned or thrown before releasing it; at the coordinator, a worker shutdown forced in that gap loses only the capture, and the runner classifies the known failure rather than `agent_worker_interrupted`.

- [x] 5.2 Implement `turn-end.ts` and move each hop onto it.

- [x] 5.3 Run task 4's tests with their bindings rebound, the existing tests unchanged, and the migrated `shared-vm-native-outcome` tests.

- [x] 5.4 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md`.

## 6. Journal the turn's detail

- PR delivery: PR-D.

- Outcome: a failed turn's fields are written to `<attemptId>-<turn>.detail` before its outcome line; a failed detail write falls back to the legacy entry; the probe answer and a replayed command carry them; the coordinator rebuilds the same error as from the final frame. Older guests behave as today. An older coordinator ignores the detail on a probe answer, as today; on a first report or a replayed command with detail it decodes the final frame as today, so it keeps a memory cause and requeues a replayed admission timeout while its retries remain (design, compatibility table).

- Scope and approach: `agents/shared-vm/journal.ts` (`journalTurnEnd` takes and returns a `TurnEnd`; `journalTurn` keeps its string API as a wrapper; `recordedEnd` replaces `recordedOutcome`; `MAX_JOURNAL_DETAIL_BYTES`; publication through a temporary file, `fsync`, rename and directory `fsync`, with readers opening only the final name; an injectable file-operations parameter; the `journal_detail_unavailable` event), `guest-turn.ts` (probe answer, replay), the codec's probe and journal envelopes, and the coordinator's probe branch. The journal file's bytes don't change. Update the memory paragraph in `agents/ARCHITECTURE.md` and the journal paragraph of `tooling/deployment/README.md` (lines 233–235).

- Prerequisites: task 5.

- Acceptance: "A turn recovered from the guest's journal keeps its cause", all scenarios; "Memory exhaustion is its own failure", "The final report is lost"; `shared-vm-execution` "Guest-reported provider error", all scenarios.

- TDD approach: the process-tier probe test with a cause, and the journal unit tests, written first; they fail on today's code because a recovered failure has no cause and no detail record is written.

- Verification: `pnpm test:intake` (`shared-vm-journal`, the codec tests), `pnpm db:intake test` (a recovered admission timeout driven from a probe answer through the coordinator's probe decoding and requeued as a startup timeout), `pnpm db:intake test:functional` (`intake-server/tests/system/process/agents/shared-vm-terminal`); typecheck, lint, format; rebuild the runner image and run the smoke default mode. The lost-report path on a real VM is covered only by the process tier's inline guest peer; the PR says so and registers the limit (6.6).

- Risks and decisions: BI-031 PR-D modifies the same requirement; whichever syncs second merges the two blocks as the design describes.

- [ ] 6.1 Baseline: run `shared-vm-journal`, `shared-vm-guest-claim` and `intake-server/tests/system/process/agents/shared-vm-terminal`.

- [ ] 6.2 RED: add the tests.
  - [ ] 6.2.1 Journal: the detail record precedes the outcome; the journal file is exactly `digest\noutcome\n`; a probe and a replay return the detail; a missing detail gives the outcome alone with no event, as for an older guest's entry; oversized, malformed, other-digest and unregistered details give the outcome alone with the event; a stop after the detail and before the outcome needs reconciliation. Fault injection at each publication step (create, write, file `fsync` after all bytes were written, rename, directory `fsync`): the outcome line is still appended, `journal_detail_unavailable` is logged with the step, no file is left at the final name, and both the probe and a replayed command return the outcome alone; after a directory `fsync` failure the result follows only what is at the final name when read: a removal that fails leaves a record the probe and a replayed command both read, with its cause; that name then removed, as a crash that loses it would, gives both the outcome alone with no event; a removal that succeeds but whose directory `fsync` fails, with the record then restored at the final name, as a crash undoing the removal would, gives both the cause; a leftover `.tmp-` file with a valid record is ignored; an abort fired while the detail write is pending still leaves a complete entry; a partial outcome-line append leaves the entry needing reconciliation, with or without a detail record; a full outcome-line append whose `fsync` fails propagates the error, and a probe reads the entry as complete (the known limit in the design).
  - [ ] 6.2.2 Probe, process tier: the inline guest peer in `shared-vm-terminal.functional.test.ts` answering with a cause only (`agent_memory_exhausted`) stores that cause in `resources`; one answering with a provider error only stores it in `provider_network`; one answering with both keeps both fields, and its stored category equals the one the same fields give through the final frame in the same file, compared rather than written as a literal, so the test holds whichever of PR-A and PR-D merges first; one answering with neither stores a generic failed turn.
  - [ ] 6.2.3 PG: a probe answer carrying `terminalOutcome: agent_turn_failed` and `cause: agent_admission_timeout`, not an already-built error, passes through the coordinator's probe decoding and is requeued as a startup timeout.
  - [ ] 6.2.4 Replay: a re-sent command whose entry has a valid record gets a final frame with the first report's outcome, cause and provider error, compared field by field for those three only; separately, once BI-029 PR-C is in, a negotiated live report sends a `{ raw_output }` trailer after its terminal frame, a probe answer sends none, and a command replayed to a completed entry in a negotiated `{ command, capture_ms }` envelope with a live cutoff runs no turn and sends no trailer; through the coordinator's final-frame decoding, which task 4 pins as unchanged and so stands for an older coordinator's, a replayed `agent_admission_timeout` cause is requeued as a startup timeout while retries remain and fails with `agent_admission_timeout` once they are spent (design, "Replay detail is not gated by the coordinator's version").

- [ ] 6.3 GREEN: write and read the detail record and carry it in the probe answer.

- [ ] 6.4 Extend `guest-restart.sh`: the candidate image writes a failed entry with detail through `journalTurnEnd`, and the rollback image reads it through `journalTurn`, getting `agent_turn_failed` with an `execute` that throws if called. Run it and `journal-recovery.sh` unchanged otherwise on a qualification VM, against the candidate and the previous image, with output on the PR.

- [ ] 6.5 Rebuild the runner image, run the smoke default mode and attach its output; update `agents/ARCHITECTURE.md` and the deployment README.

- [ ] 6.6 File the known issue for the deferred limit (design, Risks): a real paired guest recovering detail after a dropped connection is untested, since only the process tier's inline guest peer drops the report. Priority Medium; area `src/agents/shared-vm-terminal.functional.test.ts` and `tooling/deployment/tests/`; direction, a qualification run that drops the connection after a failed turn on a real paired guest and checks the stored cause. List its ID in the PR body.

## 7. Name the cause in the decoder's summary

- PR delivery: PR-E.

- Outcome: `media-main.ts` prints a one-line summary naming the stopped error's code, errcode or name and its message, or an unknown reason, after the unchanged JSON line; control characters in it are escaped.

- Scope and approach: `stopSummary(report)` in `media/stop-report.ts`; `dev/media-main.ts:48`; the sentence in `intake-server/ARCHITECTURE.md` (line 17).

- Prerequisites: None.

- Acceptance: design, "The decoder summary names the cause".

- TDD approach: tests in `stop-report.functional.test.ts` for each report shape and for a message with newlines, a carriage return, an escape sequence and a C1 control, and the existing child-process test's expected output: one JSON event line followed by exactly one summary line, also for a multiline error message; all failing on today's fixed text.

- Verification: `pnpm test:intake` (`decoder-stop-report`), typecheck, lint, format.

- Risks and decisions: none.

- [x] 7.1 RED: add the summary tests and update the child-process test's expected line.

- [x] 7.2 GREEN: add `stopSummary`, escaping control characters, and use it in `media-main.ts`.

- [x] 7.3 Update `intake-server/ARCHITECTURE.md` and run the verification commands.

## 8. Fail a session that keeps crashing

- PR delivery: its own PR, for [#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527). It replaces draft #822's rule and none of its other changes.

- Outcome: the third crashed turn in a row settles the session `failed`, so the wake sweep stops running it (design, "A session that keeps crashing fails").

- [x] 8.1 RED: `crashed-turns.integration.test.ts` reproduces the repeated wakes, with a seeded sequence of turn endings and messages.

- [x] 8.2 GREEN: migration `0100`, `crashedTurnsAfter` and the limit in settlement.

- [ ] 8.3 Reviewed, CI green and merged; #527 closed and draft #822 closed as replaced.

## Delivery evidence and lifecycle follow-up

For each PR, before publication: update `notes.md` with departures and surprises, obtain an independent read-only review of the exact head and fix findings until clear, and attach evidence to the PR description (collapsed when three or more items). After publication: wait for green CI, then merge.

- [x] PR-A reviewed independently at its exact head, PG results attached, CI green, merged. Merged as `b9bf8ea8` ([#487](https://github.com/MitchReyno/InvenTree-Importer/pull/487)); the round-3 fixes and the merge of `main` were reviewed after the merge (see notes.md, PR-A post-merge review).
- [x] PR-B reviewed independently at its exact head, smoke output attached, CI green, merged. Merged as `46f0afa9` ([#512](https://github.com/MitchReyno/InvenTree-Importer/pull/512)); the round-3 fixes were reviewed after the merge (see notes.md, PR-B post-merge review).
- [x] PR-C reviewed independently at its exact head, smoke output attached, CI green, merged. Merged as `fc48c0fa` ([#529](https://github.com/MitchReyno/InvenTree-Importer/pull/529)); the round-3 fixes and both merges of `main` were reviewed after the merge (see notes.md, PR-C post-merge review).
- [ ] PR-D reviewed independently at its exact head, PG, process and smoke results attached, CI green, merged.
- [x] PR-E reviewed independently at its exact head, CI green, merged. Merged as `0417e2dd` ([#486](https://github.com/MitchReyno/InvenTree-Importer/pull/486)); the round-3 fixes were reviewed after the merge (see notes.md, PR-E post-merge review).

Two steps after the five PRs, owned outside them:

- [ ] Status closeout, a docs-only change raised once all five merges are evidenced (each PR's merge commit recorded here): set BI-032's status in `.openspec.yaml` to Done, and check that #1180 is closed.
- [ ] Sync the delta into the main specs and archive the change, when authorized: run `pnpm openspec:overlap --change bi-032-name-agent-failure-causes` first and resolve what it reports, reconciling "Memory exhaustion is its own failure" with BI-031's delta if that has synced first, and dropping the scenario "No relay for a route without tools or a subscription", since a synthetic session has no VM route (see notes.md, BI-077); then repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.
