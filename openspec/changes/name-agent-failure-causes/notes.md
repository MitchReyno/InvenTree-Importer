# Notes

## 2026-12-07T19:40+11:00 — Review scope and bar

**Scope.** How an agent turn's failure is decided, carried and described:

- the precedence of provider result, child failure and delivery failure (inbox read or refused write) in both session adapters, in every ordering of those events with stop, teardown, cancellation and a memory kill;
- a VM turn's outcome, provider error and cause through the worker frame, final frame, probe answer, command replay and journal detail record, across guest and coordinator versions, with BI-029's raw-output trailer kept separate;
- journal detail publication and every crash or fault point in it;
- the category and guidance of each failure code, and the two typed no-connection failures;
- the development decoder's summary line.

**Non-goals.** `AgentChild`'s own failure rules and the runner's settlement overrides (BI-031); raw-output capture, redaction and storage (BI-029); which states resume after a VM crash; new categories or codes; rewriting stored failures; the BI-034 overlap on "A turn without a free VM connection goes back to the queue".

**Blocking bar.** A plan defect that, implemented as written, gives a defect a real operator or caller reaches in normal use on the deployed path (host sessions, VM tool and subscription turns, the journal probe, mixed guest and coordinator versions during an upgrade), or that makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The development decoder summary and test fixtures get a lower bar: only a defect that misleads a developer about the stop reason, or a test that can't fail, blocks.

**Shared classes of finding.** Rounds 1 to 9 kept hitting six classes; the design states each once as a rule under [Plan-wide rules](design.md#plan-wide-rules): unchanged-result claims not checked in every ordering (rounds 2, 6, 8); stale samples of a recorded failure (rounds 7, 8); recovery promised from unconfirmed effects (rounds 4, 6, 7); mixed-version claims not split by hop (rounds 7, 8, 9); tests asserting fields or literals the spec or merge order doesn't fix (rounds 6, 8, 9); a contradicted main-spec requirement without a delta (round 6).

**Open items.** Out-of-bar cases the plan leaves open, registered as known issues for defects in today's code: #422, #423 and #424 (renumbered from draft ids 032, 034 and 043), and trunk's #420, which covers the old draft 033 (see the entries below). One limit of this plan is deferred rather than registered: a real paired guest recovering detail after a dropped connection is untested (task 6.6). Overlapping entries: #390 and #391 (intermittent memory-kill test failures in `agent-child.test.ts` and `session-effort.test.ts`, which PR-B's adapter tests extend) and #392 (an intermittent catalogue test, unrelated to this change's code).

## 2026-12-07T19:50+11:00 — Scoped review round 1 (at 990860ab)

Seven blocking findings and one Low. All held against the code; none was rejected.

| # | Finding | Decision |
| --- | --- | --- |
| 1 | A VM turn's failed host inbox read never reaches the precedence function: the coordinator throws before replying (`coordinator.ts:955–960`), closes the connection, and the guest skips its outcome line (`guest-turn.ts:188`, `journal.ts:68–69`) | Inbox arbitration limited to host sessions in the spec, design and tasks; the VM gap registered as #424 (then #428) rather than adding a versioned reply across both relay paths. The scenario "Reading the inbox fails while the CLI is killed for memory" was a VM scenario that only held at adapter level, so it is removed; the adapter test stays as a row-8 guard |
| 2 | The worker frame emits `cause: 'agent_unknown'` on `resume_unavailable` and the final frame none (`worker-outcome.ts:15–33`, `native-outcome.ts:34–35`) | `turnEndOf` gives an unavailable resume no cause; the worker encoder keeps the legacy cause as an explicit exception; characterization per hop |
| 3 | The provider-first ordering is already green on HEAD (`session-adapters.ts:316–321, 614–617`) | It becomes a characterization test; the spec scenario says "as before"; the RED gates are the orderings that do change |
| 4 | The memory test's non-memory contrast expects `provider_network` for a wrapped `agent_process_failed` (`session-failures.test.ts:180–184`) | Memory assertions unchanged; the contrast moves into the category table expecting `interrupted` |
| 5 | `shared-vm-native-outcome` tests assert the string return and callbacks PR-C removes | Those tests are migrated to assert the returned `TurnEnd`; task 4's characterization uses per-hop bindings so only they are rebound |
| 6 | Missing detail was both logged (spec) and silent (design, tasks) | Split: absent is silent, present but invalid logs the event |
| 7 | The no-trailer replay test didn't require a negotiated replay | The journal-hit branch suppresses capture whatever cutoff arrives; the test replays in a negotiated envelope with a live cutoff |
| Low | #417 (now #422) and the real-VM lost-report limit marked Planned without a fixing task | Both marked Open |

### Rule 5 sweep

Every task step that says a test stays unchanged, or is RED before the change, checked against the existing test file and today's code:

- Task 1, "the memory test is unchanged": did not hold (finding 4); fixed. PG tiers `tests/integration/pg/agents/startup-timeouts`, `tests/integration/pg/agents/turn-capacity`, `tests/functional/pg/agents/session-failures` and the process `sessions` tests: none asserts a category for the five remapped codes (search: `agent_output_capacity|agent_frame_capacity|agent_process_failed|agent_input_closed|agent_delivery_failed` and `provider_network` under `intake-server/tests` and `frontend/src`); holds. Frontend fixtures use `provider_network` only with `agent_turn_failed`; "frontend tests run unchanged" holds. The RED for the five remaps and the VM causes holds against `failure-model.ts:12–46, 204–215`.
- Task 2, RED "failing with `agent_unknown`": holds; both sites throw an untyped `paired_guest_unavailable` and no test asserts that message. Busy-route and no-relay tests unchanged: holds.
- Task 3, RED cases: provider-first did not hold (finding 3); the before-poll child failure is not forced today, so it is now a regression guard, with the in-flight case as the RED gate. Holding RED: Claude success then a held inbox read rejected in the drain; success then refusal after a late inbox failure; the in-flight child failure; the stop-wins write (unit and process tier). Characterization, passing today: the buffered-success delivery-first case, the later refusal without delivery failure, the queued refusal with a refused write, the Codex start-reply cases, the Codex steer cases, the Codex held read during teardown (`session-adapters.ts:590–623` breaks before the flag is read), the external cancellation. "Existing adapter tests unchanged" held except the `memoryKillOr` unit test, which imports the function the change removes; now stated as moved to row 8. The `deliveryLoop` unit test at `session-effort.test.ts:321` holds while recording stays in the adapters' callbacks.
- Task 4, "pass unchanged after task 5, apart from imports": did not hold for direct calls to functions the codec replaces; now per-hop bindings rebound in task 5. Its resume case was wrong (finding 2); fixed.
- Task 5, existing tests unchanged apart from imports: held for `shared-vm-worker-outcome`, `shared-vm-tool-client` and `shared-vm-journal` (their functions keep their signatures), not for `shared-vm-native-outcome` (finding 5); fixed.
- Task 6, RED: holds; today the probe branch reads only `terminalOutcome` (`coordinator.ts:1220`), replay frames carry no detail (`guest-turn.ts:164`) and `journalTurnEnd` doesn't exist. The missing-detail case was inconsistent (finding 6); fixed.
- Task 7, RED against the fixed summary text: holds (`media-main.ts:48`).

### Pre-review impact check

- Readers of the changed rules: the spec's precedence requirement and its scenarios, the design's Accepted and Risks bullets, task 3's TDD list and the PR-B row; all updated to host inbox reads. The VM side's readers (`coordinator.ts` `nextDelivery`, the guest journal abort check) are unchanged and named in #424 (then #428).
- Siblings, found with `grep -n inbox` and `grep -n resume_unavailable` and `grep -n "capture_ms\|no cutoff"` over the change's Markdown: every inbox match now says host or is a test description of a host adapter; every `resume_unavailable` match agrees with the per-hop frames; every replay-trailer match says the journal-hit branch suppresses capture.
- Moved: the `memoryKillOr` test moves to row 8; the non-memory category contrast moves to the category table; nothing runs in a different order.
- Set and cleared: no persisted state changes; the journal detail record's lifecycle is unchanged.

### Open items

#422, #423 and #424 (renumbered from draft ids 032, 034 and 043) and trunk's #420 (covering the old draft 033), and the deferred real-VM lost-report limit (task 6.6).

## 2026-12-07T19:57+11:00 — Scoped review round 2 (at 316a350c)

Four blocking findings and one Low; all held and were fixed.

| # | Finding | Decision |
| --- | --- | --- |
| 1 | The round-1 resume fix rested on a wrong reading. `SessionResumeUnavailable` extends `NativeSessionError` with code `resume_unavailable` (`session-adapters.ts:47–51`, checked directly), so `failureCauseCode` returns `resume_unavailable` and `workerFailure` omits the cause (`worker-outcome.ts:28–33`) | The characterization is pinned to what HEAD emits: worker `{ outcome: 'resume_unavailable' }`, final `{ failure: 'resume_unavailable' }`, and an injected cause dropped by both readers. The legacy worker exception is removed. Round 1's sweep line on task 4's resume case and its `resume_unavailable` impact-check line were wrong for the same reason |
| 2 | A late inbox failure could take the latch after the body had already thrown `agent_result_missing` and flip a host `failed` to `interrupted` | Another case of rules 1 and 2. The body's own error is recorded as source `body` in the adapter's `catch`, before teardown awaits the delivery, which is when both adapters select it today (`session-adapters.ts:310–332, 611–623`); row 6 maps it. A held-read regression on both adapters, a characterization that passes today |
| 3 | The stop-wins expectation flips once BI-031 PR-D makes Claude operator writes wait for the exit | Another case of rule 5. The stop-wins test stays on the default refusal path; task 3.5 switches the Claude deployed-route adapter and process assertions to success with the item pending, whichever merges second |
| 4 | The trailer test passed even if a receiver waited for the trailer before classifying | Another case of rule 5. At both receiving hops the trailer is held behind a barrier and the terminal result must be observable before release; at the coordinator a shutdown in that gap loses only the capture |
| Low | The real-VM lost-report entry (then #420) named `tests/support/fake-vm-guest.ts`, which answers probes with `worker_removed` | The entry and the plan now name the inline peer in `src/agents/shared-vm-terminal.functional.test.ts` |

### Pre-review impact check

- Readers of the latch: the `TurnEnding` source table, the mapping table and the turn-error tests. Adding `body` leaves rows 1 to 5 and 7 to 8 as they were: a delivery that aborted the turn is recorded before the body's resulting error, so row 3 still wins there, and a child failure the drain reads is recorded as `child` before the `catch` runs.
- Siblings, found with `grep -n "resume_unavailable"`, `grep -n "stop-wins\|stopDelivery"`, `grep -n "trailer"` and `grep -n "fake guest\|fake-vm-guest"` over the change's Markdown and the register: each match now agrees with the fix. Task 4's coordinator characterization named `fake-vm-guest.ts`, which sends only `{ done: true }`; it now uses a peer that sends each final frame and probe answer.
- Nothing moved, and no persisted state changed.

## 2026-12-07T20:30+11:00 — Register holds only defects in merged code

Trunk moved the register to one file per entry and took #417 to #419, and the project rule now registers only defects in merged code. Each entry this branch had added was checked against today's code:

| Old ID | Decision | Evidence in today's code |
| ------ | -------- | ------------------------ |
| #417 | Registered as #420 | `journal.ts:70–71`: a full outcome-line append whose `fsync` fails propagates the error, but the entry reads as complete |
| #418 | Registered as #421 | `child.ts:120` and `child.ts:199–206`: a refused stdin write fails the child and clears its queued frames |
| #419 | Registered as #422 | `failure-model.ts` gives `agent_request_refused` `provider_network` for every Codex request, local ones included |
| #420 | Deferred to task 6.6 | Journal detail recovery doesn't exist yet, so recovering it on a real paired guest is a limit of this plan. A qualification run that drops a real guest's connection mid-turn needs a fault hook in the deployment scripts, out of proportion to PR-D; PR-D adds the register entry |
| #428 | Registered as #423 | `coordinator.ts:955–960, 1031` throws before replying to a failed inbox read; `guest-turn.ts:188` and `journal.ts:68–69` then skip the outcome line |

## 2026-12-07T20:45+11:00 — Renumbered after #337 merged

#337 merged trunk's #420 and #421, so the entries this branch had taken as #420 to #423 moved:

| Before | After | Why |
| ------ | ----- | --- |
| #420 (outcome-line `fsync`) | #422 | Next free ID |
| #421 (late refused Claude write) | Folded into trunk's #420 | Same defect: the refused stdin write fails the child and clears its queued frames (`child.ts:120`, `child.ts:199–206`), and the same fix, BI-031's `awaitExit`. #420's impact now names the lost later failure and task 3.5 |
| #422 (`agent_request_refused`) | #423 | Next free ID |
| #423 (VM inbox read) | #424 | Next free ID |

The table in the previous entry gives the IDs as they stood then.


## 2026-12-09T13:15+11:00 — PR-A implementation (tasks 1 and 2)

Built on `fix/name-agent-failure-causes-categories` from `main` at `aeda3e6c`. Departures and decisions:

- **The provider error that keeps a failed turn `provider_network` is the one the diagnostic retains.** `sessionFailure` works out the retained provider error first (it needs the context's provider) and `described` checks that, so a stored record never claims a provider failure it doesn't show. The design says "a turn with a provider error"; in practice the two differ only for a failure with no provider in its context.
- **`noConnection` is written as "subscription without tools needs a sign-in, any other route has no VM connection"**, one branch in place of the tool-worker and fallback branches. Same results for the tool and subscription routes as before.
- **One more test than the plan lists.** `intake-server/tests/functional/pg/agents/session-failures` gains a read of a diagnostic stored before a remap (`agent_frame_capacity` in `provider_network`), through the details endpoint and the session list, for the scenario "A failure stored before the change". The fast test only shows such a record still validates.
- **The admission-timeout guard is host-only in the guard test.** A wrapped `agent_admission_timeout` is covered by the per-cause test, which compares every wrapped cause with the same code on a host; the runner stores the VM case under its own code once retries are spent, which `intake-server/tests/integration/pg/agents/startup-timeouts` covers.
- **The closed-connection test has one timed margin.** The guest half-closes and waits for its socket to close, which needs the coordinator to have ended its side; the test then waits 100 ms for the coordinator's socket to be destroyed before the command is sent. Nothing else exposes the claimed socket's state.
- **Running single PG and process files.** `pnpm db:intake test` passes no file arguments, so the named files were run through a local, uncommitted script that starts the test server with `scripts/test-pg.cjs`'s `ensureTestPg` and runs `tsx --test` with the same environment as `dev-services.cjs`.
- **Code description wording** (the plan leaves it to the PR): `agent_process_failed` reads "The provider CLI stopped before the turn finished." with "Resume the session, or run the step again. If the CLI stops the same way, review what the session was doing."

Pre-review impact check:

- Readers of the category table and `described`: `sessionFailure` only; `failures.ts` reads stored diagnostics and never recomputes a category; the frontend shows the stored category and guidance. Search `git grep -n "sessionFailure(\|described(\|\bcategories\b" -- src` in `intake-server`: `failure-model.ts` itself and three calls of `sessionFailure` in `session-runner.ts` (lines 497, 1036, 1302), none of which branches on a category; `retainedCause` reads the table's keys only, which are unchanged.
- Siblings of the untyped error: `git grep -n "paired_guest_unavailable"` matched the two sites in `coordinator.ts` and nothing else; both now throw `agent_vm_unavailable`. `git grep -n "new Error('" src/agents/shared-vm/coordinator.ts` lists the other untyped throws (`protected_hosts_required`, `turn_child_recorder_required`, and greeting, frame and peer validation errors such as `runner_protocol_mismatch` and `invalid_provider_identity`); they are configuration or protocol faults, not a missing connection, and outside this task.
- Moved: the memory test's non-memory contrast moved into the category and cause tests, expecting `interrupted` and the new guidance. Nothing runs in a different order.
- Set and cleared: no persisted state changes; stored diagnostics keep their category.

Open items: none new. Task 1.5's results went on the PR, [#487](https://github.com/MitchReyno/InvenTree-Importer/pull/487).

## 2026-12-09T13:24+11:00 — PR-A review round 1 (at 5a8bedf5)

Three blocking findings and three Lows; all held and were fixed.

| # | Finding | Decision |
| --- | --- | --- |
| 1 | `agent_process_failed`'s recovery offered "Resume the session" on the VM, where the outer `agent_turn_failed` settles `failed` and can't resume | Recovery now reads "If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing."; the test pins the summary and recovery as literals on both routes |
| 2 | The provider-error test passed with the `keptProviderError` guard removed: its fixture had no cause | A fixture with an `overloaded` provider error and an `agent_frame_capacity` cause: both fields survive, the category is `provider_network` and the guidance is the hand-written provider text. Mutation (guard removed, on a copy restored from a backup and confirmed with `cmp`): the test fails, 14 pass 1 fail |
| 3 | The remap test took its expected text from the implementation, so `resources` with the provider text would pass | A test pins hand-written `resources` guidance for `agent_frame_capacity` and `agent_output_capacity` on host and VM; the host/VM equality test stays. Mutation (`resources` given the provider text): that test fails, 14 pass 1 fail |
| Low | The pre-send regression waited a fixed 100 ms after the guest's close | The test captures the coordinator's side of the connection through the `net.server.socket` diagnostics channel and releases `recordChild` only once it has closed, which follows the TLS socket's destruction. Passed 5 of 5 runs; with the pre-send check reverted to the untyped error it fails with `paired_guest_unavailable` |
| Low | Tasks 1.4 and 2.4 overstated the verification | Each now says exactly what ran (the wrapped VM admission-timeout retry case, `intake-server/tests/integration/pg/agents/turn-capacity`'s busy route, only `intake-server/tests/system/process/agents/concurrent-relay-turns` from the process tier) and leaves the rest to CI |
| Low | The deployment README missed the pre-send disconnect on a subscription route; the proposal's "every route without a relay" dropped the sign-in exception | Both qualified |

Shared cause of findings 2, 3 and the Low on the regression: rule 5, a test whose expectation came from the code under test or from timing. The fix applies the rule to every test this PR added: expected guidance is written out where a category's text is the point (`RESOURCES_GUIDANCE`, `PROVIDER_GUIDANCE`, the CLI-stopped text, the two guards), and the equality tests stay only where the requirement is "as a host turn would".

Pre-review impact check:

- Readers of the changed recovery text: `sessionFailure` only; no test elsewhere asserts it (`git grep -n "Resume the session\|can be resumed"` in `intake-server` and `frontend`: the description and the new test).
- Siblings: other own-guidance recoveries (`agent_profile_retired`, `agent_admission_timeout`, `agent_memory_exhausted`, `agent_vm_unavailable`) say "run the step again" and promise no resume; unchanged.
- The `net.server.socket` subscription is per test and removed in `t.after`; it reads sockets, never changes them.
- No persisted state or ordering changed.

## 2026-12-09T13:41+11:00 — PR-A review round 2 (at a33d952a)

Two blocking findings and one Low; all held and were fixed. Both blocking findings repeat round 1's classes: advice the system can't honour (round 1 finding 1) and expectations taken from the code under test (round 1 findings 2 and 3, plan-wide rule 5).

| # | Finding | Decision |
| --- | --- | --- |
| 1 | `interrupted`'s recovery ("Wait until the process is confirmed stopped before explicitly resuming or starting fresh.") reaches a direct `agent_input_closed` and a VM-wrapped `agent_delivery_failed` or `agent_input_closed`, which settle `failed` and can't resume (`session-runner.ts` settlement; `RESUMABLE`) | The category's recovery now reads "Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one." Settlement is unchanged |
| 2 | The category table and the VM test took their expected guidance from the implementation | Fixed by rule, below |
| Low | `design.md`'s verification said `intake-server/tests/integration/pg/agents/startup-timeouts` covers the requeue on both routes | Now says it drives the wrapped VM error only, and the host's unwrapped timeout is checked for its text only, as task 1.4 does |

**The rule, applied to the whole class.** Every failure whose guidance this PR sets or newly reaches is a row in `session-failures.test.ts`. The table is a diagnostic assertion over fixture states, not a settlement test: each row's state is written in the test from reading `session-runner.ts`'s settlement, and the test checks only the diagnostic `sessionFailure` builds. The rows are the five remapped codes on a host (`agent_process_failed` and `agent_delivery_failed` recorded as `interrupted`, the other three `failed`) and every code as a cause wrapped in `agent_turn_failed` by a VM guest, recorded as `failed`; the wrapped admission-timeout row builds the wrapper even though the runner requeues that failure and stores its direct code. The direct `agent_cancelled`, `agent_worker_interrupted` and `agent_reap_pending`, whose shared text also changed, are checked by the all-codes table only, not as rows. Each row asserts hand-written summary and recovery (`CATEGORY_GUIDANCE` for all ten categories, `OWN_GUIDANCE` for the five codes with their own), that no row has another category's guidance, and that any resume advice is either for a resumable state or explicitly conditional. The all-codes table also compares each code with the hand-written text, so no expectation comes from a first result any more. Only two texts mention resuming, `interrupted`'s and `agent_process_failed`'s, and both are now conditional.

**Why the category text rather than own guidance for the two codes.** A wrapped `agent_cancelled` reaches `interrupted`'s text on a `failed` session as well, so own guidance for `agent_input_closed` and `agent_delivery_failed` would leave the same defect on that row. The direct `agent_cancelled`, `agent_worker_interrupted` and `agent_reap_pending` therefore get the new sentence too: the same advice, with resuming made conditional and "wait until the process is confirmed stopped" kept. No other category's text changed.

Mutations, each on a copy restored from a backup and confirmed with `cmp`:

- `descriptions.interrupted` given the provider-network text: the all-codes table and the settlement-row test fail (14 pass, 2 fail).
- `interrupted`'s recovery made unconditional again (the old text): the same two fail.
- `agent_process_failed`'s recovery made unconditional: those two and the CLI-stopped test fail (13 pass, 3 fail).

In the second and third, the hand-written text assertion fires before the resume check in the same row, so the mutations show the rows fail, not which assertion would catch an unconditional text written into the expectations too.

Pre-review impact check:

- Readers of the changed `interrupted` text: `sessionFailure` only. `git grep -n "confirmed stopped before\|explicitly resuming or starting fresh"` finds nothing left in the repository, so no test, fixture or document quotes the old sentence; stored diagnostics keep the text they were stored with.
- Siblings: every category and own recovery was checked for resume advice (`git grep -n -i "resum" -- intake-server/src/agents/failure-model.ts`): only `interrupted` and `agent_process_failed` mention it, both conditional now. The settlement-row test checks every row against the rule, so a future text that offers resuming unconditionally fails there.
- Nothing moved and no settlement changed (`session-runner.ts` untouched).

Open items: [#484](https://github.com/MitchReyno/InvenTree-Importer/issues/484), the synthetic-lead random-sequence test timing out at 60 s under load (seen in round 1's fast-suite run; it passed alone). It is unrelated to this change's code.

## 2026-12-09T14:05+11:00 — PR-A review round 3 (at cc4445b2)

One blocking finding and one Low; both held and were fixed. This is the last round under the stopping rule; the finding is in a test, not in production behaviour.

| # | Finding | Decision |
| --- | --- | --- |
| 1 | The untyped VM failure test compared its guidance with another `sessionFailure` result, so `internal` given the provider text passed; no table covered `agent_unknown`, and the raw-text check looked for a string the tested call never received | The test now drives `nativeTurnOutcome` with a policy step that throws an ordinary `Error` carrying a sentinel, rebuilds the failure from the reported outcome and cause as the coordinator does (`retainedCause`), and asserts `agent_unknown` as the retained cause, `CATEGORY_GUIDANCE.internal` and no sentinel in the diagnostic. `agent_unknown` is a VM row of the settlement table, and the all-codes table checks an untyped `Error` and `agent_unknown` against the written text. Mutation (`internal` given the provider text, on a copy restored and confirmed with `cmp`): three tests fail, 14 pass |
| Low | The delta said every other code keeps its guidance, though the shared `interrupted` text changed for worker interruption, cancellation and reap-pending; round 2's notes described the settlement table as covering settlement | A new requirement, "Resume advice is offered only where a session can resume", with a scenario for the VM case and one for the shared text (split out because the categories requirement grew past the validator's length limit); the proposal and task map list it. Round 2's paragraph now calls the table a diagnostic assertion over fixture states and names what it leaves out |

**Sweep for expectations taken from the code**, by `grep -n "assert.*sessionFailure(\|guidance(host)\|host\.\(summary\|category\|recovery\)"` over both test files: the memory test's cause summary came from a second `sessionFailure` call and now uses the written memory text; the VM-cause test's cause summary came from the host result and now uses the written text; the overloaded test's comparison with a cause-less failed turn was dropped in favour of the written provider text it already asserted. What remains compares the VM route with the host route, which round 1 asked to keep, and whose host side the all-codes table checks against written text.

Merged `origin/main` at `5db711df` (#479: known issues moved to GitHub issues and the claim tool removed) without conflicts.

Pre-review impact check: the test-only changes read `nativeTurnOutcome` and `retainedCause` without changing them; no source changed in this round. The spec split moves the resume rule into its own requirement and changes no other requirement's text.

Open items: [#484](https://github.com/MitchReyno/InvenTree-Importer/issues/484) (unrelated synthetic-lead sequence timeout under load). The `failedSpawn` case of `child-differential.test.ts` failed once in each of rounds 2 and 3's fast-suite runs and passes alone; it fails on `main` too and #480 fixes it.

## 2026-12-09T13:01+11:00 — PR-E: decoder summary decisions

Task 7 was built as planned. Three choices the design left open:

- `stopSummary` escapes DEL (U+007F) as well as the C0 and C1 ranges the design names, since a raw DEL is a control character too.
- An errcode with no code is printed as the bare number (`11: database disk image is malformed`), as the design's `<code, errcode or name>` reads.
- The summary takes the report, not the thrown value, so it recognises a thrown non-error by `stopReport`'s fixed `{ name: 'unknown', message: 'unknown' }` with no code, errcode or stack.

The multiline child-process test points `INTAKE_APP_STATE` at a missing directory whose name holds a newline, a carriage return, an escape sequence and a C1 control: `realpath`'s `ENOENT` message quotes the path, which gives the decoder a real multiline error without a test hook in `media-main.ts`.

The full fast suite on `aeda3e6c` with this change failed once in `child-differential.test.ts` (`failedSpawn`), which this change does not touch; the file alone passed three times. That comparison failure was fixed in [#480](https://github.com/MitchReyno/InvenTree-Importer/pull/480), with no register entry, so it is not an open item of this change.

## 2026-12-09T13:13+11:00 — PR-E review round 1 (at 96fe7b12)

Two blocking findings and one Low, all held and fixed. The Medium, that KI-114 was named but not in the register, is resolved: the `failedSpawn` comparison was fixed in [#480](https://github.com/MitchReyno/InvenTree-Importer/pull/480) and KI-114 released, and the PR-E section above now says so.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | Neither child-process test checked the JSON event's stack, so a stack-free event would pass | Both assert the event's full field set (`code`, `event`, `message`, `name`, `stack`), its name and code, and a stack with at least one `at` frame, without pinning Node's frames. Dropping the stack from `media-main.ts`'s event now fails both |
| 2 | No escape test used a control below tab, so narrowing the C0 range would pass | A table of all 65 code points (C0, DEL, C1), each with its `\uXXXX` form written out, checked in the code and the message; their printable neighbours stay raw. Narrowing the range to `\u0009–\u001f` now fails it |
| Low | `media-main.ts` read the thrown error twice, once per line | `stopEventLine` takes a built `StopReport`, and `media-main.ts` builds one and passes it to both lines. A unit test with a `code` getter that throws on a second read checks that one report gives both lines with one read |

### Pre-review impact check

- Readers of the changed function: `stopEventLine` is called only by `media-main.ts` and the test file (search: `grep -rn stopEventLine` over the repository, three matches); both pass a report now. `ownerFailureLine` and `ownerFailureMessage`, its siblings, already build one report each and are unchanged.
- Moved: the report is built before both writes, so the JSON line and the summary come from one read of the error; the exit code is still set after both writes.
- No state is set or cleared.

## 2026-12-09T13:24+11:00 — PR-E review round 2 (at 58f2b0cf)

One blocking finding and one Low, both held and fixed.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | The child-process tests required only one stack frame, so a JSON stack trimmed to its first frame still passed | A third child-process test runs the real `media-main.ts` stop path with a test preload (`tests/fixtures/decoder-stop-realpath.ts`) that makes `realpath` reject with a fixed three-frame error. It asserts the whole JSON event, the exact stack included, and the stack-free summary. Trimming the event's stack to one frame in `media-main.ts` now fails it |
| Low | The design said the JSON line escapes terminal controls, but `JSON.stringify` leaves DEL and C1 raw | The design now says JSON escapes newlines and the other C0 controls, and the summary separately escapes C0, DEL and C1. The JSON event is unchanged |

### Pre-review impact check

- The preload replaces `fs.promises.realpath` and calls `syncBuiltinESMExports`, so only the spawned child sees it; the test process never imports the fixture. `readDevState` calls `realpath` first, so the child stops before any database or decoder effect.
- Siblings of the corrected sentence: search `grep -n "escape" design.md tasks.md proposal.md` in the change; the task 7 outcome ("control characters in it are escaped") and the testing line refer to the summary only, so they hold.
- No production code changed in this round.
- The fast suite's `failedSpawn` comparison in `child-differential.test.ts` failed again in this round, and also on an untouched `aeda3e6c` checkout; it is the failure #480 fixes, not this change's.

## 2026-12-09T13:40+11:00 — PR-E review round 3 (at cfa68296)

Two blocking findings and one Low, all held and fixed. Rounds 1 to 3 all found the same class: a test that can't tell the required output from a plausible regression (a dropped stack, a narrowed escape range, a trimmed stack, an escaped C1 in the JSON line, a normalized non-error). The shared cause was asserting decoded or partial output, or calling the helpers instead of the stop handler. The rule this PR now follows: every kind of input the summary distinguishes goes through the real `media-main.ts` stop handler, and the test compares the raw standard error bytes with both lines written out by hand, with standard output and the exit status.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | The process tests parsed the JSON line, so escaping U+0085 in it would pass | One table of fixture kinds through the real stop handler: an error with a code, one with an errcode only, one with a name only, a multi-frame stack, a message with C0, DEL and C1 characters, a thrown string and a non-string message. The preload rejects `realpath` with the kind `DECODER_STOP_FIXTURE` names; each case asserts the exact standard error, empty standard output and exit status 1 |
| 2 | The non-error summary was tested only through the helpers | The thrown-string kind in the same table |
| Low | A non-string `message` serialized in the JSON line and then threw in the summary | `stopSummary` checks each field's type at runtime and uses `unreadable message` or `unreadable error name`; the JSON event is unchanged. A unit test and the table's non-string-message kind cover it |

Mutations that now fail: escaping U+0085 in the JSON line (the control-characters kind); normalizing a thrown string to an `Error` in `media-main.ts` (the thrown-string kind); skipping the summary for non-errors (the thrown-string kind); dropping the type check (the unit test and the non-string-message kind).

### Pre-review impact check

- `stopSummary`'s callers: only `media-main.ts` (search `grep -rn stopSummary intake-server/src`). The guard changes only reports with non-string fields, which `stopReport` can pass through from an `Error` whose `message` or `name` isn't a string; `stopReport`'s own `code` and `errcode` checks are unchanged.
- The preload is loaded only by the table's children and throws on an unknown kind, so a typo can't fall back to Node's real `realpath`.
- The two tests with real Node errors (no state path, and a missing path with control characters) stay, as checks that a real filesystem error reaches the same handler.

## 2026-12-09T14:03+11:00 — PR-E post-merge review (at 0417e2dd)

[#486](https://github.com/MitchReyno/InvenTree-Importer/pull/486) merged after round 3 under the stopping rule, so the round-3 fixes had no review. A fresh review of the squash commit `0417e2dd` against the development-tooling bar found one in-bar defect in merged code and two doc corrections.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | Important (in bar: the stop path can crash) | `stopReport` trusts the field types: an `Error` whose own `message` is `undefined` or `null` makes `clip` read `.length` of it and throw, and a truthy non-string `stack` that `JSON.stringify` cannot serialise throws in `stopEventLine`. The `main().catch` handler then rejects unhandled, so Node prints that `TypeError` with its stack and neither line is written. Reached only when code assigns an empty value to an error's message; rare, development only. Round 3 guarded `stopSummary` and tested a numeric message, which `clip` passes through, but not these values | [#488](https://github.com/MitchReyno/InvenTree-Importer/issues/488), Medium, with `TODO(#488)` in `stopReport` |
| 2 | Doc | Round 3's impact check says `stopReport` can pass a non-string `message` through; that holds for a number or object, not for `undefined` or `null` | Corrected by this entry and #488 |
| 3 | Nitpick | The preload's header said every value has fixed fields and a stack; the `string` kind is a thrown string | Header corrected |

Checked and found sound:

- The preload loads only in the spawned children: the fast suite's glob is `tests/*.test.ts`, the only reference is the `--import` in `runDevelopmentDecoder`, and an unset or unknown `DECODER_STOP_FIXTURE` throws before the decoder runs. `readDevState`'s first effect is the `realpath` the preload replaces, and each table case compares the exact standard error, standard output and exit status, so the cases prove the real stop handler's bytes, the stack's absence from the summary and the JSON event's fields.
- The JSON event line is unchanged apart from taking a built report; the summary's label order (code, errcode, name), escapes (C0, DEL, C1) and unknown-reason line match the design, `intake-server/ARCHITECTURE.md` and the tests.
- Not a defect: Unicode format characters such as bidi overrides (U+202E) stay raw in the summary. They are outside the C0, DEL and C1 set the design names and cannot move the cursor or start an escape sequence.

### Open items

[#488](https://github.com/MitchReyno/InvenTree-Importer/issues/488).

## 2026-12-09T14:40+11:00 — PR-A post-merge review (at b9bf8ea8)

[#487](https://github.com/MitchReyno/InvenTree-Importer/pull/487) merged after round 3 under the stopping rule, so its round-3 fixes and its merge of `main` had no review. A fresh review of the squash commit `b9bf8ea8` against the deployed-path bar (wrong category or guidance, advice the settled state can't honour, stored diagnostics, requeue and login-required behaviour, contracts, tests that pass without the behaviour) found one in-bar defect and two doc corrections.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | Important (in bar: guidance the operator sees) | The changed resume advice contradicts the session page. `SessionPanel` shows the failure's "What to do" (`agent_process_failed`: "If the session can be resumed, resume it…"; `interrupted`: "…resume the session if it can be resumed, or start a fresh one.") above `SessionChatPanel`, which says every `failed`, `interrupted`, `resume_unavailable` and `waiting_for_login` session "needs a fresh conversation"; the job card says "Interrupted. Start a new attempt to continue." Nothing in the UI says whether the session can resume or that a message resumes an `interrupted` one (`RESUMABLE` and the inbox wake in `session-runner.ts`), so the conditional advice can't be acted on. Reached by a host CLI crash, delivery failure, cancellation or worker restart, and by the same causes on the VM. Rounds 1–3 checked the text against settlement but not against the frontend's copy. The `interrupted` sentence's resume clause predates this PR; PR-A rewrote it and extended it to three more codes | [#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490), High. The fix spans the server text and the frontend copy, so there is no single-site TODO |
| 2 | Doc | `agents/ARCHITECTURE.md` said a claimed connection closed before sending "fails the same way", after a sentence where a subscription route without tools fails with `agent_login_required`; it fails with `agent_vm_unavailable` on every route | Corrected |
| 3 | Doc | The memory paragraph pointed to the general cause rule as "(below)"; it is in the paragraph above | Corrected |

Checked and found sound:

- `described` takes the cause's category and guidance only for `agent_turn_failed` with no retained provider error and a cause other than itself; an `agent_unknown` cause gives `internal`. `retainedCause` admits only registered codes and `agent_unknown`. A provider error beside a different cause can't come from today's guest: `workerFailure` and `nativeTurnOutcome` send a cause only when it differs from the outcome, and every provider error is raised on a bare `agent_turn_failed`.
- Settlement, requeue and login-required behaviour are unchanged: `session-runner.ts` branches on the error's own code, never on category; the admission-timeout requeue uses `failureCauseCode`, which PR-A didn't touch; `noConnection` still returns `SessionCapacityUnavailable` for a busy route and `agent_login_required` only for a subscription route without tools; the pre-send check now throws a typed error where an untyped one settled `failed` before, so the state is the same.
- No reader derives anything from the category: the server stores it, `failures.ts` reads it back, and the frontend shows it only in debug mode's code line. The frontend headline comes from the cause code, so the new guidance always sits under the matching cause sentence. Every category and code is in the contracts' lists, so stored records still validate; frontend fixtures use none of the remapped codes.
- The new tests fail without the behaviour (mutations recorded in rounds 1–3); the closed-connection test waits on the coordinator's own socket rather than time. The settlement-row test asserts diagnostics over states written from reading settlement, as round 3 recorded, so a settlement change would not fail it.
- The deployment README, the spec delta, the proposal, the design and tasks 1–2 match the code.

### Open items

[#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490).

## 2026-12-09T16:35+11:00 — PR-B implementation (task 3)

Departures, surprises and decisions while building the precedence record and its tests.

- **Observing the record.** Both adapters take an optional last `ending` argument, a `TurnEnding`. The adapter tests pass a subclass whose `record`, `succeed` and `noteRefusedWrite` hooks tell the test where the turn has got to, so a held inbox read is rejected at an exact point instead of after a delay. Production callers omit the argument.
- **Shared names stay where they were imported.** `SessionResumeUnavailable` and `cliEndedBeforeInit` move to `turn-error.ts`, and `session-adapters.ts` re-exports them, so the runner and the shared-VM code keep their imports and the parallel codec PR doesn't conflict on them.
- **Codex `result()` doesn't record.** Recording the provider's refusal inside `result()` would have hidden the resume mapping (`thread/resume` refused becomes `SessionResumeUnavailable` in the body). Only the `turn/start` reply records `provider`; earlier refusals reach the latch as the body's error.
- **The real child wakes its reader in the step that records its failure.** Through a real `AgentChild` nothing external can land between a child failure and the body reading it, so the plan's "child failure while the inbox read is in flight, read rejected before the body observes it" order is reachable only with a stub child. That order is the unit test of `deliveryLoop` with `deliveryFailureHandler` in `turn-error.test.ts` (RED: the module is absent on today's code). The fake-CLI version holds the read until the CLI has logged the app's SIGTERM, and passes on today's code too, so it is marked characterization.
- **The plan's refusal-still-queued order is not reachable.** A stdin error fails the child, which discards its queue (`discardQueued`) and reports the failure to the next read, so a queued refusal can't be read after it. The test (now "output after a refused write") uses the nearest forced order: the CLI closes its input, the delivery write is refused, and the CLI writes the success and the refusal in one chunk after that failure, which the failed child never returns. It gives `agent_delivery_failed`; today's code gives `agent_input_closed`, so it is RED, not the plan's "as today". Task 3.5 still changes its expectation once BI-031 PR-D is in; #420 tracks the lost output.
- **Three plan labels differ in the forced orders.** Besides the output after a refused write, the Codex steer refused before the completion (today `agent_input_closed`, now `agent_delivery_failed` through `refusedWrite`) and the Claude held read rejected during the drain after the child failed (today `agent_delivery_failed`, now `agent_frame_capacity`) fail on today's code. The plan called them "as today"; the expected results are the plan's, only the labels change.
- **A fake CLI's own `stdin.destroy()` doesn't refuse the app's writes.** Descriptor 0 stays open, so writes still succeed. The fixture's `closeInput()` also closes descriptor 0, which gives the app's write `EPIPE`. A CLI with paused input also needs a timer to stay up until the app's SIGTERM.
- **How RED was shown.** The table tests fail to load without `turn-error.ts`. The adapter cases ran against origin/main's adapters with only the observation calls added (an uncommitted patch: `ending.succeed()` at the success, `noteRefusedWrite()` on a refused write, `noteLateDelivery()` in the delivery failure handler after a success, and a `record` in the catch whose source is classified by the error code). The six cases marked RED failed and every characterization case passed.
- **Task 3.5 isn't done here.** BI-031 PR-D hasn't merged, so this PR leaves 3.5 unticked; whichever of the two merges second does it.

## 2026-12-09T16:52+11:00 — PR-B review round 1 (at 02bbf5b7)

Four blocking findings and one Low. All held against the code; none was rejected.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | The output-after-failure test passed without the CLI writing its frames: the child's SIGTERM ended the fixture first | Renamed from "queued refusal" to "output after a refused write". The fixture writes the success and refusal from its SIGTERM handler and logs `results-written` only from the write's callback. The test asserts that log separately from the adapter's result |
| 2 | The stop-wins tests built backpressure from a 4 MiB item, which the chat route (4,096 characters, one item a delivery) can't produce | The adapter and process tests use a valid short item. `tests/support/held-write.ts` corks the child's stdin for that one write, which keeps it in the app's write buffer as a CLI that isn't reading would, until the adapter ends the input. The success hook has the CLI close its input before stopping delivery wins. The Codex teardown test does the same with its steer. The state, diagnostic and pending-item assertions are kept |
| 3 | The fresh read of the child's failure was tested only in the helper, not at either adapter's call site | New RED test for each adapter: the test holds what `AgentChild.next` reports once the child has failed, fails the child after the poll starts, rejects the poll, then releases the body |
| 4 | tasks.md and design.md still claimed the queued-refusal order and the real-child in-flight order, and 3.4 claimed the process tier | Both now describe the output-after-failure order and the held body read. The stub-only order is kept apart from the real-child characterization, the RED labels are corrected, and 3.4 names `sessions.test.ts` locally with the full tier in CI |
| Low | `undefined` meant success in `turnError`, so a body that threw `undefined` succeeded | `turnError` returns a tagged `TurnResult`. A table test records `undefined` from the body, and an adapter test has `onStarted` reject with `undefined`, on both adapters |

### Mutation evidence

Each mutated file was restored from a copy taken before the mutation and confirmed with `cmp`.

- In `session-agent.cjs`, removing the frame write from `output-after-refused-write` fails the test with `fixture_never_logged_results-written`.
- Passing `{ failure: child.failure }` at the Claude call site of `deliveryFailureHandler` fails the Claude fresh-read test. The Codex test still passes.
- Passing `{ failure: child.failure }` at the Codex call site fails the Codex fresh-read test. The Claude test still passes.

On origin/main's adapters with only the observation calls added, all eight cases labelled RED fail and every other case passes. The new cases are the fresh-read tests on both adapters and the reworked output-after-failure test. The process stop-wins test gives `failed`, not `interrupted`.

### Pre-review impact check

- **Readers of the changed state.**
  - `turnError`'s result is read only by the adapters (`session-adapters.ts`, both call sites, which now throw `ended.error` when `!ended.ok`) and by `turn-error.test.ts` (through a wrapper that maps success to a symbol).
  - The search `rg -n "turnError\(" intake-server` matches only those files and the definition.
- **Sibling call sites.**
  - `rg -n "deliveryFailureHandler\(" intake-server` matches the definition (`turn-error.ts`), the two adapter sites (`session-adapters.ts` Claude and Codex) and three uses in `turn-error.test.ts`.
  - Both adapter sites pass the live `child`, and each now has a test that a snapshot breaks.
- **Fixture modes.**
  - `rg -n "'(stop-wins|steer-refused-in-teardown|refused-write-then-results|output-after-refused-write|oversize-on-release)'" intake-server` matches the fixture, `session-effort.test.ts` and `tests/agents/sessions.functional.test.ts` (stop-wins only).
  - No other test uses the changed or renamed modes.
- **What moved.**
  - `release-result` is now written when the held write starts, not when the poll hands the item out.
  - The Codex teardown fixture closes its input on `release-close` from the success hook, no longer on SIGTERM, so the refused flush happens at `endInput` before `close()`.
  - `stop-wins` no longer pauses its reader.
- **Where the test state is set and cleared.**
  - The prototype patches on `AgentChild.send` and `AgentChild.next` are set inside one test and restored in `t.after`.
  - Tests in a file run one at a time, and each test file runs in its own process, so no other test sees them.
  - `refusedWrite` is still set only by the adapters' write functions and lives for one turn's `TurnEnding`.
- **Whether adapter runtime behaviour changed.** Only the result type of `turnError` changed in production code, and its mapping is the same, except that a thrown `undefined` now stays a failure. No adapter ordering, write or teardown step changed.

## 2026-12-09T17:11+11:00 — PR-B review round 2 (at 3727baa5)

Three blocking findings and one Low. All held against the code; none was rejected.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | A Codex steer refused before the completion was documented "as today", but when the body reads the closed input first, main gives `agent_input_closed` (host `failed`) and HEAD gives `agent_delivery_failed` (host `interrupted`) | The plan intends `agent_delivery_failed` (decision below). design.md now states the old and new codes and states for that order, on both adapters, in the refused-write fact, row 4 and "Accepted". The spec delta has a new scenario, "A refused write the turn reads first". The design no longer says "as today" for that order |
| 2 | Row 8's promotion of a refused write was not tested through the Claude adapter | New characterization test: the real child's write is refused (`refusedWrite` confirmed), the CLI is then SIGKILLed on the app's SIGTERM with a rising out-of-memory count, and the result is `agent_memory_exhausted` with the child's `agent_input_closed` recorded first |
| 3 | Task 3.5's switched expectations can't pass with fixtures that act only on SIGTERM or never exit | `output-after-refused-write` writes its frames on a release the test writes once the refusal is confirmed (`onRefusedWrite`), or on SIGTERM, whichever comes first. `stop-wins` exits 0 on a release written once the refusal is confirmed. Both adapter tests and the process test write those releases. On the default path the results are unchanged. 3.5 stays unticked, and its text now says so |
| Low | Codex labelled a start reply without a `turn` as `body`, and one with `{ turn: {} }` as `provider` | The whole start-reply validation sits inside the `provider` boundary; the start-reply test adds the `no-turn` reply |

### Decision for finding 1

The plan intends `agent_delivery_failed` for a refused write in every order, because the design's row 4 names Codex before its success explicitly:

> | 4 | `child` `agent_input_closed`, with `refusedWrite` set (Claude before BI-031 PR-D, including a write that rejected after stopping won; Codex before its success) or a `refusal` fact whose wait expired with the CLI still running (Claude after BI-031 PR-D) | `agent_delivery_failed`, … |

The first-wins rule puts the child's `agent_input_closed` in the latch when the body reads it first, and row 4 maps that record, with `refusedWrite`, to `agent_delivery_failed`. The design's reasons for the stop-wins change apply to this order unchanged:

> The CLI refused the same operator write in both orderings. Which promise settled first is timing, not a different failure, and preserving it would need one more fact recorded only to reproduce a race.

The spec delta's requirement says the same for Claude: "a refused write SHALL be `agent_delivery_failed` unless it waits for the CLI's exit". So the code stays as it is. The drift was the "as today" claim, which held only when the delivery loop handled the refusal first.

### "As today" sweep

Every claim in the PR-B parts of the design, the tasks and the spec delta that a result is unchanged. Each is checked against origin/main's adapters with only the observation calls added, in every order the tests force.

| Claim | Forced orders and tests | On main | Holds |
| --- | --- | --- | --- |
| The provider's failure first wins (spec "The provider's error comes first") | provider failure, then a held read rejected; both adapters | same | yes |
| The pump only queues notifications; a completion before the start reply can't mask it | completed, failed and error notifications before a refused start, one without a turn ID, and one without a turn | same | yes |
| A clean exit without a result is `agent_result_missing` | held read rejected after the body threw; both adapters | same | yes |
| The delivery failing first while a success is buffered is `agent_delivery_failed`, `interrupted` | the read fails while the CLI's success is unread; both adapters | same | yes |
| After a success, a later refusal frame is `agent_tool_refused` | refusal after success, no delivery failure | same | yes |
| After a success, the drain still records the exit and later failures | non-zero exit after the success: Claude `agent_process_failed` (new test) | same | yes |
| Codex records nothing after a success | non-zero exit after the completion (new test); a read failing during teardown | same | yes |
| A Codex steer refused during teardown after the success is a successful turn | steer held, refused at `endInput` | same | yes |
| A refused write before a success is `agent_delivery_failed` | (a) the delivery handles it first, with the body's read held (new test, both adapters) | `agent_delivery_failed` | yes |
| | (b) the body reads the closed input first: output-after-refused-write (Claude), steer refused (Codex) | `agent_input_closed` | **no: now recorded as a change** |
| A Claude write refused after stopping won | stop-wins: adapter and process tier | `agent_input_closed`, `failed` | already recorded as a change |
| Row 8: a write the dying CLI refused is memory exhaustion | refused write, then a memory kill (new test) | same | yes |
| Row 8: an inbox poll failure keeps its delivery failure | the existing `oom-on-delivery` test | same | yes |
| Cancellation during a delivery failure settles as cancelled | external abort, then the read rejected; both adapters | same | yes |
| A child failure before or during a read is the child's | stub-child and held-body tests | `agent_delivery_failed` | already recorded as a change (spec "An earlier child failure") |

On main, every test labelled RED fails (8) and every other test passes (30).

### Mutation evidence

The file was restored from a copy taken before the mutation and confirmed with `cmp`.

- At the Claude `turnError` call site, `killedForMemory: child.killedForMemory && !ending.refusedWrite` fails the new memory test with `agent_delivery_failed`, and every other test passes.
- Codex has no matching case. Its child is built with no out-of-memory reader (`containerOomKills` is `undefined`), so `killedForMemory` is never set there.

### Adversarial pass

These are the calls each adapter makes in a turn, and what can land between them.

- **Claude**
  - The calls in order: admission, then the opening `send`, then `onEffortSent`, then the frame loop (`next`). After init come `rememberAdmission`, `onStarted` and starting the delivery loop. On a success frame come `succeed`, `stopDelivery` and `endInput`; then the drain (`next` to the end), the `catch`, teardown (`stopDelivery`, `close`) and `turnError`.
  - Delivery calls: a poll, then a write.
- **Codex**
  - The calls in order: the requests up to `onStarted`, the `turn/start` write, `onEffortSent`, the start reply through `result()`, starting the delivery loop, then the loop (latch check, interpreting notifications, `pump`). On completion, `succeed`. Then the `catch`, teardown (`stopDelivery`, `endInput`, `close`) and `turnError`.
  - Delivery calls: a poll, then a steer write and its reply.
- **Events that can land between any two calls:**
  - a failed or rejected inbox read;
  - a child failure (an oversize frame, a non-zero exit, a memory kill);
  - a refused write;
  - an external cancellation;
  - the provider's success or failure frame.
- **Orders that had no forced test:**
  - a refused write the delivery handles before the body reads it;
  - a non-zero exit after the success, on both adapters;
  - a refused write followed by a memory kill.

  All three are now forced tests.
- **New sequence-test invariant:** with `refusedWrite` and a `child` first record, the result is never `agent_input_closed`. Both read orders are already in the generator: `childFails` then `bodyObservesChild` or `deliveryFails`.

### Pre-review impact check

- **Readers of the changed state.**
  - The Codex start-reply change affects only the `turnId` binding. `rg -n "turnId" session-adapters.ts` finds the declaration, its assignment and the steer's `expectedTurnId`.
  - The source tag it changes is read only by `turnError`, where a `provider` and a `body` record give the same result.
- **Sibling call sites.**
  - `rg -n "killedForMemory" intake-server/src/agents/session` finds the two `turnError` call sites in `session-adapters.ts` and its reads in `turn-error.ts`.
  - The Claude site has the new test. The Codex site has no out-of-memory reader.
- **Fixture modes.**
  - `rg -n "'(stop-wins|output-after-refused-write|input-closed|success-then-crash|refused-write-then-oom|steer-refused)'" intake-server` matches only the fixture, `session-effort.test.ts` and `tests/agents/sessions.functional.test.ts`.
  - `rg -n "release-(exit|results|crash)" intake-server` matches only those files. `release-exit` was already used by the `no-result` mode, which the new `stop-wins` trigger doesn't touch.
- **What moved.** Neither fixture waits for SIGTERM alone any more:
  - `output-after-refused-write` writes on whichever of the confirmed-refusal release and SIGTERM comes first;
  - `stop-wins` exits cleanly on its release.
- **Where state is set and cleared.** The new releases are files in the test's own directory, written once per test.
- **Production settlement.** Unchanged in this round: the start-reply change moves only a source tag, and the code is `agent_protocol_invalid` either way. The VM smoke from 02bbf5b7 still covers the runtime behaviour.

## 2026-12-09T17:26+11:00 — PR-B review round 3 (at 271bc044)

Three blocking findings, none in production code. All held against the tests and the spec. Under the review-loop stopping rule this is the last round before the PR.

| # | Finding | Fix |
| --- | --- | --- |
| 1 | The Codex post-success crash test passed even if the app signalled the CLI before its scripted exit | The test now holds the inbox read, so Codex's teardown waits. It releases the crash, waits on the real CLI process's `exit`, then releases the read. It asserts the exit was code 3 with no signal and the turn succeeded. The Claude case is a separate test (the drain reads `agent_process_failed`) |
| 2 | The refused-write memory test relied on the fixture SIGKILLing itself on SIGTERM before the app's 250 ms escalation | The test now plays the kernel: a wrapper on `AgentChild`'s event handler SIGKILLs the CLI in the same step in which the child records `agent_input_closed`, before any timer runs. The fixture only logs SIGTERM. The refusal, out-of-memory sample (2 reads) and `agent_memory_exhausted` assertions are kept |
| 3 | The spec's late-inbox-failure scenario applied to Codex too, where main already succeeds in that order | Restricted to Claude, after the turn has read the success. A re-read of the whole file found two more scenarios with the same gap, now tightened to what the turn has read: "The provider's error comes first" and "An authentication result before a refused write and a memory kill". In both, a result the CLI wrote but the turn hadn't read is lost when the child fails, on main and on this change |

### Evidence

- **Mutation for finding 1.** Removing the crash release makes the test fail: the CLI never exits on its own, the wait times out and the app stops the CLI. The file was restored from a copy taken before the mutation and confirmed with `cmp`.
- **Finding 2 under load.** 20 runs of the memory test, alongside 4 `yes > /dev/null` processes, killed afterwards: 20 passed.
- **Earlier mutation, rerun on the new test.** The mutation at the Claude `turnError` call site (`killedForMemory: child.killedForMemory && !ending.refusedWrite`) still fails it. The file was restored from its copy and confirmed with `cmp`.
- **On main** (with only the observation calls added), the reworked memory, Claude crash and Codex crash tests all pass, as characterizations should.

### Spec re-read

I re-read every scenario in `specs/processing-agent-sessions/spec.md` that PR-B's adapters decide, against main's Claude and Codex paths. These are the requirement "A delivery failure doesn't replace an earlier result", and "A write to the dying CLI fails first" and "A kill that is not for memory" under "Memory exhaustion is its own failure".

- **Now precise.** With the three scenarios above tightened, each "as before" holds on both adapters in every order the tests force, and each stated change names the order it changes. The other requirements are PR-A's categories and PR-C/PR-D's journal and codec; PR-B's code doesn't touch them.
- **Already precise.** "A completion before the turn's start is confirmed" and "A Codex write refused after a success" are scoped to Codex. "A failure after the provider's success" and "A Claude write refused after delivery stopped" are scoped to Claude.

### Pre-review impact check

- **Changed tests and their readers.** The new helpers (`childProcesses`, `exitOf`, `killOnInputClosed`, `heldTurn().none`) are used only in `session-effort.test.ts`. The prototype patches are restored in `t.after`.
- **Fixture modes.** `rg -n "'refused-write-then-oom'|'success-then-crash'" intake-server` matches only the fixture and `session-effort.test.ts`.
- **Production code.** Unchanged this round.

## 2026-12-09T17:49+11:00 — PR-B post-merge review (at 46f0afa9)

[#512](https://github.com/MitchReyno/InvenTree-Importer/pull/512) merged after round 3 under the stopping rule, so its round-3 fixes had no review. A fresh review of the squash commit `46f0afa9` against the deployed-path bar found no wrong settlement, no unrecorded behaviour change and no spec drift. It found one timing dependency in a round-3 test, which a production race shares, and two plan and issue corrections.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | Minor (a test that depends on timing; outside PR-B's code) | The refused-write memory test still depends on a 250 ms window. Round 3 said the wrapper kills the CLI "before any timer runs". It does, but the same step that records `agent_input_closed` arms the app's 250 ms `SIGKILL` escalation. If the test process doesn't reach the CLI's `exit` within 250 ms, the escalation fires first and sets `killSent`, so `needsOomSample` skips the count and the turn ends `agent_delivery_failed`. A busy-wait after the wrapper's kill confirmed it: 200 ms passes, 300 ms fails. The production path has the same race: a guest whose Node process stalls for 250 ms after a write hits a CLI the kernel killed for memory loses the memory cause. Both need a rare stall | [#514](https://github.com/MitchReyno/InvenTree-Importer/issues/514), Medium, linked to #391 and #421, with `TODO(#514)` in `needsOomSample` |
| 2 | Doc | BI-031's task 5 (its PR-D) still described the adapter's `failDelivery` and `memoryKillOr`. It didn't say that PR-B merged first, so PR-D must add the `refusal` fact, map the expired wait in row 4 and do task 3.5 | Task 5 now says so |
| 3 | Doc | #420 cited `failDelivery`, the Codex `turnSignal.throwIfAborted()` and the adapter `catch` by line. Its behaviour is unchanged | A comment on #420 names the new sites |

Checked and found sound:

- **The wrapper is a state the real system can produce.** The real kernel kills the CLI first, and the app's write then fails with `EPIPE`. `AgentChild` sees a stdin error, then an `exit` by a `SIGKILL` it didn't send, with the container's count risen. The wrapper produces the same events in the same order. The `SIGTERM` the fixture ignores reaches a dead process in the real case, and `AgentChild` reads neither. The latch keeps the child's `agent_input_closed` from before the exit replaces it, so the test reaches row 4 and then row 8, as the plan intends.
- **The Codex post-success crash test waits on the real exit.** The held first inbox read keeps `stopDelivery()` waiting, because it awaits the poll, not only the write race. The app can't signal the CLI before exit code 3. The read is a slow inbox query, which the real runner can produce.
- **The three reworded scenarios match the code on both adapters.** "Has read" is the point where each adapter records: Claude's frame check, and Codex's interpretation of a queued notification. A delivery failure that lands between a read and that point wins, as it did on main, because main also checked the turn signal before interpreting. The authentication scenario holds because the body throws in the same step that records `provider`.
- **The production code matches the design's rows.** Rows 3 to 8 are checked against main's `catch`, `resumeEndedEarly` and `memoryKillOr`. Codex passes `killedForMemory`, but its child has no out-of-memory reader, so row 8 can't change a Codex result. Codex's resume mapping catches only an unrecorded `agent_request_refused`, so a recorded child failure is never remapped.
- **The adversarial pass found no new order.** Between each adapter's calls, the events below can land, and each gives the plan's result:
  - an inbox read or write failing before init (impossible, since delivery starts after `onStarted`);
  - one failing while the body awaits `next()`, `stopDelivery()` after a success, or teardown after the body threw;
  - a callback-only steer refusal after Codex's exit (a `delivery` record, as on main);
  - an external abort during a delivery failure.

### Open items

[#514](https://github.com/MitchReyno/InvenTree-Importer/issues/514). Task 3.5 stays with whichever of this change and BI-031 PR-D merges second, which is now PR-D.

## 2026-12-09T14:42+11:00 — PR-C implementation (tasks 4 and 5)

Built on `refactor/name-agent-failure-causes-codec` from `main` at `9b5dc710`. BI-029 PR-C (`feat/capture-agent-raw-output-vm`) has not merged and has no branch, so the codec has no trailer frame type; BI-029 adds it to the codec, as the order table prefers.

Task 4 departures and findings:

- **More hops run through their real code than the plan's bindings.** The supervisor's reading runs through `isolatedToolTurnAt` with a fake worker socket, the guest's final frame and probe answer through `serveGuestTurn` on a paired TLS connection, and the coordinator's readings through `startSessionBridge`. Only the tool worker's encoder, which runs in its entrypoint, is a binding (`encodeWorkerFailure`), so task 5 rebinds one line.
- **A synthetic turn's final frame never carries a provider error.** The synthetic branch of `serveGuestTurn` passes `nativeTurnOutcome` no `onProviderError`, so a provider error on its error is dropped before `finalFrame`. Not in the design's table; the characterization pins it per profile, and the codec keeps it.
- **An unknown outcome is not a turn end at either reader.** The supervisor refuses it as a request (`tool_worker_refused`); the coordinator treats a `failure` it doesn't list as another message, refuses it, and keeps the slot (`ResearchReapPendingError`). Pinned.
- **Task 4.3.** With `finalFrame`'s cause dropped on a copy (restored from `/tmp` and confirmed with `cmp`), the guest final-frame test fails at its first case with a cause ("a login failure with a wrapped cause"); 4 pass, 1 fail.

Task 5 departures and decisions:

- **`worker-outcome.ts` is folded into `turn-end.ts`.** `workerFailure` keeps its signature there. `workerOutcomeError` is gone, since the supervisor now reads `done` through the codec too, so `shared-vm-worker-outcome.test.ts` gains a three-line local `workerOutcomeError` over `readWorkerFrame` and `turnEndError`; its assertions are unchanged.
- **Drop reasons.** `not_accepted` (the envelope carries no such field for the outcome), `no_provider` (a provider error on a route with no provider), `not_an_object` and `unregistered`. An unlisted provider error kind is normalized to `unknown` and not reported, as the design says.
- **The probe envelope accepts no fields in this PR.** Today's guests send none; a `provider_error` or `cause` on a probe answer naming a known outcome is dropped and logged with hop `probe`, so a newer guest's detail reaching this coordinator is visible. Any other key is ignored without a log. PR-D gives the envelope its fields.
- **`probeTerminal` returns the answer frame**, not its `terminalOutcome`, so the probe reader sees the whole answer; the two removal checks compare `terminalOutcome` with `worker_removed` as before. A removal proof is not a turn end and stays outside the codec.
- **A synthetic turn's end drops its provider error in `serveGuestTurn`**, keeping the behaviour task 4 pinned.
- **The final-frame reader runs where the `failure` checks were**, and its `done` result is acted on where `msg.done` was checked, so the coordinator's message order is unchanged.
- **Error options.** `turnEndError` passes `providerError` and `cause` only when present, where the old readers passed `undefined` values. No reader checks for the keys.
- **Tests.** RED: `shared-vm-turn-end-codec.test.ts` failed to load before `turn-end.ts` existed (1 test, 1 failure). GREEN: it, task 4's tests with only the `workerFailure` import rebound, and the migrated `shared-vm-native-outcome` tests pass.

Pre-review impact check:

- Readers of the changed functions, found with `git grep -n "workerOutcomeError\|workerFailure\|nativeTurnOutcome\|finalFrame\|settledFailure\|probeTerminal\|terminalOutcome"`: `tool-worker.ts` (encoder), `tool-client.ts` (worker reader), `guest-turn.ts` (final frame and probe answer), `coordinator.ts` (final and probe readers, `confirmReaped` and the cancelled-turn removal check). Every match now goes through the codec or compares `terminalOutcome` with `worker_removed`; test fixtures that send `terminalOutcome` frames are unchanged.
- Moved: the done check in `tool-client.ts` now follows the codec's read of the same frame, with no other message read between them.
- Set and cleared: no persisted state changes; the journal file is untouched.
- **Runner image and smoke.** The `controlled-provider` runner built at `fd99270a` ran `smoke.sh`'s default mode on `bench-agent-m1-local` with forwarding off: exit 0 in 57 s, the sealed Claude and Codex sessions and the synthetic session worker passing, no `turn_end_field_dropped` event, the personal services' processes and start times unchanged. The output goes on the PR.

## 2026-12-09T16:45+11:00 — PR-C review round 1

Round 1 reviewed `2c92839c` and found five blocking findings and one below the bar. All are fixed in this PR, so none goes in the known-issue tracker.

1. **The tool worker's success frame bypassed the codec.** Fixed: `serveWorkerTurn` (`worker-turn.ts`) runs the worker's turn, sends `workerFrame({ outcome: 'done' })` or `workerFailure(error)`, sends nothing for a pending reap, and closes the connection; `tool-worker.ts` calls it. The characterization now drives it over a unix socket and compares every byte the supervisor gets before the close, for done, each sent error and a pending reap. The `encodeWorkerFailure` binding is gone.
2. **No hop characterized a Codex provider error.** Fixed: a Codex `rateLimitExceeded` with HTTP 429 goes through the real supervisor and the real coordinator on a Codex route (kept whole) and on a Claude route (kind `unknown`, status kept). The codec table gains rows for both readers and both providers.
3. **Replay was asserted only through the encoder.** Fixed: the identical command is resent through `serveGuestTurn` after a failure with a provider error and a cause; the second connection gets exactly `{ failure: 'agent_turn_failed' }` and the turn runs once.
4. **The real hops didn't assert the drop event.** Fixed: at the supervisor, the coordinator's final read and its probe read, a rejected field writes the exact `turn_end_field_dropped` line to standard error, and an ordinary frame writes none.
5. **The design didn't state PR-C's rules.** Fixed in `design.md`: `TurnEnd.cause` is a string, senders send any distinct typed code and only receivers check it against the registry and their route's provider list; the probe has separate PR-C (outcome only; a `provider_error` or `cause` dropped and logged as `not_accepted`, any other key ignored, as corrected in round 2) and PR-D rows. The sender is not narrowed.
6. **Low: edge-case wire parity.** Fixed to match `main`: the worker takes a `NativeSessionError` whose message is `agent_login_required` as a login (a refusal code still wins, as before), and the guest's final frame leaves out an empty cause while the worker's frame keeps it. Pinned by rows in both test files, and checked against `main`'s `workerFailure`, `nativeTurnOutcome` and `finalFrame` at `b14a723f`, which give the same frames for the three new rows.

RED evidence. Each mutation was applied to a copy-backed source file, the named test file run, and the file restored from the backup and confirmed identical with `cmp`:

| Mutation | Fails |
| --- | --- |
| Worker call site sends only the failure's outcome | worker frame test (1 of 8) |
| Worker success sends an extra `cause` | worker frame test (1 of 8) |
| Worker never ends the socket | worker frame test, by its 20 s timeout |
| Supervisor reads with `'claude'` | Codex test (1 of 8) |
| Coordinator reads the final frame with `'claude'` | Codex test (1 of 8) |
| Codec reader checks every provider error as Claude's | codec provider test (1 of 12) |
| Replay sends the journaled outcome with a cause | replay test (1 of 8) |
| No-op reporter at the supervisor, the final read or the probe read | drop-event test (1 of 8, each) |
| A kept cause is also reported | drop-event test (1 of 8) |
| The worker takes a login by its code | codec parity test and worker frame test (2 of 20) |
| The final frame sends an empty cause | codec envelope test and guest final-frame test (2 of 20) |

Pre-review impact check:

- Readers of the changed code, found with `git grep -n "outcome: 'done'\|terminalOutcome:\|workerFailure\|turnEndOf\|finalFrame(\|workerFrame("` under `intake-server/src`: `worker-turn.ts` (both worker sends), `native-outcome.ts` (`turnEndOf`, for the native and synthetic guest turns), `guest-turn.ts` (final frame, and the `worker_removed` removal proof, which is not a turn end). The `.message` login test applies only to `workerFailure`; `turnEndOf` keeps the code test, and checking a refusal before a login changes nothing there, since no code is both.
- Moved: `tool-worker.ts`'s turn body now runs inside `serveWorkerTurn`'s callback. The order is unchanged: the abort listener is set before the first read, a failed success send still falls to the failure send, and the socket ends before the provider proxy closes.
- Set and cleared: no state changes.
- Frames on the wire: unchanged from `main` for every error a deployed sender produces, and now also for the two edge cases, so the VM smoke at `fd99270a` still stands and was not rerun.

## 2026-12-09T17:18+11:00 — PR-C review round 2

Round 2 reviewed `9826a99e`: no wire regression, four blocking findings in the tests and docs and one below the bar. All are fixed here. It was the second round in a row to find boundary-test gaps, so this round also lists every hop's entry and exit and checks each is driven end to end (below).

1. **The coordinator's Codex fixture couldn't occur.** Codex logins carry no provider error (`native-turn.ts:46`, `session-adapters.ts:553`). Fixed: the coordinator now reads `{ failure: 'agent_turn_failed', provider_error: rateLimitExceeded/429 }`, the frame a Codex turn error (`session-adapters.ts:640–655`) gives. The cross-route Claude cases are labelled injected. Every fixture row in both test files now names its source: `produced` with the code that sends it today, or `injected` with why no sender does (a newer or forged peer, or a mutated error). The drop-event test's ordinary frames are now produced ones (a memory kill's and Claude's failed result's), not frames carrying both fields.
2. **Live final, replay and probe didn't check the stream's end.** Fixed: the test side of each guest connection keeps every byte; after the greeting it reads exactly the one terminal frame, then waits (5 s bound) for the guest's end of stream and asserts nothing followed. The receivers' side is checked too: the supervisor, the coordinator's turn and its probe each close their connection once they have the turn's end.
3. **The worker test stopped short of the entrypoint.** Fixed: `runToolWorker` (`worker-turn.ts`) now holds the entrypoint's whole life: take the supervisor's connection, close the listener, tie cancellation to the connection, run the turn, send its end, end the connection, close the proxy. `tool-worker.ts` keeps only its environment, starts the proxy and listener as before and calls it. `providerProxy` takes an optional port and egress root (defaults unchanged). The tests run it with a real `providerProxy` relaying to a controlled provider on a unix socket and a controlled turn in place of the CLI. Each sent row, done and a pending reap go through it; a second test holds the turn at a relayed `{ progress: true }` request, checks the proxy still relays and nothing more was sent, replies, and asserts the order: the request frame, the reply reaching the turn, the done frame, the socket's end, the proxy's close; the proxy then refuses connections.
4. **The probe docs promised more drop events than the codec emits.** Fixed in `design.md`, `ARCHITECTURE.md` and this file's earlier entries: on a probe answer naming a known outcome, a `provider_error` or `cause` is dropped and logged; any other key is ignored without a log; an answer with an unknown outcome is not a turn end and logs nothing.
5. **Low: a mutated `SessionResumeUnavailable` at the worker.** Preserved rather than documented: `workerFailure` now decides in `main`'s worker order (resume, then a login by message, then a refusal by code) and keeps a resume's own message and nested cause, while `turnEndOf` still returns a bare resume first, as `nativeTurnOutcome` did. Two rows in each test file pin it: a resume whose message is the login code, and a resume with a wrapped cause.

Each hop's entry and exit, and the test that drives it end to end:

| Hop end | Owner | Order | Test |
| --- | --- | --- | --- |
| Worker frame, sender | `runToolWorker` → `serveWorkerTurn` (`worker-turn.ts`) | relay requests; send the end (none for a pending reap); `socket.end()`; `proxy.close()` | the two tool-worker tests: bytes, end of stream and the recorded order, for every sent row |
| Worker frame, receiver | `isolatedToolTurnAt` (`tool-client.ts`) | read until a turn end; rebuild it; `socket.destroy()` | `supervisorReads`: every received row, and the worker side sees the close |
| Final frame, sender | `serveGuestTurn` (`guest-turn.ts`) | journal the turn (or find it journaled); send the final frame; `socket.end()` | `guestEnds` (both profiles, every sent row) and the replay test: one frame, then a clean end |
| Final frame, receiver | the bridge's `driver` turn loop (`coordinator.ts`) | read until a turn end; settle; `socket.destroy()` in `finally` | `coordinatorReadsFinal`: every received row, and the guest side sees the close |
| Probe answer, sender | `serveGuestTurn`'s probe branch | send the journaled outcome; `socket.end()` | `guestEnds`' probe: one frame, then a clean end |
| Probe answer, receiver | `probeTerminal` and the driver's lost-connection branch | send the probe; read one answer; `claimed.destroy()` in `finally`; settle | `coordinatorReadsProbe`: every answer, and the prober sees the close |

The removal receipt (`worker_removed`, `requireReap`) is not a turn end and stays outside the codec; its own tests are unchanged.

RED evidence. Each mutation was applied to a copy-backed source file, `shared-vm-turn-end.test.ts` (and the codec tests for E1) run, and the file restored from the backup and confirmed identical with `cmp`:

| Mutation | Fails |
| --- | --- |
| A1 guest leaves out `socket.end()` after the final frame | guest final-frame test, replay test |
| A2 guest sends a second frame after the final frame | guest final-frame test, replay test |
| A3 probe leaves out `socket.end()` | guest final-frame and probe test |
| A4 probe sends a second answer | guest final-frame and probe test |
| B1 worker closes its proxy before the awaited turn | both tool-worker tests |
| B2 worker leaves out `socket.end()` | both tool-worker tests |
| B3 worker sends a second done frame | both tool-worker tests |
| C1 supervisor leaves the worker connection open | supervisor, Codex and drop-event tests |
| C2 coordinator leaves the guest connection open | coordinator final, Codex and drop-event tests |
| C3 probe reader leaves the prober open | coordinator probe and drop-event tests |
| D1 coordinator strips only a Codex failed turn's provider error | Codex test |
| E1 worker returns a bare resume first | tool-worker frame test, codec order test |

Pre-review impact check:

- Readers of the changed code: `git grep -n "providerProxy\|runToolWorker\|serveWorkerTurn\|workerFailure\|turnEndOf"` under `intake-server/src`. `providerProxy`'s other callers (`guest-main.ts`, `catalog-main.ts`, `credential-main.ts`) pass no options and keep port 14316 and `/run/egress`. `runToolWorker` is called only by `tool-worker.ts`; `serveWorkerTurn` only by `runToolWorker`. `workerFailure` is called only by `serveWorkerTurn`; `turnEndOf` only by `nativeTurnOutcome`, whose order (resume first, login by code, then refusal) is `main`'s.
- Moved: the entrypoint's steps run in `main`'s order. The proxy starts and the listener listens in `tool-worker.ts` before `runToolWorker` takes the connection; the listener closes on the first connection; the abort is tied to the connection's close before the first read; the proxy closes after the connection ends, on success and failure.
- Set and cleared: no state changes.
- Frames on the wire: unchanged from `main` for every error a deployed sender produces. The only codec change, the worker's handling of a mutated resume, restores `main`'s frame. The VM smoke at `fd99270a` still stands and was not rerun.

## 2026-12-09T17:45+11:00 — PR-C review round 3

Round 3 reviewed `35acdf1e`: no fault in the deployed code, four blocking findings in the tests and docs. All are fixed here; under the stopping rule this is the last round before the PR.

1. **Codec table fixtures.** The Codex reader row read `rateLimitExceeded`/429 on a login, which Codex never sends. Fixed: the reader table reads each provider error on the outcome that carries it: Codex rate limit and Claude failed result on `agent_turn_failed`, Claude `authentication_failed` on `agent_login_required`; the cross-route rows are labelled injected. The envelope table lost its blanket "produced" comment. Each row is now labelled on its own, the login row uses `authentication_failed`, and the row with both a provider error and a cause is labelled injected. New produced rows were added for a Codex failed turn and a memory kill's cause. Every row in both test files was checked again against a cited sender; the remaining unlabelled frames (the supervisor's command, the progress request and its `{ ok: true }` reply, the coordinator's tool-turn command) now cite theirs too.
2. **Codex through the real senders.** New test: a Codex `agent_turn_failed` with `rateLimitExceeded`/429, normalized by `providerError('codex', …)` as `codexTurnError` does, goes through `runToolWorker` to a test supervisor, and through `runToolWorker`, the real `isolatedToolTurnAt` and an isolated `serveGuestTurn` to the coordinator's side. Both connections carry the full detail; both end cleanly after the one frame, and the worker's recorded order is frame, socket end, proxy close.
3. **Worker lifecycle.** Two new tests. One holds the controlled turn and shows a second connection to the worker's socket is refused once the first is accepted. The other disconnects the supervisor mid-turn and shows the turn's signal aborts before the proxy closes. Node ends the worker's side when the supervisor goes and refuses the failure frame as a write after that end, so that frame never reaches the wire; the test records that.
4. **Docs.** `design.md` and `ARCHITECTURE.md` now name both mappers: `turnEndOf` for the guest and `workerEnd` through `workerFailure` for the tool worker. They also name the detail helper both share, `withDetail`, and say the worker keeps its own login and resume rules so its frames stay `main`'s.

RED evidence. Each mutation was applied to a copy-backed source file, the named tests run, and the file restored from the backup and confirmed identical with `cmp`:

| Mutation | Fails |
| --- | --- |
| F1 senders keep `provider_error` only for a provider error with a result (Claude's failed result) | Codex sender test, worker frame test, guest final-frame test, codec envelope test |
| F2 `runToolWorker` leaves its listener open | listener test |
| F3 `runToolWorker` doesn't abort the turn when the connection closes | cancellation test (by its 20 s timeout) |

Pre-review impact check:

- No source file changed in this round; only tests and docs. The mutations above were run against the unchanged sources.
- Readers of the docs' claims: `git grep -n "turnEndOf\|workerEnd\|workerFailure\|withDetail"` under `intake-server/src` gives `turn-end.ts` (the definitions), `native-outcome.ts` (`turnEndOf`) and `worker-turn.ts` (`workerFailure`), as the docs now say.
- Frames on the wire: unchanged; no sender changed.

## 2026-12-09T18:05+11:00 — PR-C second merge of main

#529 conflicted with `main` again after #511, #515, #518 and #520 landed. Merged `origin/main` at `9cc220e0`. The only conflict was this file; both sides are kept, with the PR-B post-merge review section before the PR-C sections. The merge is not reviewed.

#511 removed the guest management listener: `managementServer` and `credential-http.ts`, its ports 14315 and 14317, `INTAKE_OPERATOR_ORIGIN` and the operator key at `/run/operator/key`. Search over every file this PR changes (`git diff --name-only origin/main...HEAD`), after the merge: `git grep -n -E "managementServer|credential-http|management listener|management server|1431[57]|INTAKE_OPERATOR_ORIGIN|/run/operator|operator key|operator_key"`. No matches. `providerProxy`'s callers after the merge are `catalog-main.ts`, `credential-main.ts` (now `() => providerProxy('codex')`), `guest-main.ts` and `tool-worker.ts`; none passes options, so each keeps port 14316 and `/run/egress`.

## 2026-12-09T18:27+11:00 — PR-C post-merge review (at fc48c0fa)

[#529](https://github.com/MitchReyno/InvenTree-Importer/pull/529) merged after round 3 under the stopping rule, so three parts had no review: the round-3 fixes (`6b52d367`), the first merge of `main` (`f7ecdeaf`, which moved #510's manifest check into `worker-turn.ts`) and the second (`0f54c6fb`, which brought in #511). A fresh review of the squash commit `fc48c0fa` against the deployed-path bar found no changed frame, close order, cleanup order or proxy default, and no drop event that can carry a value or fire on a normal turn. It found stale fixture citations and plan pointers, all fixed here, so nothing goes in the known-issue tracker.

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | Doc (fixture citations) | Both test files cite each fixture's sender by line. The first merge brought in PR-B (#512) and #510, which moved those lines, so every `session-adapters.ts` citation pointed at the wrong code, as did `native-turn.ts:46` and `:90`, `child.ts:337`, `child-lifecycle.ts:531` and `guest-turn.ts:153`. The fixtures still match their senders; only the pointers were stale | Re-pointed to the lines at `fc48c0fa`: the Claude failed result `session-adapters.ts:289–296`, its sign-in failure `:255–262` (throw at `:260–262`), its tool refusal `:279`, the unavailable resume `:354`, the Codex policy refusal `:606` and the Codex turn error `:684–705`; `native-turn.ts:62` and `:104`, `child.ts:343`, `child-lifecycle.ts:532`, `guest-turn.ts:151` |
| 2 | Nitpick | In the codec's provider table, the Claude-kind-on-a-Codex-turn row was injected but its own comment didn't say so | Labelled injected |
| 3 | Doc (other plans) | BI-029's task 4 still listed `tool-worker.ts` and `worker-outcome.ts`, and `catch-version-skew-early` placed the tool worker's manifest check at `tool-worker.ts:28-39` and `:30`. The check now runs in `workerTurn` (`worker-turn.ts`) through `sessionManifest`, and `worker-outcome.ts` is gone | Both plans now name `worker-turn.ts` and the codec |

Checked and found sound:

- **The merge resolution keeps #510's check exactly.** `workerTurn` reads the manifest through `sessionManifest` (v6 or v7 by its `schema_version`) and refuses anything but a `vmToolProfile`, the worker's provider, subscription authentication and a UUID-shaped lineage, with `invalid_tool_worker_route`, as #510's `tool-worker.ts` did. `tool-worker.ts` keeps the environment, `providerProxy(provider)` with its defaults, the `/run/turn/worker.sock` listener and `/home/node/sessions`.
- **The worker's lifecycle is `main`'s.** The connection is taken, the listener closed, the abort tied to the connection's close, the turn run, `{ outcome: 'done' }` or `workerFailure(error)` sent (nothing for a pending reap, a failed done send falling to the failure send), the socket ended, then the proxy closed. The abort listener is now added before `Frames` attaches its iterator; both run on the same tick, and abort's effects are synchronous while the iterator only settles a promise, so no read or abort can land differently.
- **Every reader acts where it did.** The supervisor returns on `done` and throws the rebuilt error before treating a frame as a request; the coordinator throws on a failure at the old `failure` checks and returns on `done` where `msg.done` was read; the probe reader returns on `done` and throws on any other known outcome with no detail, as `settledFailure` did. `probeTerminal` returns the answer only where it returned its outcome, and both removal checks still compare `terminalOutcome` with `worker_removed`.
- **The guest's final frame matches.** `ran` is set only when `execute` runs, and `journalTurn` returns `execute`'s outcome or throws, so `ran.outcome` is the journaled outcome; a replay sends `finalFrame({ outcome })`.
- **The drop event can't carry a value or fire on a normal turn.** It writes only the hop, field and reason enums. Real done frames carry neither field; every `NativeSessionError` code the server throws is registered, so a real cause is never `unregistered`; no refusal is thrown with a wrapped cause or a provider error, so the supervisor's refusal drop needs a forged frame.
- **The round-3 tests.** The Codex sender test uses the frame `codexTurnError` gives on `agent_turn_failed` (wrapped by `providerFailure`, which returns the same error) and the coordinator's tool-turn command. The listener test fails if the listener stays open. In the cancellation test, an instrumented copy showed why no failure frame is recorded: once the supervisor ends its side, Node replaces the worker socket's `write` with its write-after-end refusal, so `Frames.send` rejects with "This socket has been ended by the other party" and nothing reaches the wire, as the test's comment says.
- **#511.** No file this PR touches names the removed listener, its ports or the operator key. `providerProxy`'s callers (`catalog-main.ts`, `credential-main.ts` through `() => providerProxy('codex')`, `guest-main.ts`, `tool-worker.ts`) pass no options, so each keeps port 14316 and `/run/egress`.

Not a defect, noted for PR-D: the VM smoke ran at `fd99270a`, before rounds 1 and 2 moved the entrypoint's body into `runToolWorker`. The tests drive `runToolWorker` with a real proxy, but not the 12-line `tool-worker.ts`, whose values are unchanged by inspection. PR-D's smoke default mode will run it on the VM. #509's gap (the packaged tool worker's `/4` admission) can now be tested in-process through `runToolWorker`, as `shared-vm-turn-end.test.ts`'s harness does for `/3`; a comment on #509 says so.

### Open items

None from this review.

## 2026-12-09T16:54+11:00 — Resume advice follows the session's state ([#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490))

The post-merge review's finding 1: the failure's "What to do" offered resuming "if the session can be resumed", while the session page said every stopped session needs a fresh conversation. Neither said which was true.

### Facts, from the code

A message resumes a session only in `RESUMABLE` (`waiting_input`, `finished`, `interrupted`, `session-runner.ts`): the operator's chat appends an inbox item (`appendSessionInbox`, `tools/inbox.ts`), and the worker's sweep (`session-execution.ts`) re-queues the lineage's latest session in those states with pending items, unless its batch is paused or archived (`queueSessionResume`). An interrupted session's pending items that a failed turn left unacknowledged wake it the same way, since acknowledgement happens only on `finished`.

| State | Does a message resume it | What the operator does otherwise |
| --- | --- | --- |
| `interrupted` | Yes | Start a fresh session (`start-fresh-eligibility.ts` admits it) |
| `failed` | No | Start a fresh session |
| `resume_unavailable` | No | Start a fresh session |
| `waiting_for_login` | No; nothing moves it on | Sign in again, then start a fresh session |
| `cancelled` | No (Processing never revives a cancelled, superseded or replaced attempt, `setSessionState`) | Start a fresh session |
| `waiting_input`, `finished` | Yes | — |
| `running`, `cancelling` with a failure (an unconfirmed reap) | No; the slot is held | Wait: the held-capacity check releases the slot once the reap is confirmed and interrupts the session (`interruptSessionState`) |

Where each code whose guidance mentioned resuming settles (turn settlement in `runSessionTurn`):

| Code | Host | VM (`agent_turn_failed` with the code as its cause) |
| --- | --- | --- |
| `agent_process_failed`, `agent_delivery_failed` | `interrupted` | `failed` |
| `agent_input_closed` | `failed` | `failed` |
| `agent_cancelled` (the turn aborted because its attempt left `running`) | `interrupted`, or `cancelled` when the attempt was cancelled, superseded or replaced | the same: the runner checks the abort before the error; a guest-reported cause settles `failed` |
| `agent_worker_interrupted` (shutdown, start sweep, released slot) | `interrupted` (or `cancelled`) | the same |
| `agent_reap_pending` | stays `running` with its slot, then `interrupted` or `cancelled` once released | the same |

So one code settles in several states, and a session can change state after its failure is stored while that failure stays current: a reap-pending failure and the later interruption share a turn, and the second insert is dropped (`ON CONFLICT DO NOTHING`); an interrupted session can be queued again or cancelled. Text stored once can't be right in each without a condition.

### Decision

The failure summary read (`latestSessionFailures`, `agents/failures.ts`) already joins the session for its current turn; it now passes the session's state to `recoveryFor` (`failure-model.ts`), which gives an `interrupted`-category failure the advice for that state and leaves every other category's stored advice as stored. The stored `interrupted` recovery is "Wait until the process is confirmed stopped. The session then shows how to continue it.", true in any state, and `agent_process_failed` keeps only its own summary. Codes, categories, contracts and the retained diagnostic are unchanged; a failure stored with the conditional wording reads with the new advice. Other categories don't mention resuming and keep their text.

The delta spec's "Resume advice is offered only where a session can resume" now states this rule in place of the conditional wording, and a new requirement, "The session page says what continues a stopped session", covers the page and the job card. The design's remap bullet, the task 1 outcome and map, and the proposal's requirement list follow; `agents/ARCHITECTURE.md` and `frontend/ARCHITECTURE.md` describe the read and the page copy.

Considered and not taken: choosing the text at retention from the settled state, which goes stale when the session later changes state (above); and dropping server advice for the panel's line, which would leave the Agents page and drawers, which show the help without the panel, with no advice.

### Wording, before and after

| Where | Before | After |
| --- | --- | --- |
| Server, `interrupted` category (stored) | Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one. | Wait until the process is confirmed stopped. The session then shows how to continue it. |
| Server, `agent_process_failed` recovery | If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing. | (the category's) |
| Server, read for `interrupted` | (stored text) | Send the session a message to continue it, or start a fresh session. |
| Server, read for `failed` | (stored text) | This session can't continue. Start a fresh session. |
| Server, read for `resume_unavailable` | (stored text) | This session can't be resumed. Start a fresh session. |
| Server, read for `waiting_for_login` | (stored text) | Sign the agent in again, then start a fresh session. |
| Server, read for `cancelled` | (stored text) | This session was cancelled, so it won't continue. Start a fresh session to run the step again. |
| Server, read for `queued`, `waiting_for_capacity` | (stored text) | The session is queued to continue. |
| Server, read for `waiting_input`, `finished` | (stored text) | Send the session a message to continue it. |
| Server, read for `running`, `cancelling` | (stored text) | the stored text |
| `SessionChatPanel`, `interrupted` | This session needs a fresh conversation. History and queued messages will be kept. | This session was interrupted. Send a message to continue it, or start a fresh session. History and queued messages will be kept. |
| `SessionChatPanel`, `failed` | (same as above) | This session stopped with an error and can't continue. Start a fresh session to go on. History and queued messages will be kept. |
| `SessionChatPanel`, `resume_unavailable` | (same as above) | This session can't be resumed. Start a fresh session to go on. History and queued messages will be kept. |
| `SessionChatPanel`, `waiting_for_login` | (same as above) | Sign the agent in again, then start a fresh session to go on. History and queued messages will be kept. |
| `ProcessingJobCard`, interrupted attempt of an `interrupted` session | Interrupted. Start a new attempt to continue. | Interrupted. Send the session a message to continue it, or start fresh. |
| `ProcessingJobCard`, interrupted attempt of a `resume_unavailable` session | Interrupted. Start a new attempt to continue. | Interrupted and can't be resumed. Start fresh to continue. |

Unchanged: the panel's cancelled line, the send confirmations (an interrupted session's is already "Queued. The session resumes to answer."), and the card's line for an interrupted attempt with no session (an earlier native runner's), which keeps "Start a new attempt to continue." since this fix covers sessions only. The `NEEDS_RECOVERY` comment in `agents/session-list.ts` said every listed state needs a fresh conversation and now names the exception.

### Frontend search

`git grep -n -i -E "fresh conversation|fresh session|new attempt|resum|can't continue|Interrupted\." -- 'frontend/src/**/*.ts' 'frontend/src/**/*.tsx'`, leaving out tests, `frontend/src/test` and fixtures. Matches that state what to do or what happens after a session stops:

- `SessionChatPanel.tsx`: the stopped-session paragraph (changed), the send confirmations (checked, unchanged) and its two Start a fresh session buttons.
- `ProcessingJobCard.tsx`: `STATE_REASON.interrupted` (changed for sessions); `blockerLabels`' two "new attempt" lines are about inputs, not a failure.
- `agents/session-list.ts`: the `NEEDS_RECOVERY` comment (corrected).
- `processing/answered-line.ts`: an undelivered answer reads "‹step› will read it when it resumes", which is untrue for a `failed`, `resume_unavailable` or `waiting_for_login` session; reported to the coordinator, not changed here.
- `processing/start-fresh.ts` and `ProcessingWorkspace.tsx`: Start fresh's refusal reasons and the "About new attempts" help, which don't state what to do after a failure.

Every other match is about pausing batches, archived batches, uploads or executor recovery.

### Tests

- `intake-server/src/agents/session-failures.policy.test.ts`: `recoveryFor` for every state against hand-written advice; the settlement rows (host remaps and every VM-wrapped cause) checked at the state each settles in; and a rule that a message is offered exactly in `RESUMABLE`'s states and a fresh session in the stopped ones.
- `intake-server/tests/agents/session-failures.integration.test.ts`: a host and a VM CLI crash run through `runSessionTurn` and read through `/agent-sessions` and the session history; a stored failure with the old wording read in four states; the retained diagnostic unchanged.
- `SessionChatPanel.test.tsx`, `ProcessingJobCard.test.tsx`: every session state's line against hand-written copy, and the same rule.

The Processing fixture page (`frontend/tests/fixtures/processing.html`) takes `?images=interrupted` (a host CLI crash, settled `interrupted`) or `?images=vm-crash` (the same crash on a VM, settled `failed`), so both states can be shown without an agent; in both, the Images session has an answered question it hadn't read. The default page is unchanged.

No test compares the server's text with the frontend's directly: that would need one package to import the other's source (the frontend resolves `#/` through Vite, the server through `package.json` imports). Instead both test files keep the same hand-written rule table, citing each other, so a text that offers resuming where the runner can't, or misses a fresh session where one is needed, fails on its own side.

## 2026-12-09T17:37+11:00 — Pills and unread answers follow the same rule ([#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490))

The first pass left two more places that contradicted what a session state allows; both are the same class as the advice: page copy written for "stopped means failed".

### An unread answer's note

`processing/answered-line.ts` said "‹step› will read it when it resumes" for every session that wasn't running, including ones that never run again. Start fresh keeps the job's lineage and its inbox cursor (`replaceSession`, `processing/session-replacement.ts`; `src/processing/session-replacement.integration.test.ts` checks the pending item survives), so the fresh session reads what the old one didn't.

| Session state | Before | After |
| --- | --- | --- |
| `running` | waiting for ‹step› to read it | (unchanged) |
| `interrupted`, `waiting_input`, `finished`, `queued`, `waiting_for_capacity` | ‹step› will read it when it resumes | (unchanged) |
| `failed`, `resume_unavailable`, `waiting_for_login`, `cancelling`, `cancelled` | ‹step› will read it when it resumes | ‹step› reads it once a fresh session starts |

### State pills

`workState` read `interrupted` as Failed, so the page header, the job card, the session row and the step summary said Failed beside "Send a message to continue it". It now reads `interrupted` as waiting for the operator (a message or a fresh session continues it, and only the operator gives either), as it already reads `waiting_for_login`. `workPill` (`header/workSegments.ts`) gives a single attempt's or session's pill the word Interrupted, and reads an interrupted attempt whose session is `resume_unavailable` as Failed. The Processing overview's own step counts (`processing/source.ts`) count `interrupted` as waiting rather than failed, matching the step page.

Search: `git grep -n -E "workState\(|workPill\(|jobState\(|'interrupted'" -- 'frontend/src/**/*.ts' 'frontend/src/**/*.tsx'`, leaving out tests and fixtures. Matches and what each does now:

- `SessionPageHeader.tsx`, `SessionDrawerHeader.tsx`, `ProcessingJobCard.tsx`, `SessionRowItem.tsx`, `LotStatusPill.tsx`: pills through `workPill`, reading Interrupted (or Failed for `resume_unavailable`).
- `processing/lot-steps.ts` (step summary and lot cells), `AgentSessionTable.tsx` (Agents page), `operator/AgentLine.tsx`, `masthead/ActivityPopover.tsx`, `header/workSummary.ts`, `header/workSegments.ts` (`jobState`, `retainedState`, `batchState`): through `workState`, now Waiting for you. None says Failed for an interrupted job.
- `processing/source.ts`: the overview's counts, changed as above.
- `EarlierAttempts.tsx`: an earlier attempt's failure headline, not a state word; unchanged.
- `agents/session-list.ts` (`NEEDS_RECOVERY`), `AgentSessionCell.tsx` (`ENDED`), `SessionFailureDetails.tsx` (`FAILED_SESSION_STATES`), `ProcessingWorkspace.tsx` (`RECOVERABLE`), `ProcessingJobCard.tsx` (cancellable states): groupings that decide what's offered, not words; unchanged.
- Job states that are failed (`failed`, and `resume_unavailable` sessions) still read Failed.

Left as it is: the masthead's counted stage segments and the attention counts come from the server's `countStageWork` (`processing/steps.ts`), which counts `interrupted` among `failed`, so the masthead can still say "An attempt failed" for an interrupted job; the server's Needs-you item already says "attempt was interrupted". Changing those counts changes the attention contract's meaning, so it's reported for follow-up rather than changed here.

### Sweep re-wakes a crashing session

Checked, not changed (reported for the register). `wakePendingSessions` (`agents/session/session-execution.ts`) runs every worker pass (about 500 ms, `session-worker-main.ts`) and queues the latest session of any lineage in `waiting_input`, `finished` or `interrupted` with inbox items after its cursor. The runner acknowledges a turn's delivered items only when the turn settles `finished` (`runSessionTurn`, `session-runner.ts`), so a turn that crashes leaves them pending, and the next pass queues the session again with no new message. Nothing bounds this: the turn deadline is per turn, `MAX_STARTUP_RETRIES` counts only startup timeouts and a started turn resets it, and there's no backoff. Only pausing or archiving the batch, cancelling or Start fresh stop it. A scratch PG test (not committed) ran four crash-and-wake rounds from one message: each pass re-queued the session, the cursor stayed unset, four failures were retained on one attempt; with the batch paused the session stayed `interrupted`.

### Tests

`answered-line.test.ts` pins every session state's note; `SessionPageHeader.test.tsx`, `ProcessingJobCard.test.tsx` and `workSegments.test.ts` pin the pills, and `source.test.ts` the overview count, all with hand-written expectations.

## 2026-12-09T18:32+11:00 — #490 review round 1 (at 9d1eef32)

Round 1 found the same class five times: advice and pills decided by the session's state alone. What continues a session also depends on whether its attempt is still current and whether its batch is paused or archived. The fix builds that rule once and makes every surface derive from it.

### The shared rule

`sessionContinuation` (`contracts/src/session-continuation.ts`) takes the session's state, `current`, `paused` and `archived`, and returns what continues it: `replaced`, `archived`, `paused`, `message`, `queued`, `running`, `fresh` or `sign_in`.

- **Current** means the attempt is still a job's current one: the server reads `EXISTS (processing_job.current_attempt_id = attempt.id)`, and the frontend compares the Processing read's `attempt_id` (the same column, through `processing_lot_work`) with the attempt a page is pinned to, or uses the drawer's `live`. Start fresh, a retry and a restart all move `current_attempt_id`, and the wake sweep only wakes an attempt with its job's highest number, so a non-current attempt never resumes.
- **Paused** is `agent_batch_pause`, and **archived** is `capture_batch.archived`; `wakePendingSessions` skips both, so a message waits.
- The server's `recoveryFor` (`agents/failure-model.ts`) and the frontend's chat panel, job card and answered line call it; the server's facts come from one SQL fragment (`SESSION_FACTS` in `agents/failures.ts`) used by both failure reads.

**No contract change.** The rule is a new pure function and types exported from `@invimport/contracts`; no schema, DTO, OpenAPI or generated byte changed (`check:generated` passes), and every fact the frontend needs was already in the Processing read and the session history.

### Findings and decisions

1. **Replaced attempt.** A page pinned to an attempt its job has moved on from, or a drawer that isn't `live`, is history: the chat panel says "A newer session has taken over from this one. This one is kept as history.", offers no Start fresh, closes its composer, and the conversation's attempt divider offers no Start fresh. The server's advice for it is "A newer session took over from this one, so this one won't continue." The page header's pill now uses the drawer's `attemptPill`, so a replaced attempt reads Replaced on both (it read Queued on the page).
2. **Paused batch.** The interrupted line, the send confirmation (for every state a message or the queue would continue), the job card, the unread-answer note and the server's advice all name Resume. An archived batch's interrupted session says to resume the batch, without Start fresh, which is refused there.
3. **`resume_unavailable` on an `interrupted` job.** `sessionAwareState` (`header/workSegments.ts`) reads that pair as `resume_unavailable`. `workPill`, the lot table and its word (`lotStepWord`, which now also says Interrupted as the card does), the step summary, the overview's counts (`FAILED` includes `resume_unavailable`) and the group lot pills read through it. `lotStatus` takes the owning session's state; held and departed lots keep their own pills.
4. **Stored diagnostics.** Main's writer strings are back for the `interrupted` category and `agent_process_failed`, which departs from the earlier "stored recovery says only to wait" decision above. `readSessionFailure` now projects the advice too, joining the session by attempt so an earlier turn's details also get today's advice; a row with no session keeps what it stored.
5. **Fixtures.** The hand-written PG row is gone. The PG cases run a real host crash through `runSessionTurn`, then `setBatchPause`, `wakePendingSessions`, the batch edit that archives, the replacement route, the cancellation route and `recoverHeldCapacity` with a confirmed VM reap; each cites the server code it follows. `?images=interrupted` now has host metadata (`native-agent/2`, `runs_on: 'host'`, `web: null`, from `runsOn` and `sealedWeb`), the stored diagnostic keeps the writer's text, the reads give the projected advice, and the crash variants' earlier attempts carry the refused-setup failures the history lists.
6. **Docs.** `frontend/ARCHITECTURE.md` (the unread-answer note, pills, chat panel and "What to do"), `intake-server/src/agents/ARCHITECTURE.md` (failure advice), the delta spec, `design.md` and `tasks.md` were re-read against the code and updated.

### Surfaces and facts

Each cell says how the surface follows the fact, and the test that pins it.

| Surface | State | Current attempt | Paused | Archived | Group membership | Login | Cancellation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Failure summary (list, history) | `recoveryFor`; unit table, PG crash | PG Start fresh | PG pause then wake | PG archive | per attempt; the page's send reason covers a held or departed lot | unit table | PG cancel |
| Failure details | same function | PG Start fresh | PG pause | PG archive | as above | unit | PG cancel |
| Chat panel line and composer (page, drawer) | `NEXT_STEP` table test | replaced test per state; Start fresh then reopen | paused tests | archived test | existing `sessionSendReason` tests | table test | table test |
| Send confirmation | per-state test | composer closed | paused tests per state | sends refused by the page's reason; drawer retry is TODO(#466) | n/a | per-state test | composer closed |
| Job card reason and pill | card table | always current | card paused test | card archived test | n/a | `STATE_REASON` | existing test |
| Page and drawer headers | header table | Replaced row | pill uses `workState` with no paused context, as before | n/a | n/a | header row | Cancelled row |
| Lot table, step summary, counts | surfaces test | n/a (current job only) | existing paused tests | n/a | n/a | existing | existing |
| Group lot pills | surfaces test | n/a | `workPill` paused context | n/a | held and departed test | n/a | n/a |
| Session rows | session state, as before | row is the newest attempt | existing | n/a | n/a | existing | existing |
| Unread-answer note | per-state table | the job's current session | paused rows | archived rows | n/a | table row | table rows |

Missed pairs found by the pass and fixed: the page header for a replaced attempt (read Queued), the confirmation for `waiting_input`, `finished` and `queued` in a paused batch, and the unread-answer note in a paused or archived batch.

### Pre-review impact check

- **Readers of changed code.** `recoveryFor` is read by `latestSessionFailures` (session list via `sessions.ts`, history via `tools/history.ts`) and `readSessionFailure` (the details route). `workPill` is read by the job card, both headers (now via `attemptPill`), `SessionRowItem` and `LotStatusPill`. `lotStatus` is read by `listedLots` and `groupLots`; the snapshot builder sets `sessionState` itself. `lotStepWord` is read by `LotTable`. `chatConfirmation` is read only by the panel.
- **Siblings, by search.** `git grep -n -E "workState\(|workPill\(|lotStatus\(|recoveryFor\(|'interrupted'" -- frontend/src intake-server/src`, tests and fixtures left out. `lot-steps.ts` (two sites) and `source.ts` counts now go through `sessionAwareState`; `SessionRowItem`, `AgentSessionTable`, `AgentLine` and `workSummary` read the session's own state, which already gives Failed for `resume_unavailable`; `EarlierAttempts` prefers the session state the same way; `ActivityPopover` and the masthead segments read the server's counts (#528, out of scope); `NEEDS_RECOVERY`, `ENDED`, `FAILED_SESSION_STATES`, `RECOVERABLE` and the card's cancellable list are groupings, unchanged.
- **What moved.** Nothing changed order in a request or a turn: the facts are read in the same statement as the failure, and the frontend derives during render.
- **Set and cleared.** No state was added. The pause row, the archive flag and `current_attempt_id` are set and cleared by their owners; every read derives from them. A page's facts come from two reads (Processing and history) that refresh on the same live hints, so after Start fresh the page can show the previous read for one refresh; the composer's existing `pageSendReason` has the same window.

### Tests and RED

New and changed tests, all with hand-written expectations: `contracts/tests/session-continuation.test.ts`; `intake-server/src/agents/session-failures.policy.test.ts` (stored strings restored, paused, archived and replaced advice); `intake-server/tests/agents/session-failures.integration.test.ts` (crash then pause, wake and queue; archive; Start fresh; reap then recovery; cancel); `SessionChatPanel.test.tsx` (paused, archived, replaced per state); `SessionPage.test.tsx` (Start fresh, then reopening the old attempt); `InterruptedSessionSurfaces.test.tsx` (the exact pair on every surface); `ProcessingJobCard.test.tsx`, `answered-line.test.ts`, `SessionPageHeader.test.tsx` and `source.test.ts`.

On origin/main fc48c0fa they fail: frontend 47 of 146, intake unit 4 advice tests (`recoveryFor` absent), PG 8 of 12, all on advice assertions, and the contracts test can't load the module. On 9d1eef32, the surfaces test fails the `resume_unavailable` pair in the lot table, counts and group pills.

### Left open

- The sweep that re-wakes a crashing session is [#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527) (High), and the masthead's count of an interrupted job as failed is [#528](https://github.com/MitchReyno/InvenTree-Importer/issues/528) (Low). Neither is changed here.

## 2026-12-10T01:29+11:00 — #490 redesign: the server works out the continuation

Round 2 found five more cases of round 1's class: advice worked out from part of the facts. Each surface, and the server's failure reads, held only some of what the gates read, so each round found a gate the shared rule missed: a cancellation committed before the worker's sweep, a lot back in the queue, a group lot Match holds or that has left, and a Start fresh that Match refuses. The loop was not converging, so the design changed: the server alone decides, and every read carries the result as an additive `continuation` field. `design.md` ("The server works out how a session continues") has the field and the rule table.

### The rule table

| Facts | Action | Steps first | Also |
| --- | --- | --- | --- |
| No session state | `none` | none | |
| The viewing job holds a newer attempt | `replaced` | none | |
| The job is back in the queue (`current_attempt_id` null), or the attempt is `superseded` | `history` | none | |
| Attempt committed `cancelled`, session not `running` or `cancelling` | `fresh` | Resume archived batch | `stopped: cancelled` |
| `waiting_input`, `finished`, `interrupted` | `message` | Resume the batch's agents, Resume archived batch | a held or departed group lot: `lot` with a peer to message, or `none` when no lot can |
| `queued`, `waiting_for_capacity` | `queued` | Resume the batch's agents, Resume archived batch | |
| `running`, `cancelling` | `running` | none | the failure's recovery says to wait until the process is confirmed stopped |
| `failed`, `resume_unavailable`, `cancelled` | `fresh` | Resume archived batch | `stopped`, and `fresh_refusal` when Start fresh is refused for another reason |
| `waiting_for_login` | `fresh` | Resume archived batch, sign in | `stopped: waiting_for_login` |

### The generator's fact space

`intake-server/tests/agents/session-continuation.integration.test.ts` draws each case from a fixed seed (`CONTINUATION_SEED`, default 490) and prints the seed and case on failure.

- **One-lot cases** (`CONTINUATION_CASES`, default 40): the session state (every `SessionState` except `waiting_for_capacity`, which no session path writes); the attempt's standing: current, replaced through the Start fresh route or a later attempt, back in the queue (hand-set as `queueLotWork` writes it, cited), or cancelled through the cancellation route before the sweep; the batch paused (`setBatchPause`) and archived (the batch edits route). After arranging, a case reads the Processing read, the Agents list row and its lots, and the history read's attempt and lots, and checks they agree; then it checks the gates: a `message` session wakes on a send once each step in `needs` is cleared in order, a `queued` one is enqueued by the wake sweep, a `fresh` one's Start fresh eligibility matches `fresh_refusal`, a `replaced` or `history` one refuses sends with `session_not_reading`, and any other wakes on no send.
- **Group cases** (`CONTINUATION_GROUP_CASES`, default 16) on one formed batch of three research lots after its first turn: the session state (`waiting_input`, `finished`, `interrupted`, `failed`), Match holds on a random subset of lots through the `/match/checks` route, the viewing lot, pause and archive; halfway, a lot leaves through the cancellation route, and three quarters in, Match requeues one (hand-set as `lot-groups.test.ts` does). Read cursors are acknowledged directly before each case, as the session's `read_inbox` does, so each wake is decided by the case's own send.
- **Named regressions**: nine one-lot cases (an interruption a message resumes; paused; archived and paused; an archived VM crash settled `failed`; cancelled before the sweep; replaced by Start fresh; back in the queue; `resume_unavailable`; queued while paused) and four group cases (a held lot through a peer; every lot held; a stopped group's held lot waiting for Match before Start fresh; the same in an archived and paused batch), plus the large run's find below.

Found by the generator while building it: `waiting_for_capacity` is never written as a session state, so it can't be reached; a stopped group with a held lot has its Start fresh refused with `match_waiting`, so the continuation carries `fresh_refusal`; and in an archived batch `batch_archived` masked that refusal, so eligibility is read as if unarchived.

### Generator results

- Default seeds (490 one-lot, 491 group; 40 and 16 cases): all pass, with every named regression. One-lot actions seen: `replaced` 7, `history` 7, `fresh` 8 (+ `unarchive` 3, + `sign_in` 1), `running` 5, `message` 3 (+ `resume_agents` 3), `queued` 2 (+ `unarchive` 1). Group: `message` 6, through a peer from a held lot 1 and from a departed lot 2, `none` with every lot held 3, `fresh` 5, `replaced` 3.
- Large run (`CONTINUATION_SEED=4900`, 400 one-lot and 80 group cases): all pass after one fix. It covered every action, every step combination including `resume_agents` then `unarchive`, held and departed lots through a peer (13 and 5), and with none (5 and 2).
- The large run found one case: an idle (`waiting_input`) session cancelled in an archived batch. Before the sweep its row isn't replaceable, so Start fresh refuses `session_not_replaceable` ahead of the archive check. The continuation already said so (`fresh_refusal`); the generator's own expectation assumed the archive came first. Fixed in the test, with a named regression.
- Not reached: a group continuation of `history` (a group every lot has left, which the sweep ends); a requeued group lot reads `replaced` once Match settles and a new attempt claims it.

### Findings 6 and 7

- `InterruptedSessionSurfaces.test.tsx` gives each group lot its own job ID, carries the continuation in both reads, and checks a held lot reads Waiting on Match from the Processing read and the history alike.
- The proof fixture's list row carries the host metadata (`runs_on`, `web`) the history read gives, every read carries the continuation, worked out with the fixture's pause, and `ProcessingProof.dom.test.ts` validates the Processing, list and history reads against the contracts under each variant and checks that the three reads agree for the same attempt. The validation found and fixed four drifts: the list row's failure carried the full diagnostic instead of the summary, its earlier attempts lacked `job_id` and `occupies_slot`, the Research history lacked `start_fresh`, and the Examine history's session state was `running` where the other reads say `waiting_input`.
- The delta spec separates the stored crash (the writer's recovery) from the advice a read projects.

### Frontend

`processing/continuation.ts` renders the field; nothing in the frontend works out how a session continues. `SessionChatPanel` takes the shown attempt's continuation (pinned or not) from the latest history read; a send confirms only "Queued.", so a pause or Resume landing later changes only the advice above the box. Both headers read Replaced for a replaced session, and Ended for one kept as history whose attempt isn't superseded. The card, an unread answer's note and the snapshot's group lot pills read the Processing job's continuation. `sessionAwareState` stays only for pills and counts, which classify state and can't contradict the field. The test fixtures fill each history attempt's continuation with `serverContinuation` (`frontend/src/test/continuation.ts`), which follows `decideContinuation` for one job's session outside a group and cites it; group, held-lot and refused cases set theirs by hand.

### Pre-review impact check

- **Readers of changed code.** `continuation` is read by `recoveryFor` (both failure reads), `SessionChatPanel` (through `SessionPage` and `SessionPanel`), `attemptPill` (both headers), `ProcessingJobCard`, `answeredItems` and `answeredLine`, and the snapshot's group lots in `source.ts`. `readSessionLots` now takes the config and is read by the list and the history; `latestSessionFailures` takes views and runs in the caller's transaction.
- **Siblings, by search.** `git grep -n -E "sessionContinuation|chatConfirmation|NEEDS_FRESH_SESSION|RESUMES_ON_MESSAGE|nextStep\(" -- frontend/src intake-server/src contracts/src`: only the chat panel's new `nextStep`. `git grep -n -E "fresh session|send a message|press Resume|Resume the batch" -- frontend/src`, tests and fixtures left out: the remaining matches are send and command gates (why a button is disabled), not continuation advice, and `ProcessingWorkspace`'s archived Start fresh reason now uses the contracts' refusal text.
- **What moved.** The server reads continuations after eligibility in the list and Processing reads, in the same transaction, so they agree with the rest of each read. The failure reads now run in a transaction.
- **Set and cleared.** Nothing is stored: the field is derived on each read.
- **Adversarial pass.** Events that can land between a page's reads: a pause or Resume (the next read's continuation changes, the confirmation doesn't; tested in both orders), Start fresh (the pinned attempt reads `replaced`; tested), a cancel committed before the sweep (`fresh`, `stopped: cancelled`; named regression), Match holding or releasing a lot (group regressions and cases), a requeue (`history`; named regression and the group's three-quarter event).

## 2026-12-10T14:55+11:00 — #490 review round 3 (at 0b86dabc)

Round 3 found six blockers. Two are more cases of the class the redesign meant to end: the server's projection re-derived the runner's gates from membership and Match flags, so a lot the inbox took could still be parked by delivery or the claim (finding 2), and the frontend's composer reason and answer note still composed their own advice (findings 3 and 4). The shared rule: advice may only restate what the gates the runner calls decide. So the projection now calls those gates, and the frontend renders only the server's field.

### Findings and decisions

1. **Old tabs reject the field.** The four response schemas refuse unknown properties, so `continuation` is negotiated: every current build sends `x-intake-read-level: 1` (`READ_LEVEL`, `contracts/src/client-level.ts`), and the three reads that carry it deep-strip it for a request without it (`forReadLevel`, `intake-server/src/api/read-level.ts`). Tested both ways: a level-0 request's Processing, list and history reads validate against today's schemas minus `continuation` (Ajv 2020, `tests/support/read-level-zero.ts`) and equal the level-1 reads with the field removed; a new page given a read with no `continuation` shows no advice and no send reason, and an unread answer says only that it hasn't been read. The spec's "readers ignore unknown fields" claim is replaced.
2. **The projection calls the runner's gates** (table below). `waits_for` names a gate past the operator's steps that parks the work (`match`, `identity`, `inventory`); `queued` now carries `lot` when the inbox refuses the viewing lot's sends; a claim that would settle the session without a turn reads `history`; an idle session the sweep wakes with no message reads `queued`.
3. **The composer's reason is factual.** `sessionSendReason` says only "This session isn’t reading this lot’s messages.", and only when the shown attempt's continuation has `lot`; which lot to send from comes only from `continuation.lot.via`. Page and drawer regressions with every lot held.
4. **The answer note keeps every gate.** `deliveryNote` composes the operator's steps, Match clearing the lot and `waits_for`, and a fresh session's refusal. The PG answer test pauses, answers, holds the lot on Match, clears Match, and checks the answer is still unread and the claim parks; Resume then delivers it.
5. **The generator observes the gates itself.** See "The generator" below.
6. **The proof serves the projected recovery.** `ProcessingProof.tsx` renders the interrupted recovery through `continuationAdvice`; `ProcessingProof.dom.test.ts` asserts the exact recovery on the list, history and details reads for the host crash and the VM crash.

### The gate predicates

| Gate | Predicate | File | Runner caller |
| --- | --- | --- | --- |
| The inbox takes a send naming the session | `inboxRefusal` (extracted) | `intake-server/src/agents/tools/inbox.ts` | `appendSessionInbox` |
| A group lot's items are delivered | `memberBlock` (extracted), `memberRunnable`, `deliveryLineages` | `agents/session/group-turn.ts`, `lot-delivery.ts` | `deliveryLineages` (runner's claim and delivery, `handlers.ts` read cursor), `turnOwed`, `groupPendingInbox`, `groupNeedsWake`, `retainHeldLotWaits`, the runner's `runnableLineages` |
| An idle session wakes with no message | `resumeOwed` (extracted: `pendingSessionInbox` or `groupNeedsWake`, then `turnOwed`) | `agents/session/lot-delivery.ts` | `queueSessionResume` |
| A queued resume's claim goes back to idle without a turn | `resumeWithdrawn` (extracted, with `withdrawnOnly` moved beside it) | `agents/session/lot-delivery.ts` | `runSessionTurn`'s claim |
| The queued scan takes the attempt | `attemptNotHeld` | `processing/match/held.ts` | `session-execution.ts` queued scan, `slots.ts` |
| A one-lot claim runs | `claimGate` (extracted, with the pin check passed in: `claimPinnedIdentity` for the runner, `lookAtPin` for reads) | `agents/session/claim-gate.ts` | `runSessionTurn`'s claim |
| A group lot's claim | `memberClaim` (extracted), `lookAtPin` | `agents/session/group-turn.ts` | `claimGroupLots` |

Each extraction moved code without changing it; the runner calls the extracted function where the inline code was, in the same order and the same transaction. Proven by the runner's own PG files run unchanged (results below).

### The generator

`tests/agents/session-continuation.integration.test.ts` was rewritten. Each case settles its session through the runner (`runSessionTurn` with a scripted driver: a failure code, an open question, an inbox submission during the turn, or a clean end), then reaches the rest through routes: Start fresh, cancellation, pause, archive, Match checks, the Capture observation edit for a sealed pin. It reads every surface's continuation, then observes, independently of the returned action:

- whether the inbox takes a send from each lot (`submitSessionInbox` through the route);
- whether the wake sweep queues the session (`wakePendingSessions` with a recording scheduler);
- whether a claim starts a turn (`runSessionTurn` with a probe driver, so a parked claim, a waiting claim and a settled claim are each seen);
- whether the replacement route takes Start fresh, on an isolated copy of the batch with archive checked first, as `lockCaptureForInputs` does.

It then checks: `message` turns exactly when there are no `needs` and no `waits_for`; `queued` turns on its own claim; `fresh` matches the replacement route's answer; `replaced`, `history` and `none` turn on nothing. It prints the seed and case on failure. Named regressions keep rounds 1–3: the eleven one-lot cases, and the group cases (held via a peer; every lot held; every lot held while paused; a failed group's anchor; a failed held lot in an archived batch; a Capture edit's broken pin, `waits_for: identity`; queued with every lot held).

Found by the generator while building it: a group the runner settles failed reads `fresh` through its anchor lot, not `fresh` with a Match refusal; a held lot of a failed group in an archived batch reads `history`; an idle group with pending notices (`match_hold`, `lot_left`) is woken by the sweep with no message, so the projection now says `queued` (`wakes`); the two copies of a group can name different peers among equals, so the comparison checks only that a peer is named; Match refuses (`match_not_searchable`) to check a failed group's lot whose evidence changed, so that hold is unreachable and the case goes on without it.

The large run (`CONTINUATION_SEED=4900`) found one projection gap: a queued group whose pending items belong only to lots that can no longer run (one Match holds, one whose identity an edit broke) is put back idle by its claim (`resumeWithdrawn`), so no turn starts until a new message. The projection said `queued`. It now reads the same predicate and says `message`; a unit test and a named group regression keep it. The runner's claim calls the extracted predicate unchanged.

### Adversarial pass

The reads, the gates and the projection run in one transaction, so events land only between a read and the operator's next action. For each: a pause or Resume (the steps change at the next read; the answer test covers pause, Match hold and Resume in sequence); a Match hold or release (group cases and regressions, held subsets random); a Capture edit breaking a sealed pin (`waits_for: identity`, regression); a lot leaving (half the group cases); a cancel before the sweep (regression); Start fresh (`replaced`, regression); an inbox item submitted mid-turn (`queued` outcome); a requeue (`history`). New events added to the generator: the Capture edit and the mid-turn submission.

### Pre-review impact check

- **Readers of changed code.** `inboxRefusal`: `appendSessionInbox`, `readGates`. `memberBlock`: `memberRunnable`, `memberClaim`, `readGates`. `memberRunnable`: `deliveryLineages`, `retainHeldLotWaits`, and through `deliveryLineages` the runner's claim and delivery, `turnOwed`, `groupPendingInbox`, `groupNeedsWake`, `runnableLineages` and `handlers.ts`. `memberClaim`: `claimGroupLots`, `readGates`. `claimGate`: `runSessionTurn`, `readGates`. `resumeOwed`: `queueSessionResume`, `readGates`. `resumeWithdrawn`: `runSessionTurn`, `readGates`; `withdrawnOnly` has no other caller. Search: `grep -rn "inboxRefusal\|memberRunnable(\|memberBlock(\|memberClaim(\|claimGroupLots(\|claimGate(\|lookAtPin\|attemptNotHeld(\|deliveryLineages(\|groupNeedsWake(\|turnOwed(\|pendingSessionInbox(\|resumeOwed(\|resumeWithdrawn(\|withdrawnOnly(" intake-server/src`; every match is listed above.
- **Siblings.** The pin check is the only sibling that writes (`claimPinnedIdentity` releases a broken pin); reads pass `lookAtPin`, which only looks, so a read never repairs or releases. The frontend's other advice (`continuationAdvice`, the card, the pills) already rendered only the field.
- **What moved.** The runner's inline claim checks now run inside `claimGate`, in the same order; `queueSessionResume`'s pending check inside `resumeOwed`. Nothing runs before or after them that didn't.
- **Set and cleared.** Nothing new is stored; the field and the read level are derived per request.

The runner's own PG files showed one change of advice, kept: an interrupted session whose inbox already holds a message, in a paused or archived batch, now reads `queued` ("…then the queued session continues") instead of telling the operator to send another message, because `resumeOwed` says the sweep queues it once the steps clear. `session-failures.test.ts` checks the archived case both with and without a message taken, and the spec's pause-and-archive scenario says so.

## 2026-12-10T17:47+11:00 — #490 review round 4 (at cb02328f)

Round 4 found five blockers. Mitch's decision: a finding that is already a problem on `main` is out of scope and becomes a known issue; this branch fixes only what it introduced or made worse.

### Classification

| # | Finding | Class | Evidence |
| --- | --- | --- | --- |
| 1 | A queued group's unread answer says a Resume reads it, though a Capture edit took the lot out of delivery | Pre-existing | `main`'s note promises the same: "Research will read it when it resumes" (`frontend/src/processing/answered-line.ts:59` on `origin/main`), and the runner delivers the same way on both. The branch's `queuedGroup` keeps only the claim's waits, so its "reads it once you resume the batch's agents" is the same promise. Draft known issue 1. |
| 2 | A retained `shared-vm-agent/2` session reads as resumable by message, but its claim fails it | Pre-existing | On `main` the send confirms "Queued. The session resumes to answer." (`SessionChatPanel.tsx:131`), and the claim settles it `failed` with `agent_profile_retired` (`session-runner.ts:1039–1061`), the same as the branch. Draft known issue 2. |
| 3 | The failure details read gives the anchor lot's advice while the history gives the viewing lot's, and reads outside one snapshot | Introduced | `main`'s details read returns the stored diagnostic (`failures.ts:109–127` on `origin/main`), the same as its history, so they agree. Projecting the recovery per view, and reading the gates in a plain `BEGIN`, are this branch's. Fixed. |
| 4 | A new tab on an old server shows "Interrupted. Start a new attempt to continue." on the step card | Pre-existing | `main` shows the same text on every interrupted card (`ProcessingJobCard.tsx:25,91` on `origin/main`), and on an older server the branch's card falls back to it. The branch's spec and architecture claimed no advice is shown without the field; those claims are narrowed to the session page, the drawer and answer notes. Draft known issue 3. |
| 5 | The seeded test can't tell an autonomous wake from one its own probe caused, and doesn't check Start fresh for `none` | Introduced | The generator is this branch's. Fixed. |

The three pre-existing findings are filed as known issues [#542](https://github.com/MitchReyno/InvenTree-Importer/issues/542) (finding 1), [#543](https://github.com/MitchReyno/InvenTree-Importer/issues/543) (finding 2) and [#544](https://github.com/MitchReyno/InvenTree-Importer/issues/544) (finding 4), all Medium and related to #490.

### Fixes

- **Finding 3.** The details read takes an optional `job_id`: the lot whose view of the session the recovery is for. By default it is the attempt's own job, and another lot of its group may be named; any other job is not found. The read now runs in one repeatable-read snapshot, as the history and the list do. The contracts add the query parameter, and both clients' `failure` take an optional `jobId`. `SessionFailureDetails` passes the lot it is shown for, from the drawer (`SessionPanel`), the session rows (`SessionRowItem`), the conversation's dividers (`ConversationRow` → `AttemptDivider`) and the Agents table (`AgentSessionCell`). A PG test holds a group's anchor lot on Match. It checks that the details for the peer and for the anchor each match that lot's history, and that a job outside the group is not found.
- **Finding 5.** The generator now probes each case on separate copies, so no probe sees another's effects:
  - one copy with no message (the sweep, then a claim), to see what happens by itself;
  - one copy for each lot's send (for a one-lot session, the viewer's);
  - the replacement copy, as before.

  Each probe sweeps with a recording scheduler and then claims with a driver that drains the runner's deliveries. It records the inbox's answer, whether the sweep enqueued the attempt, the claim's outcome, whether a turn started, and whether the turn read the probe's own message. Each assertion then uses one of these observations:
  - **any action but `queued`:** no turn starts with no message;
  - **`queued`:** the no-message copy turns once the steps clear and nothing waits, and the sweep enqueued it;
  - **`message`:** the named lot's send turns exactly when nothing waits, the sweep enqueued it, and the turn reads that message;
  - **the viewer's own message:** for a queued session it goes in with the turn, except where a Capture edit broke the viewer's identity (known issue 1);
  - **`none`, `replaced` and `history`:** Start fresh is refused;
  - **`none`:** no lot's send starts a turn.

  Only the lots the checks use are probed (the viewer and the lot it names, or every lot for `none`), and the group default drops to 4 cases. The group cases and tests move to `src/agents/session-continuation-groups.integration.test.ts`, sharing `tests/support/continuation.ts` with the one-lot file, so the PG shards can split them. New named tests:
  - "a peer's turn after Resume leaves an answer unread on a lot a Capture edit took out of delivery", which records the runner behaviour behind known issue 1;
  - the details test above.

### Pre-review impact check

- **Readers of changed code.**
  - `readSessionFailure`: the details route only.
  - The details route: both contracts clients.
  - `FailureLoader` and `SessionFailureDetails`: `SessionPanel`, `SessionRowItem`, `AttemptDivider` (through `ConversationRow`), `AgentSessionCell` (through `AgentSessionTable` and `AgentSessions`), and `ProcessingWorkspace` and `SessionPage`, which pass `client.failure` through.

  Search: `grep -rln "readSessionFailure\|FailureLoader\|loadFailure\|load={client.failure}\|failure: client.failure" intake-server/src frontend/src contracts/src`, outside tests: the 12 files named. Each loader now forwards the third argument or ignores it, and test loaders with two parameters still type-check.
- **Siblings.** The summary read (`latestSessionFailures`) already projects per view inside the list's and the history's repeatable-read transactions. The details read was the only failure read outside one.
- **What moved.** The details read's viewing job is now its caller's, not always the attempt's job. The default keeps the old behaviour for a caller that names none, including an older tab.
- **Set and cleared.** Nothing is stored.

### Adversarial pass

The details read now reads the failure, the group's lots and the gates in one snapshot. A pause, a Match hold, a send or Start fresh landing during the read is either wholly before it or wholly after. The pause-then-message case the review named can no longer mix two states. A `job_id` that names a lot which has left the group is still one of its lots (`groupMembers` keeps departed lots), so it gets that lot's `departed` advice, as its history does. The generator's copies are arranged alike. Each copy is read before it is probed and must read alike, with peer IDs normalised to whether a peer is named. Any difference between copies fails the case instead of being blamed on the gates.

### Open items

- [#542](https://github.com/MitchReyno/InvenTree-Importer/issues/542) (Medium): a queued group's unread answer note promises Resume reads it, though a Capture edit took its lot out of delivery. `TODO(#542)` marks the production site, `queuedGroup` in `intake-server/src/agents/session/continuation.ts`, and the generator's exclusion and the peer-turn regression in `src/agents/session-continuation-groups.integration.test.ts`.
- [#543](https://github.com/MitchReyno/InvenTree-Importer/issues/543) (Medium): a retained `shared-vm-agent/2` session reads as continuing by message, but its claim fails it. `TODO(#543)` at `readGates` in `continuation.ts`.
- [#544](https://github.com/MitchReyno/InvenTree-Importer/issues/544) (Medium): on a server without continuations, an interrupted step card says to start a new attempt. `TODO(#544)` at the card's fallback in `ProcessingJobCard.tsx`.

## 2026-12-10T19:04+11:00 — #490 review round 5 (at 3f211e3a)

Round 5 found three blockers, with no production fault: two test weaknesses and one docs claim. Findings 1 and 2 are more cases of round 4's class: the generator didn't check each expected effect independently. The shared rule is that a probe observes the one event it caused and the exact reason the runner gives, and nothing the probe makes after the fact can stand in for either.

### Findings and fixes

1. **A second send could stand in for the first.**
   - The probe now sends once and tracks that inbox item by its ID. The runner's delivery text starts `Inbox item <id> (`.
   - After clearing Pause and Archive, the probe sweeps and claims again without sending.
   - Only when the inbox refused the first send (`batch_archived`) does it send once more, separately marked, and track that item instead. `assertTaken` asserts the refusal before the steps, and that this one later send was taken. Where the first send was taken, it asserts that the probe didn't send again.
   - A `queued` lot the session reads (no `lot`) now has its send asserted as taken, before its delivery is checked. Delivery is checked whenever nothing waits, except where #542 applies.
2. **The exact gate.**
   - The archived group regression (`queued`, lot 1 edited, lot 0 held, archived) now asserts `waits_for: ['identity']`.
   - Every generated and regression case now carries the gates its arranged facts can close (`causes`): Match only when a hold was applied, identity only when a Capture edit broke a pin, and nothing for one-lot cases. Every wait the continuation names must be one of them.
   - A group case that waits for Match is read again after Match clears (`settleClear`) on its no-message copy. Match's wait must be gone, and what remains must still be one of the case's causes.
   - Identity's gate isn't cleared one at a time: clearing it needs a new lead identity, which these fixtures don't run. The exact reason is pinned by the two identity regressions and the causes check.
3. **The docs claimed the failure reads carry `continuation`.** `intake-server/src/agents/ARCHITECTURE.md` and the delta spec now say:
   - the Processing read, the session list and the history read carry the field;
   - failure summaries and the details read keep the `SessionFailure` shape and use it only to render `recovery`.

   Re-read against the code: `forReadLevel` strips it from exactly those three reads (`api/read-level.ts`), and `SessionFailure` and `SessionFailureSummary` have no such field (`contracts/src/session-failures.ts`). `design.md` already said this. The frontend architecture names the field only on those reads.

### Mutations

Each mutation was applied to a backup-protected copy, run, restored from the backup and confirmed with `cmp`:

- **Mutation 1.** In the one-lot runner's delivery (`session-runner.ts` `nextDelivery`), skip the first pending item, so a turn reads only a later message. Running the one-lot generator and its regressions fails: 4 of 12, at "the turn reads the message", including the paused and the archived-and-paused interruptions. Under round 4's probe, a resent message with the same marker would have satisfied the check.
- **Mutation 2.** In `readGates`, report `inventory` where the gate is `identity`. Running the group regressions for the Capture edit and the archived queued group fails both, at the causes check ("waits for inventory, which nothing arranged closes"), which runs before their exact `waits_for: ['identity']` assertions.

### Pre-review impact check

- **Readers of changed code.**
  - `probe`: the one-lot `checkSingleCase` and the group `checkGroupCase`.
  - `send`: still the answer only, used by the one-lot running-turn test and the peer-turn test.
  - `sendItem`: `send` and `probe` only.
  - `assertAgrees`: both checks, which now pass `causes`.
  - `arrangeGroup`: it returns `causes`, which its other callers (the answer, peer-turn and details tests) ignore.

  Search: `grep -rn "await send(\|probe(" intake-server/tests/*/pg/agents/session-continuation*.ts intake-server/tests/support/continuation.ts`. It matches the four sites named above.
- **Siblings.** Every step that reads `sent` now uses `answer` (the last answer) or `assertTaken`. No check reads `after.sent` as if it were a new send.
- **What moved.** The probe's second sweep and claim now run with no send between the steps and the claim. The tracked item is the first, so a claim that delivered it in the first step would have ended the probe there.
- **Set and cleared.** Nothing is stored. `tracked` is set by the probe's own sends only.

### Adversarial pass

Within a probe, the calls are: send, sweep, claim, clear steps, an optional send, sweep, claim. Events that could land between them:

- a Resume or unarchive, which is the step itself;
- a Match settle, which only the Match clearing check makes;
- a peer's send, which the probes don't make on the same copy.

Each copy runs one probe. No new event class was found.

## 2026-12-10T20:05+11:00 — #550 post-merge review (at a563030c)

The post-merge review of [#550](https://github.com/MitchReyno/InvenTree-Importer/pull/550) found four things and no runtime defect in the merged code:

1. **Test weakness (Medium).** The seeded group check accepts any wait in the batch-wide `causes` list, so a viewing lot blocked by `identity` while Match holds its peers can read as waiting for `match`, and after Match clears the check accepts advice that drops the identity wait. Filed as [#551](https://github.com/MitchReyno/InvenTree-Importer/issues/551).
2. **Test weakness (Medium).** The queued-send probe checks only that the tracked item is taken and eventually delivered, so a paused session that a chat wrongly woke before Resume would still pass. Filed as [#552](https://github.com/MitchReyno/InvenTree-Importer/issues/552).
3. **Marker (Low).** The `TODO(#542)` markers named only the test exceptions. Fixed: a `TODO(#542)` now sits at `queuedGroup` in `intake-server/src/agents/session/continuation.ts`, where the viewing lot's delivery block is dropped, and the #542 open item above points there.
4. **Spec wording (Low).** The requirement "The server works out how each session continues" read as if every failure read renders `recovery` from the continuation. Fixed: failure reads keep their shape, render an `interrupted`-category failure's recovery from the continuation when it gives advice, and otherwise keep the stored recovery, as `recoveryFor` (`intake-server/src/agents/failure-model.ts`) does for `resources` and `provider_network`.

### Open items

- [#551](https://github.com/MitchReyno/InvenTree-Importer/issues/551) (Medium): the generated group cases accept a batch-wide gate instead of the probed lot's own wait. `TODO(#551)` marks `assertAgrees`' causes check in `tests/support/continuation.ts`; the issue also covers `tests/functional/pg/agents/session-continuation-groups.test.ts`. These are the helpers the #527 generator extension also touches.
- [#552](https://github.com/MitchReyno/InvenTree-Importer/issues/552) (Medium): the queued-send probe can pass when a paused session's message is delivered before Resume. `TODO(#552)` marks the queued case's send check in `assertAgrees` (`tests/support/continuation.ts`), in the same helpers.

## 2026-12-10T20:25+11:00 — #527: a crashing session stops waking ([#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527))

The design is in design.md, "A session whose turns keep crashing stops waking". This entry records the choice, the evidence and the impact check.

### Choice: derived from failure rows, and Start fresh continues it

- **Derived, not stored.** A session is crash-limited when each of its last three turns (`CRASHED_TURN_LIMIT`) has an `agent_session_failure` row; it stops waking when it is also `interrupted`, the only state the sweep wakes that follows a failed turn. The runner already writes one row per failed turn, keyed by attempt and turn, and a finished turn writes none, so the rows hold exactly "consecutive crashed turns with no successful turn". A stored counter would need set and clear rules on every settlement path (finished, crashed, worker interruption, startup-timeout requeue, Start fresh) and a state-table row of its own; the derived run needs neither, and a fresh attempt starts with no rows, so Start fresh clears it by construction.
- **Start fresh, not a message.** Letting a message continue a crash-limited session needs to know which items arrived after the crash. No stored fact says so: `created_at` is the append transaction's start, and an append and a settlement serialise on the job row in either order, so a message appended after the crash can carry an earlier time than the failure row and would never wake the session. A per-lineage watermark would be new stored state, one per lineage for a group. So the continuation is `fresh`, stopped `crashed`, and a further message is kept for the fresh session, which reads everything the crashed turns left unread.
- **One rule, one place.** `crashLimitSql` (`intake-server/src/agents/session/crash-limit.ts`) is the only definition. `resumeOwed` calls it (through `crashLimited`), which every wake goes through (`queueSessionResume`); the sweep's capped pending-inbox query filters on it; the capped pending-groups scan now counts a group only when `resumeOwed` would queue it; `readFacts` reads it for the continuation.
- **Contract.** `crashed` joins `SESSION_STOPPED_CAUSES`, with `CRASHED_TURN_LIMIT` in the contracts. Older tabs refuse unknown enum values, so `READ_LEVEL` moves to 2 and `forReadLevel` gives a level-1 request `failed` in its place.
- **No backoff.** With three turns at most, a delay only spreads them out.

### Departures from the brief

- The owed-modes candidate query has no cap, so it got no filter: `queueSessionResume` refuses what it finds. A filter there would be a guard no test could tell apart from its absence.
- Pending-groups scan (`pendingGroups`) now counts a group only when `resumeOwed` would queue it, so crash-limited groups take no place in its page of 20. Mutation M7 (back to `groupNeedsWake`) survives: no test has 21 groups, and a formed group costs about 10 s, so one would add about 4 minutes to a file of about 7. `queueSessionResume` still refuses such a group, so what M7 loses is only the page place.

### Limits, deferred

- A turn requeued after a startup timeout has no failure row, so it breaks the run: a session that alternates startup timeouts with crashes isn't bounded by this rule. Each startup-timeout run is bounded by `MAX_STARTUP_RETRIES`, and the alternation needs admission to time out on every other claim. Recorded in design.md's section; no follow-up owns it yet.
- Worker restarts during the same session's turns count as crashes, so three in a row stop it. Accepted: a worker killed by the turn's input is the same loop.

### Evidence

- RED on a563030c plus the new test file: "the sweep stops waking a session whose turns keep crashing on the same message" failed with rounds `['interrupted' ×5]` against the expected `['interrupted' ×3, 'not woken', 'not woken']`.
- GREEN with the fix: that test passes, with the crowding test and the seeded sequence test (seed 527, 8 sequences of 16 steps: `{"limited":9,"fresh":22,"landed":73,"refusedAtLimit":19}`). A larger search of 24 sequences passed with `{"limited":12,"fresh":69,"landed":174,"refusedAtLimit":23}`.
- The one-lot continuation generator (seed 490) draws the crash run (2, or the limit twice as often) for `interrupted` cases and reached `fresh+stopped:crashed`; the group file passed 17 of 17, including the group regression.
- The crowding test first failed on its own fixture: slot claims take first turns oldest first, so claiming in job-id order left one session `queued`. It now claims every first turn in creation order, then sends in job-id order.

### Mutations

Each on the worktree file, restored from a copy taken before it and checked with `cmp`; never `git checkout`. Every restore compared identical.

| ID | Mutation | Killed by |
| --- | --- | --- |
| M1 | `resumeOwed` skips `crashLimited` | the single-session regression; the group regression (run separately) |
| M2 | the sweep's pending-inbox query drops the `crashLimitSql` filter | the crowding test |
| M3 | `stateStep` never returns `crashed` | the single-session regression and the sequence test |
| M4 | `stateStep` drops the `interrupted` check | the unit test "a crash-limited interrupted session needs Start fresh, whatever its gates say" |
| M5 | `forReadLevel` drops the level-1 downgrade | the single-session regression's level-1 reads |
| M6 | the limit needs one more failure row | all three crash-wake tests |
| M7 | `pendingGroups` back to `groupNeedsWake` | survives; see Departures |

### Pre-review impact check

- **Readers of what changed.** `queueSessionResume` (`session-runner.ts`), the only production caller that queues, through `resumeOwed`; `pendingGroups` and the pending-inbox query in `wakePendingSessions`; `readGates`' `wakes` for one-lot and group sessions (`continuation.ts`, both through `resumeOwed`), so the read projection agrees with the sweep; `readFacts`, which feeds `decideContinuation` and `stateAction`, and through them the failure read's `recoveryFor`; `forReadLevel`, used by the processing read and the session history and failure routes; the frontend's continuation rendering, which shows `STOPPED_WORDS` and the Start fresh button for any `fresh` action without a refusal.
- **Siblings by search.** `git grep -nE "resumeOwed|queueSessionResume|groupNeedsWake|crashLimit"` under `intake-server/src`:
  - `continuation.ts:475` and `:520`, `resumeOwed` for one-lot and group `wakes`: applies through `resumeOwed`.
  - `lot-delivery.ts:63`, `groupNeedsWake`: now read only by `resumeOwed`; unchanged.
  - `lot-delivery.ts:90`, `resumeOwed`: the guard itself.
  - `session-execution.ts:177`, the sweep's `queueSessionResume`: applies.
  - `session-execution.ts:288`, `pendingGroups`: now `resumeOwed`.
  - `session-runner.ts:607`, `queueSessionResume`: applies through `resumeOwed`.
  - `crash-limit.ts`: the definition; the pending-inbox query and `readFacts` use `crashLimitSql`.
  - The owed-modes query in `wakePendingSessions` has no cap and doesn't filter; `queueSessionResume` refuses.
- **What moved.** `pendingGroups` decides with `resumeOwed`, so a group's page place follows the same rule as its wake. `crashLimitSql` dropped its `session_state` check: the sweep's candidates are idle states already, and of those only `interrupted` follows a failed turn; the continuation checks `interrupted` itself (M4).
- **Set and cleared.** The bound reads `turn_count` and failure rows, both written in the turn's settlement transaction, and `session_state`. A settlement commits them together, so the sweep can't see a crashed state without its failure row. Start fresh makes a new attempt, with no failure rows. A finished turn adds no row and raises `turn_count`, so it breaks the run in the same commit.

### Adversarial pass

The sweep reads its candidates, then queues each in its own transaction. Events that can land between them: a message (the session stays limited; `resumeOwed` refuses), Start fresh (the old attempt is retired; `queueSessionResume` finds the new lineage's state instead), a crashing or finishing turn (only a queued session can claim, so none can run between a limited session's read and its write). The sequence test injects message and Start fresh at that point; a turn can't land there for a session the sweep has not queued.

## 2026-12-10T22:03+11:00 — #527 review round 1 (at f586a15f)

The review found four blockers and two verification gaps; all six are fixed here. Its scope and bar were the brief's: no unbounded wake loop, and a blocking finding is one a real worker reaches in normal use.

### Findings and decisions

1. **High: admission timeouts broke the derived run.** A requeued admission timeout writes no failure row, so one timeout every two crashes kept the loop alive. A refused diagnostic insert, which `retainSessionFailure` survives by design, did the same (the review's out-of-scope note; the same rule covers it). Rule: only a clean settlement or a new attempt ends a run; the absence of a diagnostic is not evidence of recovery. No authoritative per-turn outcome existed to derive from: the failure rows have the gap above, and `agent_session_raw_output` is written after the settlement commits and may be dropped. So the run is stored: `agent_session.crash_streak` (migration `0069`), set only in the transaction that writes the state it follows. `crashStreakAfter` (`session/crash-limit.ts`) holds the rule; the settlement and `interruptSessionState` write it. design.md's #527 section has the state table. This departs from round 0's "derived, not stored" choice, above.
2. **Important: a stale sweep could queue a fourth turn during takeover.** `queueSessionResume` now takes settlement's locks in settlement's order (batch shared, the group's jobs, the attempt's job, the attempt, the session row) before it reads anything it decides on, then reads the lineage's latest session again, compares it with the plan (same attempt, still idle) and asks `resumeOwed`. A settlement that lands meanwhile waits for the wake's commit, or is wholly before the reads.
3. **Important: group Start fresh.** Read `session-replacement.ts` and `supersede.ts`: Start fresh on a `/7` group's lot restarts only that lot (`restartLot` queues it for the next group); the group keeps its other lots, and the last lot's Start fresh supersedes the group's attempt. Every peer still reads `fresh`, stopped `crashed`, and can be started fresh, so the operator can always finish the recovery: per lot, no group-wide replacement. The spec and the `crashed` sentence now say so ("A fresh session starts for this lot only, with its unread messages; any other lot in this session needs its own."). Messages sent from the lot are on its own lineage and go with it; items on the group's own lineage stay with the group.
4. **Important: spec read levels.** The requirement now states all three levels (none at 0 or unset, `failed` for `crashed` at 1, all at 2), and two scenarios separate a server older than continuations (no field) from a level-1 server (the level-1 vocabulary, a subset of level 2's).
5. **M7.** `pendingGroups` is exported with a page size (default `WAKE_PAGE`, 20), and a new regression passes 1: a crash-limited Research group with a pending message is older than the batch's healthy Images group, and only the healthy one takes the place.
6. **RED.** See "RED setup" below. The crash drivers now take the pending items, report their delivery and then crash; the regression asserts each crashed turn was offered the same item ID.

Also fixed: the trailing blank line at the end of this file, and `deliverInstructions`' `woken` count, which counted a crash-limited session as one the sweep wakes (found by the sibling search below).

### RED setup

RED for the regression ran on a563030c with the new `tests/functional/pg/agents/session-crash-wakes.test.ts` and this shim, nothing else:

- In the test file, `import { CRASHED_TURN_LIMIT, READ_LEVEL_HEADER } from '@invimport/contracts'` becomes `import { READ_LEVEL_HEADER } from '@invimport/contracts'` plus `const CRASHED_TURN_LIMIT = 3`, since a563030c exports no such constant.
- In `tests/support/continuation.ts`, `async function sendItem(` becomes `export async function sendItem(`.

Run alone with `--test-name-pattern='same message'`: the rounds were `['interrupted' ×5]` against `['interrupted' ×3, 'not woken' ×2]`. Round 0's RED ran before the contracts export existed, with the same local constant in the test.

### Mutations (round 1)

Each on the worktree file, restored from a copy taken before it and checked with `cmp`; every restore compared identical.

| ID | Mutation | Killed by |
| --- | --- | --- |
| R1 | An admission-timeout requeue clears the streak | the admission-timeout and refused-diagnostic regression; the sequence test |
| R2 | `crashLimitSql` back to round 0's failure-row count | the same regression |
| R3 | `interruptSessionState` doesn't add to the streak | the lost-worker regression |
| R4 | `queueSessionResume` takes none of settlement's locks | the forced-order takeover regression (a fourth turn ran) |
| R5 | `queueSessionResume` uses its unlocked read as the re-read | survives, as an equivalent mutant. With the locks held, `resumeOwed` reads afresh and `setSessionState` writes only from a resumable state and refuses a cancelled or replaced attempt, so every case the re-read catches is refused anyway. Kept as the explicit plan check the review asked for. |
| R6 | `deliverInstructions` counts a crash-limited session as woken | the single-session regression |
| R7 | A clean settlement to `queued` keeps the streak | survived the first batch; killed by the new regression "a clean turn that settles queued for a message sent during it ends the crash run" |
| M1–M3, M5, M6 | Round 0's, on the new predicate | each killed as before (M6 now raises the streak threshold) |
| M7 | `pendingGroups` back to `groupNeedsWake` | the group page regression |
| M1 (groups) | `resumeOwed` guard off | the group regression |

### Pre-review impact check

- **Readers of `crash_streak` (through `crashLimitSql`).** `resumeOwed`, and so `queueSessionResume`, `pendingGroups` and both `readGates` wakes projections; the sweep's pending-inbox page; `readFacts` for the continuation; `liveInstructions` in `instructions.ts`, whose `woken` count now leaves crash-limited sessions out (the instruction relay reads the same view and ignores the column).
- **Writers, by search.** `git grep -nE "startupTimeouts: 0|startupTimeouts \}|crashStreak"` in `session-runner.ts`, the sibling counter's writers:
  - `interruptSessionState`: a turn lost with its worker; adds one. Applies.
  - The claim's withdrawn-wake path (`resumeWithdrawn`): no turn ran; leaves the streak. Not a settlement.
  - The settlement's final update: `crashStreakAfter(settled, …)`. Applies.
  - `requeueStartupTimeout`: leaves the streak (R1). `requeueUnstartedTurn`: leaves it, and writes nothing to it.
  - A new attempt's row (`session-attempts.ts` inserts): the column default, 0.
- **Queue writers, by search.** `git grep -nE "setSessionState\([^)]*'queued'|sessionState: 'queued'"` under `intake-server/src`:
  - `queueSessionResume`: the fix applies.
  - `requeueUnstartedTurn`, `requeueStartupTimeout` and the settlement's `queued` for a pending message: all inside the settlement transaction, under its locks and supervisor fence. Not applicable.
  - `session-attempts.ts:292` and `:415`: a new attempt's first row. Not applicable.
  - The claim's `setSessionState(…, ['queued'])` calls move a session out of `queued`, never into it.
  - `wakePendingSessions`' workflow pass for queued sessions enqueues a workflow, not a state; a claim still needs `queued`, and only one claim can take it.
- **What moved.** `queueSessionResume` reads its plan, then locks, then reads again; `resumeOwed` now runs under the locks, so a wake holds the job and session rows for its duration. `pendingGroups` takes a page size. The `crashed` sentence is longer.
- **Set and cleared in another transaction?** The streak is written only with the state it follows, in the same transaction, and read under the session row's lock by the wake. The continuation reads it without that lock, as it reads the state; both come from one committed snapshot.

### Adversarial pass

A sweep pass reads its candidates (the pending-inbox page, the owed modes, the group page, each group checked in its own transaction), then for each one runs `queueSessionResume`: plan read, locks, re-read, `resumeOwed`, conditional write, wake record, commit. The worker then enqueues, and a claim runs the turn, whose settlement writes state and streak together.

- **Between the candidate read and the plan read.** A message adds work (harmless). Start fresh makes a new latest attempt: the re-read finds a different attempt and refuses. A settlement from another worker is in the streak the locked reads see. A cancellation leaves a state that isn't resumable.
- **Between the plan read and the locks.** The same events, all caught by the re-read under the locks. The forced-order regression lands a whole wake, claim and settlement just after the eligibility read (R4).
- **Under the locks.** Settlement, Start fresh and a cancellation wait on the job or session row. A message append doesn't change what the wake decides, beyond adding work.
- **After the commit, before the claim.** A second wake finds `queued` and refuses. Start fresh can replace the queued session; the claim then finds the attempt replaced. Only one claim moves `queued` to `running`.
- **Settlement.** An admission timeout requeues with the streak unchanged (R1); a refused diagnostic settles `interrupted` and counts (the regression; the generator's `unkept` turn); a clean turn that ends `queued` clears it (R7).
- **Takeover.** The old worker's wake serialises with the new worker's settlement on the same rows (R4); the old worker's own settlement is refused by its fence, as before.
- **Generator.** The sequence test draws crashes, refused-diagnostic crashes, admission timeouts (including a third in a row, which fails the session), finished turns, messages and Start fresh, with a message or Start fresh landing between the sweep's candidate read and its wake transaction. The forced-order regression covers a whole settlement inside the wake transaction.

### Open items

- Planned worker restarts count toward the limit. A draft known issue (Medium) went to the coordinator; nothing is filed from this change.

## 2026-12-10T22:50+11:00 — #527 review round 2 (at e6bc5b28)

Five findings, all fixed here; scope and bar as round 1. Round 3 is the last under the stopping rule.

### Findings and decisions

1. **High: the wake and the claim took the attempt and job locks in opposite orders.** The claim wrote its slot before it locked its job, and the slot's foreign key share-locks the attempt; a stale wake holding the job then waited for the attempt while the claim waited for the job. **Decision: the claim follows the wake's order**, not the other way round. The wake already takes settlement's order, which tool calls, answers and recoveries share; the claim's slot write comes after its gates, which a wake doesn't run, so matching the claim would mean a second order for everything else. One helper, `lockSessionAttempt` (`session-runner.ts`), now holds the order (a group's jobs by id, the attempt's own job, the attempt). `setSessionState`, the claim (before `claimSessionSlot`), the wake, settlement and the start sweep's `interruptLeftRunning` use it. The slot advisory lock (`agent-slots:<actor>`) is taken only by `claimSessionSlot`, now after the claim's own rows; while it is held the claim touches only free slot rows (`SKIP LOCKED`) and rows it already holds. design.md has the lock table. The sweep now runs each wake through `wakeLineage`: a wake that loses a deadlock or serialization conflict (`40P01`, `40001`) is logged (`session_wake_contended`) and the sweep goes on; any other error still ends the pass.
2. **High: the upgrade grant.** As `startup_timeouts` (`0049`) did: the deployment provisioner refreshes only `intake_api`, and the coordinator role is pre-provisioned, so the documented step is to refresh its grants the way they were provisioned. `tooling/deployment/README.md` now says so for `0069`, and design.md's rollout section, which still said "no database migration", names the migration and the step. Dev setup already reapplies `grantProcessing(…, 'runner')` on every run. The regression revokes `UPDATE(crash_streak)` from a fixture's runner role, the exact grants a role provisioned before `0069` holds, since `grantProcessing` added only that column, and checks that settlement is refused (`42501`, the session left `running`), then refreshes the grants and settles a turn. It can't migrate a role from before `0069` directly: today's `grantProcessing` names the new column, so it fails on that schema.
3. **Medium: R5 was not equivalent.** The reviewer's sequence is now a regression: a wake plans from `interrupted`; another worker wakes the session and its turn settles `finished`; an evidence item arrives, the old wake queues for it, and the item is withdrawn before the claim. The claim must put the session back to `finished`. With R5 it went back to `interrupted`. Round 1's note calling R5 equivalent was wrong; it covered refusals, not what the wake records.
4. **Medium: recovery counted a cancelled turn.** `recordCrashStreak` (`crash-limit.ts`) now reads the streak under the session row's lock and writes `crashStreakAfter` of the state committed; settlement and `interruptSessionState` both call it, so a recovery that commits `cancelled` leaves the streak. Regression: cancel, then lose the worker; the next supervisor's recovery leaves the session `cancelled` with the streak at two.
5. **Medium: the stopped advice named a lot for the batch's Examine lead.** The sentence now reads "A fresh session starts with its unread messages. If this session works on several lots, the fresh session is for the selected lot only, and each other lot needs its own.", true for a one-lot session, a lead and a group. Every place the copy appears was re-read: `STOPPED_WORDS` in `contracts/src/session-continuation.ts` (the only source; the frontend and failure reads render it through `continuationAdvice`), the `CRASHED_TURN_LIMIT` doc comment, the spec's Start fresh requirement (retitled, with a lead scenario), design.md's Start fresh paragraph and the agents architecture. A new regression crashes a batch lead to the limit, checks its advice and Start fresh, and that the fresh lead reads the unread message.

### Mutations (round 2)

Each on the worktree file, restored from a copy taken before it and checked with `cmp` (every one returned 0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| L1 | The claim locks its rows after its slot write, as before | "a wake planned before a claim waits for the claim's locks without a deadlock": the wake got `40P01`, the reviewer's deadlock |
| L2 | The sweep calls `queueSessionResume` without `wakeLineage` | "a wake that loses a deadlock leaves its session for the next sweep" |
| L3 | `wakeLineage` swallows every error | the same test's `XX000` case |
| R5 | The wake uses its plan as the re-read | "a wake planned from an earlier idle state keeps the state it found under the locks" (`interrupted` against `finished`) |
| S1 | `interruptSessionState` counts the turn whatever was committed | "a turn cancelled before its lost worker is recovered adds nothing to the crash run" (3 against 2) |
| G1 | `grantProcessing` leaves out `crash_streak` | "a coordinator role granted before the crash streak settles turns once its grants are refreshed" |
| A1 | The `crashed` sentence back to "for this lot only" | "a crash-limited batch Examine lead is advised to start a fresh session, with no lot named" |

L1 is also the RED for finding 1: on e6bc5b28's claim order the test reproduces the deadlock.

### Pre-review impact check

- **Callers of what changed order.** `lockSessionAttempt`: `setSessionState` (and so every claim exit, `interruptSessionState`, `settleCancelledIdleSessions`, the requeues and settlement's state write), the claim before `claimSessionSlot`, `queueSessionResume`, settlement and `interruptLeftRunning`. `claimSessionSlot`: only the claim (tests call it directly in bare transactions, unaffected). `interruptLeftRunning`: only `interruptRunningSessions`. `queueSessionResume`: only `wakeLineage`, only from the sweep. Search: `grep -rn "lockSessionAttempt\|setSessionState(\|claimSessionSlot\|interruptLeftRunning\|queueSessionResume" intake-server/src`.
- **Siblings of the rule, by search.** `grep -rn "lockGroupJobs(\|lockProcessingAttempt(" intake-server/src`:
  - `session-runner.ts`: now all through `lockSessionAttempt`. Applies.
  - `commands.ts` (cancel), `messages.ts` (runner envelopes), `answers.ts`, `session-answers.ts`, `continuations.ts`, `runner.ts` (`/1` lane), `tools/handlers.ts` (two): one job then its attempt. Cancel and envelopes take the batch exclusively first; the rest lock one lot's job, which is the same order. Not applicable.
- **Streak writers, by search.** `grep -rn "crashStreak\|crash_streak" intake-server/src`: the schema, the grant, `crashLimitSql`, and `recordCrashStreak`'s two callers. No other writer.
- **What moved.** The claim now holds its job and attempt while it waits for the slot advisory lock, and a claim that finds no free slot holds them until it rolls back; a settlement, wake or tool call for that session waits that long (one short transaction). A claim no longer waits on its attempt's key-share while holding the actor's slot lock. Settlement's streak write is a separate statement after its state write, in the same transaction.
- **Set and cleared in another transaction?** No change: the streak is still written only with the state it follows.

### Adversarial pass on locks

Every pair of writers that share a session's rows, with the order each takes (design.md's table):

- **Wake and claim:** same order now (batch shared; jobs; attempt; session; the claim's slot last). The forced-order regression (L1) covers the claim paused after its slot write.
- **Wake and settlement, wake and held-slot recovery, wake and start sweep:** same order. `interruptLeftRunning` took the anchor job before the group's jobs; for a group whose anchor isn't its lowest job id that inverted with a wake or settlement holding a lower job. Fixed in this round (same helper), found by this pass.
- **Wake, claim or settlement with Cancel or Start fresh:** those take the batch exclusively first, and every other writer takes the batch shared before any row, except held-slot recovery and the start sweep, which take no batch lock and so never wait for one.
- **Claim and claim:** the slot advisory lock comes after each claim's own rows; while holding it a claim waits for nothing another claim holds.
- **Claim and held-slot recovery:** recovery updates a held slot's row; the claim locks only free slot rows, with `SKIP LOCKED`.
- **Tool calls, answers and envelopes with a wake or settlement:** one lot's job then the attempt; a wake waiting on that job holds only lower jobs, which those writers don't take next.
- **Not changed, reported:** the claim's group gate (`claimGroupLots` → `leaveGroup`) can update a departing lot's job before `lockSessionAttempt`, when a lot was retired or its identity broke at the claim. With a wake or settlement holding a lower job of the same group, that can deadlock. It predates #527 (settlement had the same partner), so it is reported to the coordinator, not fixed here.
- **Generator.** The sequence test now also lands another worker's whole wake and turn between the sweep's candidate read and its first write (`otherWorkerTurn`), or after the sweep enqueued, when the sweep's own workflow then finds the session no longer queued. Seeds 527, 528 and 9001 passed.

### Open items

- Planned worker restarts count toward the limit (round 1's draft known issue, Medium; nothing filed).
- The claim's group-gate lock order above, reported for follow-up.

## 2026-12-11 — #527 review round 3 (at 61e61081)

Six findings, all fixed here. Locking has come up in every round, so this round writes the rule down once (design.md, "The lock rule") and tests it directly with a pairwise overlap test, instead of patching one more case. Mitch approved this pass and a round 4.

### Findings and decisions

1. **High: a claim blocked chat to another batch.** The claim held its job and attempt while it waited for the actor-wide slot advisory lock, so a message to its lot (whose append locks that job) waited behind another batch's claim. **Decision:** the claim only tries the slot lock (`pg_try_advisory_xact_lock`); when it is held, `claimSessionSlot` throws `SlotLockBusy`, the claim transaction rolls back, releasing its rows (and any group-gate writes, redone on the retry), and the claim loop tries again as for no free slot. The fairness count stays under the lock. Bound and backoff: one try every `SLOT_WAIT_MS` (500 ms) for up to `SLOT_WAIT_LIMIT_MS` (30 s), so at most about 60 short transactions per workflow, then the session stays `queued` and the sweep starts another workflow. The slot lock is held only for one claim transaction, so a retry is held off only while some claim commits. Regression: "a claim holding the slot lock doesn't hold up a message to another batch's session" (claim A paused after its slot write; B's message must be taken within 2 s). `startup-timeouts`'s slot-lock test now checks that a claim finding the lock held reads no capacity and rejects with `SlotLockBusy`, and reads the new capacity once it has it. `session-slots`'s concurrent-claims test accepts `busy` as the loser's outcome.
2. **High: one lock rule.** design.md now states the order once (fence; batch shared or exclusive, then lane for the exclusive writers; group jobs by id, the attempt's job; the attempt; the session row; and last, only in the claim, the slot advisory lock and a free slot row), says which locks are only tried (the slot advisory lock and the `SKIP LOCKED` slot row), and has every writer's steps in a table matching the code, including the claim's slot steps before its session-row update. The previous text put the session row before the slot; the table now says why the claim's order doesn't change the order between writers. `tests/integration/pg/agents/session-lock-pairs.test.ts` overlaps every ordered pair of the nine writers (settlement, claim, wake, Start fresh, Cancel, held-slot recovery, start sweep, delivery, inbox append) on two connections: the first pauses after its 1st, 2nd, 4th and 8th locking statement (`SESSION_LOCK_PAIRS_EXHAUSTIVE=1` tries all), the second runs until it finishes or waits for a lock, then both must finish within 15 s with no `40P01`/`40001`. Pairs that act in a common session state share one session; the rest (settlement, recovery or the start sweep with a wake or claim; wake with claim) meet on two sessions of one batch. One-lot sessions only: the #559 group-departure path is left out, as are lot-group pairs.
3. **Medium: R5's fixture.** The regression is now in `stage-briefs.test.ts` with the real `/7` flow: a group's instruction saved and delivered by `deliverInstructions`, and withdrawn by an ungroup through `editMedia` (`withdrawGroupInstructions`). It asserts no driver was invoked and the turn count didn't move. The fabricated-item test is gone. `landingAfterQuery` moved to `tests/support/landing.ts` for both files.
4. **Medium: rollout steps.** The README's migration rollout is now numbered steps; step 3 grants `UPDATE(crash_streak)` with a `psql` command and step 4 checks it as the coordinator's role (`has_column_privilege`). Both were run against a scratch database on the test server. The session worker also checks at start (`crashStreakWritable`) and refuses with `session_role_grants_stale`; the grant regression asserts the check before and after the refresh.
5. **Important: the delivery receipt.** `woken` now comes from a read after the appends, under the job locks they hold, so a turn that settled meanwhile is counted as it stands; the frontend no longer claims a wake ("Sent to N sessions."), since the wake is the sweep's and each session's continuation says whether it runs. The contract's doc says `woken` is no promise. Forced-order regression: the third crash lands between delivery's session read and its first write; the receipt is `{sessions: 1, woken: 0}`.
6. **Medium: advice and invariant.** The continuation carries `lot_group: true` with `crashed` only for a lot group's session; `continuationAdvice` adds "This session works on several lots: a fresh session is for this lot only, and each other lot needs its own." only then. A level-1 read drops it with `crashed`. The lead test asserts the plain sentence, the group test the group one, and a unit test the flag. The streak invariant is qualified: a live session at the limit is `interrupted`; a terminal one may keep its streak, which nothing reads. Regression: cancelling a crash-limited idle session leaves streak 3, reads `fresh`/`cancelled`, and Start fresh starts at 0.

### Mutations (round 3)

Each on the worktree file, restored from a copy taken before it and checked with `cmp` (every one returned 0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| T1 | The claim waits for the slot advisory lock | "a claim holding the slot lock doesn't hold up a message to another batch's session" (`timed out`) |
| R5b | The wake uses its plan as the re-read | the new `/7` R5 regression (`interrupted` against `finished`) |
| T5 | `woken` counted from delivery's first read | "a delivery that reads a session before its third crash settles counts no wake for it" (`woken: 1`) |
| P1 | The inbox append locks its job before the batch | the pairwise test: Start fresh paused at its 2nd locking statement, then the append, `deadlock detected` |
| P2 | The wake locks its rows before the batch | the pairwise test: Cancel paused at its 2nd locking statement, then the wake, `deadlock detected` |
| G2 | The start check always passes | the grant regression |
| A2 | `lot_group` set for every crash-limited session | the Examine lead advice test |
| A3 | `lot_group` never set | the group crash test |

### Pre-review impact check

- **Callers of the claim and slot code**, by `grep -rn "claimSessionSlot(\|releaseSessionSlot(\|SlotLockBusy\|agent-slots:\|runSessionTurn(" intake-server/src`: `claimSessionSlot` only in the claim (`session-runner.ts`), which catches `SlotLockBusy` in its `claim` wrapper; tests call it directly (`session-slots`, `lot-groups`, `startup-timeouts`), and only the concurrent-claims test can meet the busy lock. `releaseSessionSlot`: the claim's cancelled exit, settlement, the requeues and `releaseConfirmedSlot`; unchanged, none takes the advisory lock. `agent-slots:` appears only in `claimSessionSlot`. `runSessionTurn`: the command workflow (`session-execution.ts`) and the worker; its outcomes are unchanged, a busy lock reads as no slot.
- **What moved.** A claim no longer waits while holding its rows; a busy lock rolls back its group-gate writes and hints, which the retry redoes. Delivery's count moved after its appends. The crashed advice's lot sentence moved behind `lot_group`.
- **Readers of the changed state.** `woken`: the agents route, Operator Review's delivery (ignores it), the frontend message (no longer shows it). `lot_group`: `continuationAdvice`, read-level stripping, every read that carries a continuation.
- **Set and cleared in another transaction?** No stored state is added; `lot_group` is derived per read.

### Adversarial pass on the claim's retry

What can land between a failed try-lock (rolled back) and the retry 500 ms later, and what the retry does:

- **Cancel or Start fresh:** the retry finds the attempt cancelled or superseded and settles the session `cancelled`, as a claim always did.
- **Archive or pause:** the retry returns `archived`/`paused`, leaving it queued.
- **A duplicate workflow claims it:** the retry finds it no longer `queued` (`session_not_queued`), as before.
- **A message or delivery:** taken at once now, since the claim holds nothing; the turn reads it.
- **A wake:** refuses, the session is `queued`.
- **Another claim takes the last slot:** the retry finds no free slot, the fairness count under the lock keeps queue order.
- **A steady stream of claims:** each holds the lock for one transaction, so the retry succeeds once none is committing; at worst the 30-second bound returns the session to the sweep.

### Open items

- Planned worker restarts count toward the limit (Medium; reported, nothing filed).
- #559, the claim's group-gate lock order, rated High by the round-3 reviewer; outside the pairwise test.
- The pairwise test covers one-lot sessions; lot-group pairs are not overlapped.

## 2026-12-11 — #527 review round 4 (at 5c25a4e9)

Six findings. Classification: finding 1 is a defect already on main; findings 2–6 are this branch's and are fixed here. A confirming round runs on these fixes only.

### Findings and decisions

1. **High (reviewer), Medium (filed): the claim's cancel exit supersedes before it locks the job.** `claimGate` returning `cancel` calls `supersedeJobAttempts`, which writes the attempt before its job is locked, so a stale wake holding the job can deadlock with it. It predates this branch and is on main, so it is #567 (Medium), not fixed here; `TODO(#567)` marks the line in `session-runner.ts`, and design.md's lock rule names it with #559.
2. **High: a wake's lock wait could stop the coordinator.** A wake waiting past the 5 s statement timeout raised `57014`, which `wakeLineage` rethrew, ending the sweep and the worker. **Decision:** the wake sets `lock_timeout` to `WAKE_LOCK_TIMEOUT_MS` (1 s) before its first lock; `wakeLineage` treats `55P03` and `57014` as contended, with `40P01` and `40001`: the transaction rolled back, the lineage is logged (`session_wake_contended`) and left for the next sweep, and the pass goes on. Any other error still ends the pass, since it means the wake or the database is broken; design.md says which and why. Regression: a held job makes the first lineage's wake time out, the pass ends within the lock timeout plus 2 s, and the same pass queues the second lineage; the next sweep queues the first. The injected-code test also covers `55P03` and `57014`.
3. **Medium: the receipt counted wakes per row.** `woken` now counts each session given a new item in this delivery once (`wakesDue`), by the gate a wake asks (`resumeOwed`), for a session idle in a batch not paused, read under the appends' job locks. A replay that appends nothing counts 0. Regression in `session-continuation-groups`: a batch whose group sessions have several lots each gets `woken` ≤ `sessions`, at least 1, and a replay gets 0.
4. **Medium: the lock-pairs harness hid failures.** It now runs claims through its own runner, which keeps rejections, with a driver per attempt, and checks every outcome against the writer's explicit list (`allowed`); anything else, a deadlock, a timeout or any other error, fails the test, all collected and printed together. The wait for the first pause is bounded as well as completion. The lists, each from what the run produced and why: settlement `finished`/`cancelled`/`interrupted`/`queued` (a message arrived during the turn)/`running` (the start sweep took it after its setup freed the slot); claim `finished`/`cancelled`/`queued`; wake `queued`/`none`; Start fresh `ok`/`session_not_replaceable`/`stale_attempt`; Cancel `ok`/`stale_attempt`/`attempt_terminal`; recovery, start sweep, delivery and inbox append `ok` only. A second test injects a `40P01` into the claim's slot write and a `57014` into the inbox insert and asserts the harness records each as a failure.
5. **Medium: the stale-grant code was not logged.** `session_role_grants_stale` is in the worker's startup allowlist. A process test starts the real worker under a role without `UPDATE(crash_streak)` and asserts it exits 1 with `{event: session_agent_stopped, code: session_role_grants_stale}`.
6. **Medium: the lock rule still put the session row before the slot.** design.md now gives the shared order through the attempt, then branches: the claim tries the slot lock and a free slot row before its session update; settlement and held-slot recovery update the session row, then release their own slot row; every other writer updates the session row and takes no slot. Checked against `session-runner.ts` (claim, settlement), `held-capacity.ts` (`releaseConfirmedSlot`) and `slots.ts`.

Found while rerunning checks: round 3 added `lot_group` to the contract without regenerating `contracts/generated` (its drift check ran before that edit). Regenerated here; `generate.cjs --check` passes.

Also found while rerunning: round 3's change to `session-slots`'s concurrent-claims test assumed the first claim wins. Either can, and with the try-lock both can lose one try (one busy, the other behind an older queued session). The test now asserts at most one wins, retries a busy claim once as the claim loop does, and then exactly one holds the slot; it passed four runs in a row.

### Mutations (round 4)

Each restored from a copy taken before it and checked with `cmp` (all 0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| W1 | No `lock_timeout` on the wake | "a wake that can't get a held job's lock in time…" (the pass took past its bound) |
| D1 | `woken` counted per destination row | the group delivery regression (`woken` 4 against 3 sessions) |
| D2 | `woken` counted over every session, not those given an item | the same test's replay (`woken: 2`) |
| H1 | The harness runner turns a claim's rejection into a string, as `scriptedRunner` does | "the overlap check fails when the claim loses a deadlock or a writer hits a database timeout" |

### Pre-review impact check

- **Lock waits this branch added, and their failure scope** (search: `git diff origin/main...HEAD -- intake-server/src | grep -n "FOR UPDATE\|FOR SHARE\|lockSessionAttempt\|advisory"`):
  - the wake's batch, job, attempt and session locks: bounded by `lock_timeout` 1 s; a timeout defers one lineage (fixed here);
  - the claim's `lockSessionAttempt` before its slot (round 2): bounded by the 5 s statement timeout; a timeout fails that claim's workflow step, which the sweep starts again; it never reaches the sweep loop or the worker;
  - `interruptLeftRunning` through `lockSessionAttempt` (round 2): runs at worker start, where a timeout refuses that start, as it did before;
  - `recordCrashStreak`'s session row lock: taken in transactions that already hold the row; no new wait;
  - delivery's post-append reads and `wakesDue`: plain reads, no lock; the slot try-lock: never waits.
- **Readers of `woken`:** the agents route, Operator Review's delivery (ignores it), the frontend (no longer shows it).
- **`CONTENDED`'s callers:** only `wakeLineage`.
- **What moved:** the wake's lock timeout now applies to every statement after it in the wake's transaction (the session update and the resume record), all inside the 1 s per-lock bound.

### Open items

- Planned worker restarts count toward the limit (Medium); to be filed at merge.
- #559, the claim's group-gate lock order (Medium).
- #567, the claim's cancel exit supersedes before locking its job (Medium).

## 2026-12-11 — #527 review round 5 (at d4bc6495)

Three findings, all introduced by this branch and fixed here. The receipt has drawn a finding three rounds running, so this round closes the class: design.md now states one rule for the delivery receipt, "it reports only this request's own effects", and checks each field against it.

### Findings and decisions

1. **Important: a concurrent replay took credit for another request's wake.** The retry read no committed copy, another delivery then inserted the item and the session crashed below the limit, and the retry's append replayed that item but still counted the session. **Decision:** `appendSessionInboxItem` (`tools/inbox.ts`) returns, beside the unchanged wire receipt, whether this call inserted the item or replayed one, decided under the lineage's append lock; `appendSessionInbox` returns only the receipt, so its other callers are unchanged. Delivery counts `woken` only for sessions it inserted an item for that `resumeOwed` owes a turn, idle in a batch not paused, under the append locks. `sessions` is a state, not an effect (how many live sessions hold the current instructions after the request), so the rule doesn't apply to it; design.md says so. Regressions: a concurrent replay (the other delivery inserts and the turn crashes between the retry's copy check and its append) reports `woken: 0`; a sequential replay before the sweep reports `woken: 0`; the group regression now asserts the exact receipt (the batch's other sessions queued, so the group is the only one counted: `{sessions: 3, woken: 1}`, then `{sessions: 3, woken: 0}`).
2. **Medium: the injected-error cases didn't prove the next lineage is woken.** Each SQLSTATE case (`40P01`, `40001`, `55P03`, `57014`) now starts with two fresh idle sessions, asserts the second is `interrupted` before the pass and `queued` after it, then archives both batches so the next case starts clean. The `XX000` case asserts the second stays `interrupted`. The real held-lock regression is kept.
3. **Medium: design drift.** The bound now says an admission-timeout requeue leaves the streak and a committed interruption adds one whether or not its diagnostic was kept (`recordCrashStreak` follows the state `setSessionState` returned). The lock table splits held-slot recovery (session row, then its own slot) from idle cancellation (session row, no slot). The whole state table and lock table were re-read against the code: the streak's readers now name `crashLimited` in `resumeOwed` (delivery no longer reads `crashLimitSql` itself), and recovery reaches `lockSessionAttempt` through `interruptSessionState`.

### Mutations (round 5)

Each restored from a copy taken before it and checked with `cmp` (all 0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| M1 | A replayed item counts as inserted | "a delivery that replays another's item counts no wake, though the session crashed meanwhile" (`woken: 1`) |
| D1b | `woken` counted per destination row | the group regression's exact receipt (`woken: 3`) |
| M2 | The wake loop stops after a contended wake (`wakeLineage` returns `stop`, the loop breaks) | "a wake that loses a deadlock leaves its session for the next sweep" (`40P01: the next is woken`) |

### Pre-review impact check

- **Callers of the append**, by `grep -rn "appendSessionInbox(\|appendSessionInboxItem(" intake-server/src`: `examine-trigger.ts`, `currentness.ts`, `session-answers.ts` and `submitSessionInbox` use `appendSessionInbox`, whose return is unchanged; delivery's `appendInstructions` uses `appendSessionInboxItem`. `appendInstructions`'s other callers (`instructNewSession`, `deliverMissingInstructions`) ignore its new boolean.
- **Readers of `woken`:** the agents route, Operator Review's delivery (ignores it), the frontend (no longer shows it).
- **Other receipt fields against the rule:** `sessions` is a state, as above; the inbox receipt (`item_id`, `seq`) names the item whichever request inserted it, which is its documented replay meaning.
- **What moved:** nothing in the runner; the wake loop and the lock order are unchanged this round.

### Open items

- Fixes #578: an idle sequential replay claimed a wake (on main); the sequential replay test covers it.
- Planned worker restarts count toward the limit (Medium); to be filed at merge.
- #559, the claim's group-gate lock order (Medium).
- #567, the claim's cancel exit supersedes before locking its job (Medium).

## 2026-12-11 — #527 review round 6 (at 6dc98b2f)

Three Medium findings introduced by this branch, fixed here. Two more are on main and filed, out of scope: #585 and #586.

### Findings and decisions

1. **A one-lot session got the several-lots advice.** The claimer makes a group even for one lot, and `lot_group` was set for any group. It is now set only when another lot is still active and current in the session (`othersActive` in `continuation.ts`), and the sentence reads "This session also works on other lots: a fresh session is for this lot only, and each other lot needs its own Start fresh.", since the claimer may group lots restarted separately. Regressions: a one-lot group at the limit reads `fresh`/`crashed` with no `lot_group` and no other lot named; in the group crash test, once all but one lot are started fresh, the last reads the same with the plain advice. Unit cases cover released, cancelled and replaced (`current: false`) members.
2. **The exact receipt test fabricated a queued lead.** The batch's other idle sessions are now each given a real chat message and queued by the real wake sweep (asserted `queued` and enqueued), before the instruction is saved. The exact receipts stay (`{sessions: 3, woken: 1}`, then `{sessions: 3, woken: 0}`), and the test checks the instruction landed on every one of the group's lot inboxes.
3. **The receipt design promised a commit-time count.** design.md and the contract doc now describe `sessions` as the destinations delivery selected when it started, not re-read at commit; a session whose turn fails after the selection is still counted (#585). The frontend's "Sent to N sessions." promises only that the instruction was sent. `agents/ARCHITECTURE.md` now says continuations come with read level 1 or higher.

### Mutations (round 6)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| A4 | `lot_group` for any group again | "a one-lot group that reaches the crash limit names no other lot" and the group crash test's last-lot read |

### Pre-review impact check

- **Readers of `lot_group`:** `continuationAdvice`, the level-1 downgrade (unchanged), every read that carries a continuation. `othersActive` reads `facts.group`, which `readFacts` fills for group sessions only.
- **`GroupMember.current` and `membership`** are the same facts the continuation's gates already use (`memberWork`, `memberClaim`).
- **Copy:** `STOPPED_WORDS.crashed` is unchanged; only `GROUP_FRESH_WORDS` changed, and its two expectations (group test, unit test) were updated.

### Open items

- Fixes #578.
- #585: a receipt counts a session whose turn failed during delivery (Medium, on main); `TODO(#585)` in `instructions.ts`.
- #586: a wake selected just before Pause still queues (Medium, on main); `TODO(#586)` in `queueSessionResume`.
- Planned worker restarts count toward the limit (Medium); to be filed at merge.
- #559 and #567 (Medium).

## 2026-12-11 — #527 review round 7 (at 8dccaf91)

Two documentation findings introduced by this branch, fixed here; no runtime change.

### Findings and decisions

1. **Docs promised a message continues a crash-limited session.** The crash-limit requirement now says its continuation is `fresh`, stopped `crashed`, whatever it is sent (kept out of the continuation requirement, which strict validation holds to 500 characters), and the scenarios that promise `message` or a wake on a message (the failure read, "The continuation follows what happens next", pause and archive, a message no turn reads yet) are qualified as below the crash limit, the failure read also with no wake already owed. `agents/ARCHITECTURE.md` names the exception where it says a message continues the `RESUMABLE` states. design.md's "No claim needs the check" and the `crashLimitSql` comment now say a live session at the limit is `interrupted`, and one cancelled after it keeps a streak of three that nothing reads, as the state table records.
2. **The stale-wake scenario promised the wake waits for the claim.** It now says the wake finds the session running if the claim commits within its 1 s lock timeout, and otherwise rolls back with `55P03` and is deferred; either way it queues nothing. The settlement-while-deciding scenario adds the same third outcome, and "A claim holds the slot lock" now says the second claim rolls back and tries again rather than waiting.

Also found by `format:check`: round 3's copy change left `frontend/src/OperatorReview.test.tsx` unformatted; formatted here.

### Claims checked against the code

Searched the change's design, proposal and spec, `agents/ARCHITECTURE.md`, `intake-server/README.md` and `ARCHITECTURE.md`, `tooling/deployment/README.md`, the main `processing-agent-sessions` spec and the contract docs (`session-continuation.ts`, `agents.ts`, `client-agents.ts`) for "message continues / wakes / resumes", "continue it", "woken", "wakes it", "re-queues" and "wake waits / takes":

- design.md's continuation table (`interrupted` and crash-limited → `fresh` first, then the sweep-wake and message rows): matches `stateStep` and `decideContinuation`'s order. Unchanged.
- design.md's receipt rule (`woken`): matches `wakesDue`. Unchanged.
- spec: the failure read, "continuation follows what happens next", pause and archive, and "a message the inbox takes but no turn reads yet": qualified (finding 1). "A message after the limit" and the requirement's run rules: already right. The stale-wake, settle-while-deciding and slot-lock scenarios: fixed (finding 2). "A wake waits too long for a held job": right. The interrupted-session advice scenario (line 293) is conditioned on a `message` continuation: right.
- `agents/ARCHITECTURE.md`: the worker's sweep paragraph already excepts crash-limited sessions and describes the deferral; the continuation paragraph is fixed (finding 1).
- Contracts: `message`'s action doc, the `via` lot doc and the advice copy describe the action, not a state: right. `CRASHED_TURN_LIMIT`'s doc and the `woken` and `deliverInstructions` docs: right.
- `intake-server/ARCHITECTURE.md:154` ("woken by the notification") is about the media render worker; not this change. The READMEs make no such claim.

### Open items

Unchanged from round 6: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 8 (at d57b20a4)

Three Medium findings introduced by this branch, fixed here; no runtime change.

### Findings and decisions

1. **The stale-wake scenario promised a state the wake need not see.** It now says what `queueSessionResume` does: under the locks it works out the committed state and pending work again. If the claimed turn is still running it queues nothing; if that turn already settled below the limit with work pending, it queues the session again, which is right; if its 1 s lock timeout passes first, it rolls back with `55P03` and is deferred.
2. **The state table.** The `crash_streak` row now separates reading from deciding: `recordCrashStreak` reads the value to work out the next one; `crashLimitSql` is evaluated by `resumeOwed` (wake and delivery count), the sweep's page and `readFacts` for every continuation, but decides recovery only for `interrupted` (`stateStep`; the wake and sweep act only on idle sessions), so a cancelled, replaced or historical continuation evaluates it and ignores it. design.md's "No claim needs the check" paragraph and the `crashLimitSql` comment say the same. A new row records `agent_session_resume.from_state` (migration `0039`): written by `queueSessionResume` from the session re-read under settlement's locks, overwritten by a later wake; deleted by settlement of a turn that ran (a requeue before that point keeps it); read by the claim's withdrawn path (`resumeWithdrawn`, `stateBeforeWake`), which sets the session back to it. Every row was re-checked against `session-runner.ts` (wake insert, `stateBeforeWake`, the settlement delete after the startup-timeout requeue), `crash-limit.ts` and `continuation.ts` (`readFacts`, `stateStep`).
3. **The cross-batch regression could pass without the contention.** The one-second sleep is replaced by a bounded barrier: the runner's pool notes a transaction whose `pg_try_advisory_xact_lock` returned false and then rolled back, and the test waits up to 10 s for it while asserting A's claim is still paused, before and after chat is taken. The spec scenario now says B tries again after A commits and still needs a free slot; the test's limit leaves one.

### Mutations (round 8)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| T1b | The claim waits for the slot advisory lock | "a claim holding the slot lock doesn't hold up a message to another batch's session": the barrier timed out ("B's claim tried the held slot lock and rolled back") |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 9 (at 6d1d90b5)

Five Medium findings, all in docs and tests and introduced by this branch; no runtime change. Doc wording has drifted three rounds running and test barriers two, so this round also shrinks the surface: the spec now states only what an operator or caller can observe, and lock order and timing live only in design.md's lock rule and the tests.

### What was trimmed

- The requirement "A wake decides under the locks settlement takes" and its six scenarios (settle-while-deciding, stale wake and claim, the state a wake leaves, the slot lock, the wake lock timeout, a lost deadlock) are replaced by one requirement, "A wake queues only a session owed a turn", with four observable rules, each with one scenario: a wake queues only if the same latest attempt is still idle, below the limit and owed a turn when it commits (no fourth turn after a third crash lands mid-wake); a session whose pending items are withdrawn before its claim goes back to the idle state the wake found, with no turn; a wake another writer keeps out changes nothing and the sweep goes on; a message doesn't wait for another batch's claim. Lock order, try-locks, `55P03`, the 1 s timeout and retries are gone from the spec; design.md's lock rule and the tests keep them.
- Each remaining sentence of the requirement was checked against `queueSessionResume` (same latest attempt, `RESUMABLE`, `resumeOwed` with the crash limit), the claim's withdrawn path (`stateBeforeWake`), `wakeLineage`'s contended codes and the slot try-lock. Pause isn't part of "owed a turn", so the rule doesn't claim it (#586).

### Findings and decisions

1. **The stale-wake scenario promised a requeue a non-resumable settlement wouldn't get.** Collapsed into the requirement's first rule, which conditions queueing on the same latest attempt still idle, below the limit and owed a turn.
2. **The `from_state` row.** It now says what the row records (the idle state the session was in when a wake last queued it, read under its locks), that ordinary turn settlement deletes it, that a requeue before that point, a withdrawn claim and a worker-loss interruption leave it and the next wake overwrites it, and that its presence doesn't mean a wake is still queued.
3. **Start fresh's per-lot rule** is scoped to a lot group's session; a batch's Examine lead is replaced whole. The requirement's title says lot group.
4. **The withdrawal regression** now asserts the wake stored `from_state = 'finished'` before the ungroup.
5. **Lock barriers.** The stale-wake test now waits for its landing to finish, takes the PID of the connection waiting at the slot-write pause (an advisory wait on the pause key in this test's database), waits until a connection in this test's database is blocked by that PID (`pg_blocking_pids`), and checks the claim is still paused before releasing it. The cross-batch test finds A's paused claim the same way. Every other barrier in this PR's tests counted lock waiters cluster-wide (`pg_locks WHERE NOT granted`): `finishedOrBlocked` and `lockWaiters` in `session-crash-wakes` and `lockWaiters` in `session-lock-pairs` now count only this test's database (`pg_stat_activity` with `datname = current_database()` and `wait_event_type = 'Lock'`); each test owns its database.

### Mutations (round 9)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| R6 | The wake doesn't write `from_state` | "a wake planned from an earlier idle state restores the state it found once its group instruction is withdrawn" (`[]` against `[{from_state: 'finished'}]`) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 10 (at 761dfdb0)

Four Medium findings, introduced by this branch; no runtime change.

Before this round, `session-lock-pairs` ran on 761dfdb0 as asked: sampled, 268 overlaps, 2 passed; with `SESSION_LOCK_PAIRS_EXHAUSTIVE=1`, the matrix test reached the per-test timeout (600 s) inside `timeout 900` with no outcome reported unexpected, so the whole matrix doesn't fit one run. It now runs exhaustively one first writer at a time (below).

### Findings and decisions

1. **Withdrawal rule.** The spec now says the claim puts the session back idle, with no turn, only if the withdrawals leave it no turn owed; an owed turn (an acknowledged mode, or a first turn still owed its opening after a startup timeout) still runs, as `resumeWithdrawn` decides. The scenario says the ungroup leaves no other turn owed.
2. **Hanging tests.** `slotWritePause` returns its client even if the unlock fails, and releases it if taking the lock fails. The stale-wake test now releases the pause in `finally`, before the fixture is disposed. Every client or lock this branch's tests take was checked: the cross-batch test already released in `finally`; the wake-timeout test rolls back and releases in `finally`; `startup-timeouts`' slot-lock test released only on success and now rolls back and releases in `finally`; the lock-pairs harness releases the supervisor lock's client in `finally`; the landing and tracking pools only wrap the callers' own checkouts.
3. **Lock-pair barrier.** The harness notes each writer's backend PIDs (by its context) and any failed slot try-lock. After starting the second writer it waits up to 2 s for one of: the second finished, one of its own connections waits on a lock in this database, or it found the slot lock held. If none is seen, the case is reported as not observed and the test fails. A fault case runs a second writer delayed past the window ("late append") and asserts the harness reports it; mutation H2, crediting an unseen overlap, fails that case.
4. **Paths into `queued`.** design.md states the invariant directly: new and Start fresh attempts are inserted `queued` with a streak of 0; the wake can't queue an idle attempt at the limit (`resumeOwed` under its locks); a settlement that leaves a session `queued` clears the streak in the same transaction; and the requeues that aren't settlements (an admission timeout, an unstarted turn) start from a claimed running attempt, which was queued below the limit.

### Exhaustive matrix

Run one first writer at a time (`SESSION_LOCK_PAIRS_EXHAUSTIVE=1 SESSION_LOCK_PAIRS_FIRST=<writer>`), each alone under `timeout 900`: settlement 160 overlaps, claim 328, wake 128, Start fresh 72, Cancel 112, recovery 128, start sweep 152, delivery 56, inbox append 48 (1184 in all). No deadlock, timeout or unobserved overlap. The claim's first run found one outcome outside its list: paused at its 20th or 21st locking statement (inside the turn it started, past the claim's own transaction), held-slot recovery took the turn and the claim ended `interrupted`. That is recovery working as designed, so the claim's list now allows `interrupted`, with the reason; the claim's exhaustive run then passed (328).

### Mutations (round 10)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| H2 | The harness credits an overlap it never saw | "the overlap check fails when … the second writer arrives late" |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 11 (at b5d98a7d)

Four Medium findings introduced by this branch; no runtime change.

### Findings and decisions

1. **The stale-wake test could still leak its lock holder.** The pause is now taken in the test body, before the stale wake starts, so `finally` always finds it. `finally` releases it first, then drains the claim and the wake the test started (`Promise.allSettled`), then disposes the runner and fixture.
2. **The lock matrix could hang in setup.** Setting up a running session now races the driver's entry against the claim ending without a turn and a 15 s deadline; if the turn doesn't start, it lets the turn go, drains the claim (bounded) and fails the case with the claim's outcome. The other test-side waits on a promise only a driver resolves, searched with `git diff origin/main...HEAD -- intake-server/tests | grep -nE "^\+.*await (started|held\.started|entered|crashed|released|stopped|claimPaused|ready)\b"`: the concurrent-replay test's `await started` is now raced against the turn ending and a 30 s deadline the same way; the stale-wake test's `claimPaused` wait was already bounded (`within`, 30 s); `await stopped`, `await crashed` and `await released` are inside drivers, waiting for the test, which always resolves them.
3. **The level-1 regression didn't cover a multi-lot group.** The group crash test now reads every lot's history at read level 1 and asserts `{action: 'fresh', needs: [], stopped: 'failed'}` with no `lot_group`, and validates the whole response with `levelOneIssues` (`tests/support/read-level-one.ts`): today's schema without `crashed` and `lot_group`. A unit test checks that derivation equals the continuation schema `origin/main` shipped before level 2, saved as `tests/fixtures/level-1-session-continuation.schema.json`.
4. **The design's compatibility text.** A level-1 request now gets both changes stated (`crashed` becomes `failed`, and `lot_group` is dropped); a newer tab on a level-1 server gets that server's continuation, and only a server from before continuations sends none. The contract paragraph says the same.

### Mutations (round 11)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| L2 | A level-1 read keeps `lot_group` | the group crash test's level-1 read (`additionalProperty: 'lot_group'`) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 12 (at 30b0e74a)

Three findings introduced by this branch: one High (read level 2 clashed with main's), two Medium.

### Findings and decisions

1. **High: read level 2 meant different things here and on main.** Merged `origin/main` (whose level 2 reads Match work and parked jobs). `forReadLevel` now uses main's field table (`FIELD_LEVEL`), adds `lot_group: 3`, and gives any request below level 3 `failed` for a continuation stopped `crashed`; `READ_LEVEL` is 3. Main's level-2 behaviour is unchanged (its fields keep their levels and the same filter). Contracts regenerated. Both rollout directions are checked against the schemas main shipped: `tests/unit/local/api/read-level-schemas.test.ts` checks that today's three session reads without the crash vocabulary equal `origin/main`'s generated `AgentSessionList`, `ProcessingSnapshot` and `SessionHistory` (saved as `tests/fixtures/level-2-reads.schema.json`), so a level-2 tab takes this server's level-2 response and a tab from this build takes everything a level-2 server sends; and that the continuation equals the level-1 one shipped before (`level-1-session-continuation.schema.json`). The crash-wakes test reads all three reads at levels 1 and 2 and validates them (`beforeCrashIssues`); at level 2 the response is today's with `crashed` read as `failed`. The group crash test reads each lot at levels 1 and 2. design.md, the spec and `agents/ARCHITECTURE.md` describe level 3.
2. **Held drivers escaped cleanup.** A shared helper (`tests/support/latches.ts`) gives each test latches its drivers wait on, honouring the turn's abort signal, and tracks each claim as soon as it starts; `drain` releases every latch, then waits (bounded, 15 s) for the tracked work, in the same `finally` as the fixture's disposal and before it. Held drivers in this PR's tests, by `grep -n "await stopped\|await crashed\|await released\|heldTurn\|await held\b"`:
   - `session-crash-wakes`: "a turn the next supervisor recovers…" (`stopped`), "a turn cancelled before its lost worker…" (`stopped`), "a delivery that replays another's item…" (`crashed`): each now a latch with `wait(context.signal)`, its claim tracked, drained in `finally`. The cross-batch test now tracks both claims and releases the pause and drains them in its outer `finally`; the stale-wake test already took its pause before the wake and drains its claim and wake after releasing it.
   - `session-lock-pairs`: `heldTurn` uses the overlap's latches; `sessionIn` tracks each claim as it starts; the whole overlap, setup included, sits under one `finally` that releases the pause and every latch, drains, then archives the batch and frees its slots.
3. **Test-only page override.** `pendingGroups` is private again with its page fixed at `WAKE_PAGE`. The regression now runs the real sweep through a test-side pool that notes the lineage of every wake it starts (the latest-session read `queueSessionResume` makes first): the healthy group is woken and enqueued, and the stopped group never reaches a wake. Mutation M7b, the page counting groups `resumeOwed` refuses, fails it.

### Merge conflicts checked

Conflicts in `client-level.ts` and `read-level.ts`, resolved as above. Main's changes elsewhere in the runner, continuation, inbox and sweep, by `git diff --stat <merge>^1 <merge> -- intake-server/src`: none in `session-runner.ts`, `session-execution.ts`, `continuation.ts`, `lot-delivery.ts`, `inbox.ts` or `instructions.ts`. Main's `processing/read.ts`, `processing/steps.ts` and `header/processing.ts` now classify an `interrupted` job as waiting for the operator's message unless its session is `resume_unavailable`, in step counts and the header's `resume_unavailable` flag. A crash-limited `interrupted` session can't continue on a message either, so those counts and the header show it waiting rather than failed, though its continuation (and advice) says Start fresh. Not changed here; reported to the coordinator for a decision.

### Mutations (round 12)

Restored from a copy taken before it and checked with `cmp` (0), run alone under `timeout 900`.

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL3 | A level-2 request keeps `crashed` (`CRASHED_STOP = 2`) | "the sweep stops waking a session whose turns keep crashing on the same message" (its level-2 reads) |
| M7b | `pendingGroups` keeps groups `resumeOwed` refuses | "crash-limited groups take no place in the sweep's page of groups" (the stopped group reached a wake) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567. Main's step counts and header treating a crash-limited session as waiting: fixed in the follow-up below.

### Follow-up: crash-limited sessions in main's counts (coordinator's decision)

The crash limit is this branch's, so a crash-limited `interrupted` session counted as waiting for a message by main's step counts and header is introduced here; fixed rather than deferred.

- **One rule.** `interruptedCannotResume(sessionState, continuation)` in `contracts/src/session-continuation.ts`: an interrupted session can't continue on a message when its session is `resume_unavailable`, or its continuation is `fresh`, stopped `crashed`. Both sides call it, so the counts follow the continuation the advice renders. Where a read has the continuation (the Processing read's jobs, the history's attempts, group lots), it passes it. The two server reads that count without working out whole continuations (`processingSummary` for the header's current jobs, and the header's other interrupted jobs) take `crashedStop(state, crashLimited)` from `agents/session/continuation.ts`, the same function `stateStep` uses to decide a continuation, with `crashLimitSql`; so there is no second copy of the crash-limit rule.
- **Readers of main's interrupted-waiting rule**, by `grep -rn "resume_unavailable" intake-server/src frontend/src` and `grep -rn "sessionAwareState\|stageJobState\|countStageWork\|unresumable\|ENDED_SESSIONS"`:
  - `processing/steps.ts` `stageJobState`: now asks the rule with the job's continuation. Its callers: the header's `countStageWork` (summary jobs, now carrying the crash stop), attention's `stepWork` and Review records' `stageWork` (the Processing read's jobs, with their continuations).
  - `processing/read.ts` `processingSummary`: its interrupted jobs now carry the crash stop beside their session state.
  - `header/processing.ts`: the current batch's `resume_unavailable` flag asks the rule; the other batches' flag (`unresumable`) now reads each interrupted session's state and crash limit and asks the rule.
  - Frontend `header/workSegments.ts` `sessionAwareState` and `workPill` take the continuation; their callers pass it: `processing/source.ts` step counts, `processing/lot-steps.ts` (two), `ProcessingJobCard`, `LotStatusPill` (via `SessionLotStatus.continuation`, set from the Processing read's member or the group lot's continuation), and the history attempt pill. `jobState` and the stage steps read the header's `resume_unavailable` flag, which the server now sets.
  - `ENDED_SESSIONS` (sessions that won't read another message): a new `sessionEnded` adds a crash-limited interrupted session; status lines (`subjectStatuses`) and Review › Records' chat target use it.
  - Not readers of this rule: the recovery sets (`RECOVERABLE`, `NEEDS_RECOVERY`, `FAILED_SESSION_STATES`) already include `interrupted`; the raw output and failure-text lists name the state.
- **Regressions.** PG: "a crash-limited interrupted session counts as failed, not waiting, in the header and the step counts" (below the limit: the header flag false and the research step waiting 1, inside the batch and from outside it, and the Processing read's step count; at the limit: flag true, failed 1, waiting 0 in all three). Frontend: `workPill`/`sessionAwareState` with a crashed continuation, the step counts in `retainedJobsSource`, and `subjectStatuses` treating a crash-limited session as ended.

| ID | Mutation | Killed by |
| --- | --- | --- |
| C1 | The rule ignores the continuation | the PG count test (every read waiting 1) |
| C2 | The summary drops the crash stop | the PG count test (inside the batch) |
| C3 | The header's other-batch flag drops the crash stop | the PG count test (from outside the batch) |
| F1 | `sessionAwareState` ignores the continuation | the frontend pill and step-count tests |

## 2026-12-11 — #527 review round 13 (at f514d575)

Three blockers and two Medium test races, all introduced by this branch.

### Findings and decisions

1. **High: pills that disagreed.** `SourceSession` now carries the continuation from both projections (the Processing read's jobs and the session list's rows). The Examine lead summary (`stepSummary`), Processing's session rows (`SessionRowItem`) and the Agents table (`rowState`, both its ended-attempt branch and its session branch) now classify through `sessionAwareState`, and so `interruptedCannotResume`. Every frontend place that renders a session's state word or pill, by `grep -rn "workState(\|<StatePill\|workPill(\|'Interrupted'\|Waiting for you" frontend/src`:
   - Through the shared rule: `lot-steps.ts` (the lot pill word, the lot state, the lead summary, the older Examine jobs), `ProcessingJobCard`, `LotStatusPill` and `LotTable` (from lot steps), `SessionRowItem`, `AgentSessionTable`, the history attempt pill (`attemptPill`, used by `SessionDrawerHeader` and `SessionPageHeader`), `StepPage` (its summary and focus come from `stepSummary` and lot steps), the masthead's job pills (`jobState`, from the server's `resume_unavailable` flag, which the server now sets for crash-limited sessions too).
   - Justified, left as they are: `AttemptDivider` and `EarlierAttempts` name how a past attempt ended (`interrupted` is what happened to it, not whether it waits); `AgentLine` shows a status line's pill, and `subjectStatuses` no longer offers a crash-limited session's line (`sessionEnded`); `ActivityPopover`'s `stateWord` is the raw state under Details, for diagnostics; `workSummary.ts`'s session count and `workSegments.ts`' cause status line choose by attempt state the same way for `resume_unavailable` on main, and a crash-limited session's job is a header work item with the server's flag; `session-list.ts`' `FILTER_LABELS` and `StatePill`'s own words are labels, not classifications.
   - Tests: `InterruptedSessionSurfaces.test.tsx` gains a crash-limited case (session `interrupted`, continuation `fresh`, stopped `crashed`) beside the ordinary interruption and `resume_unavailable`, on every surface it already covered, and a new check of the session row (from the snapshot and the list), the Agents table and the Examine lead summary. Mutations P1 (the row ignores the continuation), P2 (the table's ended branch ignores it) and P3 (the lead summary ignores it) each fail it.
2. **Examine fixture.** The Examine lead regression now starts the lead as Processing does (a settled photo, then `triggerExamine`) rather than editing a Research input, and asserts the replacement is given the exact unread chat item, by its ID.
3. **Docs.** `frontend/ARCHITECTURE.md` and `tasks.md` say current browsers send level 3 and levels 1 and 2 both read `crashed` as `failed` without `lot_group`; design.md's `crash_streak` row names `processingSummary` and the header's other-batch read as readers, through `crashedStop`.
4. **Cancelled-worker race.** The simulated lost worker's driver now waits on a latch that ignores the turn's abort, released only after recovery or at teardown, so a live watcher's cancel can't settle it first.
5. **Shared driver.** `scriptedRunner` keeps each claim's driver by the attempt it claims, and a claim clears only its own, so concurrent claims (the cross-batch test's A and B) never reset each other's.

### Mutations (round 13)

Frontend mutations restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| P1 | `SessionRowItem` ignores the continuation | the surfaces test's row check |
| P2 | The Agents table's ended branch reads the attempt state alone | the surfaces test's table check (both can't-resume cases) |
| P3 | The lead summary ignores the continuation | the surfaces test's lead check |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 14 (at e4eb2dc1)

Two findings introduced by this branch, and `origin/main` merged.

### Merge check

Merged `origin/main` (the stock-details change, migrations `0070` and `0071`, and new contracts). No conflicts. Main had already added a migration numbered `0069` (`0069_designated_inventree.sql`, from the round-12 merge), so this branch's `0069_crash_streak.sql` is renamed `0072_crash_streak.sql`, after main's last, with every reference (README rollout, design.md, tasks.md, `agents/ARCHITECTURE.md`, the schema comment, two test comments). The repository's `tests/policy/local/operations/migration-names.test.ts` refuses two migrations sharing a number, so the duplicate would have failed the fast suite (it ran before the round-12 merge brought main's `0069`, and wasn't rerun after it); it passes with `0072`. `0072` also keeps the applied order the same as the name order. Contracts regenerated after the merge; `generate.cjs --check` passes; both typechecks pass.

### Findings and decisions

1. **High: a held lot's pill differed by view.** For a crash-limited group, the continuation of a lot Match holds now also carries `lot: {standing: 'held', via: null}` beside `fresh`, stopped `crashed` (and its refusal, `match_waiting`), so the Processing read has the hold the session list and history carry as `held`. The advice is unchanged (`continuationAdvice` doesn't read `lot` for `fresh`); the contract doc says so. On the frontend one function, `groupLotStatus` (`processing/source.ts`), holds the precedence (left, then held, then the job through the session's state and continuation), and the three projections (`snapshotLotStatus` for the Processing read, `lotStatus` for the list and the history) only supply its facts. PG regression: "a Match-held lot of a crash-limited group reads Waiting on Match from every view" reads the held lot's continuation from the history, the Processing read and the list, and the list's and history's `held`; mutation H3 (the crashed continuation drops the hold) fails it. Frontend: the surfaces test reads the same held, crash-limited lot from the snapshot, the list and the history; mutation P4 (the snapshot ignores the hold) fails it.
2. **Surface test gaps.** The group lot pill check now also renders the list path's lots (`listedSessions` with real group lots); mutation P5 (the list's lots drop their continuation) fails it. The Examine lead fixture now has its own batch-level continuation and no `lot_group`, as the server gives a lead.

### Mutations (round 14)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| H3 | The crashed continuation drops a held lot's standing | the PG held-lot regression |
| P4 | The Processing projection ignores the hold | the frontend held-lot test and the group pill test |
| P5 | The list's lots drop their continuation | the frontend group pill test (list path) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 15 (at f155167a)

Three Medium findings introduced by this branch; fixed here.

Before this round, the fast suite ran on f155167a as asked (`pnpm test` under `timeout 1500`): its frontend part failed 4 tests in `HeaderStatus.test.tsx` (5 s timeouts, "Workflow activity" not found), which stopped the run before its other parts; a separate frontend run failed 3 others (`App.media`, `ProcessingSessionRows`, `BatchReload`). None of those files is one this branch touches. Rerun together, `HeaderStatus`, `ProcessingSessionRows` and `BatchReload` passed and `App.media` failed again; `App.media` then passed alone. The intake part (`test:intake`) passed 1372, 0 failed, and the backend part (`test:backend`) 1955 passed, 1 skipped.

### Findings and decisions

1. **Level-1 and level-2 tabs read a crash-limited session as interrupted.** The shipped classifier (`origin/main`'s `workSegments.ts`: `sessionAwareState`, `workPill`, `workState`) counts an interrupted session as failed only when its `session_state` is `resume_unavailable`, and every other surface there reads through it or through the header's `resume_unavailable` flag, which this server already sets. `forReadLevel` now sends, below level 3, `resume_unavailable` as the `session_state` of any object whose continuation is stopped `crashed` and whose state is `interrupted` (Processing jobs, the session list's rows, the history's attempts); the retained state is unchanged. The test copies main's classifier functions verbatim into `tests/fixtures/main-level-2-classifier.ts` and runs them on every object with a state and session state in the level-1 and level-2 reads of a crash-limited session: each says failed. Mutation RL4, without the projection, fails it. design.md, the spec scenario and `agents/ARCHITECTURE.md` say so.
2. **Held-lot fixture.** The Agents row is now keyed to the group's unheld lot (its job, subject and attempt, as the server picks it), with that lot's continuation; the held continuation is only on the held member; the list is validated as a whole list. The history goes through `groupLots` from a validated `SessionHistory`. Both lots' pills are asserted by lot ID in all three views. Mutation P6 (the history adapter drops the hold) fails it.
3. **Instruction wake promise.** `agents/ARCHITECTURE.md` says the sweep wakes an idle session for an instruction only when `resumeOwed` lets it (not paused, archived or crash-limited), and a crash-limited session keeps the instruction unread for the fresh session Start fresh begins. A further grep of the change's docs, the architecture files, the READMEs, the main specs and the contract docs for "resumes it / wakes it / is woken / message continues" found two more: design.md's remap note now says a message continues an interrupted session below the crash limit, and the delivery client's doc says the sweep wakes the idle sessions it may. The main spec's instruction scenario names a finished session, which no limit stops.

### Mutations (round 15)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL4 | No `session_state` projection below level 3 | "the sweep stops waking a session whose turns keep crashing on the same message" (main's classifier says waiting) |
| P6 | `groupLots` drops the hold | the frontend held-lot test (history) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 16 (at 1852c82d)

Three findings introduced by this branch (one High); fixed here.

### Findings and decisions

1. **High: an old Agents tab still badged a crash-limited session Waiting for you.** Main's Agents table reads an ended attempt by the attempt's own `state` and ignores `session_state`. Below level 3, `forReadLevel` now also sends `failed` for the `state` of an object whose continuation is stopped `crashed` and whose state is `interrupted` (the Agents row's attempt, the Processing job, the history attempt, a group lot's job), beside `resume_unavailable` for its `session_state`; retained state is unchanged. The fixture `tests/fixtures/main-level-2-classifier.ts` now copies main's shipped selectors verbatim: `workSegments.ts`' classifier; the Agents table's `rowState` with `ENDED`; `session-list.ts`' `needsRecovery`; the Examine lead summary; Processing's session row pill; and the sets that decide the session page's failed header, Processing's ended sessions and the card's Start fresh (`FAILED_SESSION_STATES`, `ENDED_SESSIONS`, `RECOVERABLE`). The PG test runs every one of them on every object with a state and session state in the level-1 and level-2 reads; all say failed. Mutation RL5 (no `state` projection) fails it at the Agents row.
   Main's other readers, by grepping its frontend for `workPill(`, `workState(`, `sessionAwareState(`, `needsRecovery(`, `NEEDS_RECOVERY`, `FAILED_SESSION_STATES`, `RECOVERABLE`, `ENDED.has` and `ENDED_SESSIONS`: `AgentSessionCell` (`needsRecovery`, covered), `SessionRowItem` (`NEEDS_RECOVERY` on the session state, covered by `needsRecovery`'s set), `AttemptDivider`, `SessionPageHeader` and `SessionPanel` (`FAILED_SESSION_STATES`, covered), `ProcessingWorkspace` (`RECOVERABLE`, covered), `RecordsStage` and `subjectStatuses` (`ENDED_SESSIONS`, covered), `lot-steps.ts` and `source.ts` counts (`sessionAwareState`/`workPill`, covered), `ProcessingJobCard` and `LotStatusPill` (`workPill`, covered). The header's work items and steps read the server's `resume_unavailable` flag, which this server already sets; `ActivityPopover`'s `stateWord` is the raw diagnostic word; `workSummary.ts` counts header sessions not among the work items, and a crash-limited session's job is a work item with that flag; `EarlierAttempts` reads past attempts, which the crash limit doesn't change; `AgentLine` shows only status lines `subjectStatuses` keeps, and it drops a `resume_unavailable` session.
2. **The held-lot fixture's Agents row was impossible.** The PG held-lot test now asserts the server's row: keyed to an unheld lot, whose continuation (`fresh`, stopped `crashed`, `lot_group`) has no refusal, with `start_fresh: {allowed: true}`; only the held lot's continuation carries `match_waiting` and its standing. The frontend fixture now matches it. Every row fixture in this PR's frontend tests was checked for `start_fresh` against its continuation: the surfaces test's other rows are interrupted sessions with no refusal, so they now say `allowed: true` too (the helper's default, `session_not_replaceable`, is a running or queued session's).
3. **The instruction docs named the wrong gate.** `agents/ARCHITECTURE.md` now names both gates: the sweep selects only sessions in batches that aren't paused or archived (`wakePendingSessions`), and each wake asks `resumeOwed`, which refuses a crash-limited session and one owed no turn.

### Mutations (round 16)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL5 | No `state` projection below level 3 | "the sweep stops waking a session whose turns keep crashing on the same message" (main's Agents row says waiting) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 17 (at 7b9c58f9)

Three findings introduced by this branch (one High); fixed here.

### Findings and decisions

1. **High: a level-1 masthead read a crash-limited work item as waiting.** A header work item has no continuation, and below level 2 the `resume_unavailable` flag is stripped, so the level-1 build reads the item by its own `interrupted` state. The header now marks a crash-limited item as it builds it, from the same `crashedStop` it already computes (a symbol property, `CRASH_LIMITED`, that no response serializes), and the header route answers through `forHeaderReadLevel`, which for a build below level 2 sends that item's `interrupted` state and its steps' as `failed`, then applies `forReadLevel`. Retained state is unchanged. The fixture `tests/fixtures/main-level-1-header.ts` copies the level-1 build's header selectors (`b1e350ea`: `jobState`, and the step states `segmentSteps` and `retainedState` read); `main-level-2-classifier.ts` gains level 2's `jobState` and its stage steps' flag rule. The PG count test projects the header read inside the batch and from outside it at levels 0 to 3 and runs the matching build's selectors: each says failed, and the read itself keeps `interrupted`. Mutations RL6 (no header projection) and RL7 (the other-batch items left unmarked) fail it.
   Every endpoint the downgrade touches (`forReadLevel` and `forHeaderReadLevel` callers): the Processing read, the Agents list and a history (crash vocabulary and the state rewrites; legacy selectors tested in "the sweep stops waking a session whose turns keep crashing on the same message", at levels 0, 1 and 2); the header read (the item rewrite above; tested at levels 0 to 3); the attention read and `/processing-activity` (main's Match fields only: neither carries a continuation, so no crash projection applies; attention's step counts are the server's own, and no browser code reads `/processing-activity`'s job states).
2. **The held lot's history said Start fresh was allowed.** The frontend fixture now passes `start_fresh: {allowed: false, reason: 'match_waiting'}` for the held lot's history, and the PG held-lot test asserts the same on the server's history response.
3. **The level-0 scenario.** The spec scenario for a build that declares no read level now says the read leaves continuations out and sends a crash-limited interrupted session as `failed` with session state `resume_unavailable`. The crash-wakes test pins it: each of the three reads without the header carries no continuation, and every object with a state and session state reads `failed` and `resume_unavailable`.

### Mutations (round 17)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL6 | `forHeaderReadLevel` projects nothing | "a crash-limited interrupted session counts as failed, not waiting, in the header and the step counts" (level 0, inside the batch) |
| RL7 | The header leaves other batches' crash-limited items unmarked | the same test (level 0, outside the batch) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 18 (at e3c0b79a)

Two Medium findings, both in tests and introduced by this branch; no runtime change.

### Findings and decisions

1. **The masthead regression bypassed `/header-work`.** The PG count test now serves the real route (`registerHeader` on a dev server, its work function the real `headerWork`) and makes `/header-work` requests with and without `batch_id` at levels 0 to 3 (level 0 without the header). On each serialized response it runs the matching build's header selectors (level 1's from `b1e350ea` below level 2, level 2's otherwise): each says failed, and the item's state is `failed` below level 2 and `interrupted`, with its flag, from level 2. The route unit test (`tests/functional/local/header/header-routes.test.ts`) gains a marked crash-limited item: `failed` with failed steps and no flag at level 1 and without a level, `interrupted` with its flag at levels 2 and 3. Mutation RL8 reverts only the route's call to `forReadLevel` (and its import): it fails both tests.
2. **The Agents-row fixtures.** Both list checks in the surfaces test now use one `groupRow`, built as the server builds the row (`sessions.ts`): keyed to the group's first lot's job (`H.job`, subject `H.lot`), with the group's attempt (`H.attempt`) and batch (`H.batch`), that job's continuation, `start_fresh` allowed (an interrupted session's continuation has no refusal) and the group's lots, validated as a whole `AgentSessionList`. The row's State cell is asserted directly, since the row now also shows its lots' pills. Agents-row fixtures in this PR's frontend tests, by `grep -c "sessionRow("` over the test files the branch changes: only `InterruptedSessionSurfaces.test.tsx` builds rows, in `groupRow` (both list checks) and the held-lot test's row (keyed to the unheld peer, round 16); `source.test.ts` has two rows (`listedSessions` cases) that are main's own and unchanged by this branch, with no continuation or group lots; `OperatorReview.test.tsx`, `ProcessingOverview.test.tsx` and `workSegments.test.ts` build none.

### Mutations (round 18)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL8 | `/header-work` answers through `forReadLevel` again | the PG count test (through the route) and `header-routes.test.ts` |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 19 (at caeb122c)

Four Medium findings, in tests and the spec, introduced by this branch; no runtime change. Hand-built fixtures had recurred across rounds, so the class is closed: this branch's interrupted-session fixtures are now captured from the server.

### Findings and decisions

1. **The route test could miss the open batch.** The PG count test's route now records the batch each request asks for and asserts it is the one given, and a finished job that only the open batch's read lists (a second lot session that finished) appears over HTTP with `batch_id` and not without it. Mutation RL9 (the route always asks for no batch) fails it.
2. **Server-produced fixtures.** The frontend's interrupted-session fixtures are captured from real reads:
   - `session-continuation-groups.test.ts` builds four group states through the runner and the real routes (an ordinary interruption, `resume_unavailable`, crash-limited, and crash-limited with a lot Match holds) and captures for each the batch's lots, the Processing read, the Agents list (with its counts and batch summary), the viewed lot's history and the header read (with its batch steps). `session-crash-wakes.test.ts` captures an Examine lead after one crash and at the limit (Processing read and Agents list).
   - The captures are written to `frontend/src/test/fixtures/sessions/*.json` with their IDs, digests and times made stable (`tests/support/session-fixtures.ts`). Each capture test also checks the stored file against what the server produces now: it compares both with every ID, digest and time replaced and every array sorted (a run's IDs and their order aren't stable), and fails naming the file. Regenerate with `UPDATE_SESSION_FIXTURES=1` on those two PG files, each alone (for example `UPDATE_SESSION_FIXTURES=1 pnpm --filter @invimport/intake-server exec tsx --test --test-global-setup=tests/support/global-setup.ts --test-name-pattern="fixture" tests/functional/pg/agents/session-continuation-groups.test.ts` with the PG test environment), then review the diff. A fixture edited by hand fails the check (a `crashed` changed to `failed` did).
   - `CapturedSessionSurfaces.test.tsx` reads those files, validates each read against the contracts, and checks every surface the hand-built tests did: the card, session page and drawer; the lot table, step summary and step counts; each group lot's pill from the Processing read, the list and the history (`groupLots`); the session row from the Processing read and the list; the Agents table's State cell; the held lot (Waiting on Match, its peers Failed, its history refusing Start fresh); and the Examine lead's summary and Agents row, interrupted and crash-limited. The hand-built rows and cases this branch had added to `InterruptedSessionSurfaces.test.tsx` are removed; that file is back to main's. Mutations F2 to F7 (the row, the table, the Processing read's hold, the history's hold, the lead summary, and the list's lot continuation each ignoring the crash limit) each fail the new test.
3. **The header unit stub.** `header-routes.test.ts` is back to main's for its existing tests; a new test serves the captured crash-limited header read (its items, counts and batch steps from one state), marks its crash-limited items as the header does, and checks levels 1 and none read them `failed` with `failed` steps and no flag, with the research step's failed count equal to those items, and levels 2 and 3 read `interrupted` with the flag; it also checks the route passes the batch on. Mutation RL8 (the route answers through `forReadLevel`) fails it.
4. **The Start fresh scenario** now says the unread messages are kept and given to the fresh session to read, not that its first turn reads them all.

### Mutations (round 19)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| RL9 | The route always calls `work(undefined)` | the PG count test ("the route asks for the batch it was given") |
| RL8 | The route answers through `forReadLevel` | the new `header-routes` test |
| D3 | `group-crash-limited.json` edited by hand (`crashed` to `failed`) | its capture test (drift) |
| F2 | `SessionRowItem` ignores the continuation | `CapturedSessionSurfaces` (row) |
| F3 | The Agents table's ended branch reads the attempt state alone | `CapturedSessionSurfaces` (table, three cases) |
| F4 | The Processing read ignores the hold | `CapturedSessionSurfaces` (held lot) |
| F5 | `groupLots` drops the hold | `CapturedSessionSurfaces` (held lot) |
| F6 | The lead summary ignores the continuation | `CapturedSessionSurfaces` (crash-limited lead) |
| F7 | The list's lots drop their continuation | `CapturedSessionSurfaces` (list lots) |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 20 (at afdf1d97)

Two Medium findings, both in tests and introduced by this branch; no runtime change.

### Findings and decisions

1. **The drift check hid order and reference changes.** `tests/support/session-fixtures.ts` now compares as follows:
   - **IDs by what they name.** The batch, each lot (by its label), each job (by its stage and lot) and each attempt (by its stage and lots) get a stable name taken from the capture itself; every other ID becomes a token in order of first appearance, the same token wherever it appears. A lot ID changed to an unrelated UUID no longer compares equal.
   - **Times and digests only at named fields** (`*_at`, `at`, `*_since`, `*_time`; `*sha256*`, `*digest*`), in the stored file and in the comparison.
   - **Order kept where the server sets it.** A group's lots keep their anchor first; the anchor is pinned in the fixture builder (`pinClaimOrder` sets the queued lots' `unclaimed_since` by label before the claim, through a new `beforeClaim` hook on `formedBatch` and `settleClear`, so the claim anchors the group on the same lot every run). Lots the claim took together join at one time and the server orders them by random job ID, so after the anchor they compare as a set; `joined_at` can't be pinned (the database refuses a membership change). A capture's views must also list each group's lots in one order (`sameGroupOrder`, checked on the stored file and the fresh capture). Arrays the server orders by random IDs (jobs, sessions, work, proposals, questions, batch steps, a batch's lots) compare as sets; every other array keeps its order.
   - **Pinned positions.** A pinned group's members are ordered by label, so the held lot, the sender and the viewed lot are the same lots every run.
   Negative tests (`tests/unit/local/support/session-fixtures.test.ts`): a stored fixture whose history lists the group's lots reversed fails, and one whose held lot's `lot_id` is changed to an unrelated UUID fails. All six fixtures were regenerated with `UPDATE_SESSION_FIXTURES=1`: the four group files changed (each a fresh run, so arrays the server orders by random IDs come in another order and IDs are renumbered, now with the pinned anchor); reviewing the diff found no change in the reads beyond that. The two lead files came out byte-identical. Two runs in a row then passed the check.
2. **Exact lot sets.** `CapturedSessionSurfaces.test.tsx` now asserts that the Processing read's session, the list's row and the history each give exactly the group's lots, each once (and, in the held case, the held lot among them), before checking any pill. Mutation F8 (the history mapper drops the held lot) fails it.

### Mutations (round 20)

Restored from a copy and checked with `cmp` (0).

| ID | Mutation | Killed by |
| --- | --- | --- |
| F8 | `groupLots` drops a held lot | `CapturedSessionSurfaces` (held lot, history) |

The two negative drift tests stand in for mutations of the stored fixture.

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 21 (at ceb28117)

Three Medium findings, from this change or its interaction with current `origin/main`; no runtime change.

### Findings and decisions

1. **Migration number.** Merged `origin/main`, which added `0072_fourth_effects_attribution.sql` and `0073_fourth_link_recovery.sql`, so this branch's crash-streak migration is now `0074_crash_streak.sql`, after main's last, with every reference updated (README rollout, design.md, tasks.md, `agents/ARCHITECTURE.md`, the schema comment, two test comments). `tests/policy/local/operations/migration-names.test.ts` passes on the merged tree. The merge had no conflicts; in this area, main changed the runner's raw output capture (`session-runner.ts`) and the worker's start (`session-worker-main.ts`), and the crash-streak start check and its `session_role_grants_stale` code are intact there. Contracts regenerate unchanged; both typechecks pass.
2. **Peer order.** Each capture now records each group's members in the order the server sorts them (`memberOrder`, read from the database: the anchor, then join time, then job ID, as `group-members.ts` orders them), and `sameGroupOrder` checks every view of a group in the capture (the list's rows and the history's attempts) against it, on the fresh capture and on the stored file. Stable IDs are now assigned in the raw IDs' own sorted order, so an order the server sets by job ID holds for the stable IDs too. The fixtures were regenerated; they now hold an order the server can emit. The cross-run comparison still keeps the anchor first and compares tied peers as a set. A negative test swaps the two peers after the anchor in every view of the held-lot capture: it fails.
3. **Spec.** The group-lot pill and every-lot-held scenarios now apply to a session a message can still continue. A new scenario says a held lot of a stopped group reads Waiting on Match in every view while its card advises Start fresh, refused while Match holds the lot.

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 22 (at 1e459a31)

Two Medium findings introduced by this change; no runtime change.

### Findings and decisions

1. **The stored order was checked against itself.** A capture no longer stores an ordered member list. It records each group's sort keys from the database (`groups`: the anchor job, and each member's job ID and join time), and `sameGroupOrder` works the server's order out from those keys by the rule `group-members.ts` applies (anchor first, then join time, then ascending job ID; `serverMemberOrder`) and checks every view against it, on the fresh capture and the stored file. Peers a claim took together tie on join time, so they must come in ascending job ID after the anchor; stable IDs and times keep the raw IDs' and times' order, so the rule holds on the stored file. Negative tests: a stored capture whose views swap the two peers after the anchor fails, and so does one whose views and recorded group both swap them. The group fixtures were regenerated (the `groups` keys replace `memberOrder`) and two runs passed the check.
2. **The all-held scenario.** Its precondition now reads: a session a message would continue once Match clears a lot. That keeps the all-held state, where no lot can take a message, and excludes stopped sessions.

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 23 (at 780eea6b)

One Medium test finding introduced by this change; no runtime change.

### Finding and decision

**The comparison erased join-time ties.** Lots a claim takes together are inserted in one transaction with one `now()`, so the server lists them by ascending job ID. The drift comparison replaced every time with one token, so a fixture whose peers were swapped and given join times to match compared equal. It now replaces, in each array of objects, each time field by its dense rank among that array's values of the field (`rankTimes`): equal instants share a rank and order is kept, so a fresh capture and a stored one must agree on which members' join times tie and in what order, and likewise for attempts' queue times and questions' ask times. A first try ranked every time across the whole capture; that drifted between runs (unrelated events landed in a different order), so ranks are kept within each array, and a time outside any array becomes one token. `sameGroupOrder` still works the order out from the recorded sort keys. Negative test: swapping the peers in every view and giving the now-first peer an earlier join time passes the order rule but fails the comparison with the original. Mutation T23 (ranks back to one token) fails that test. Two runs in a row of the group capture tests, and one of the lead capture test, passed the ranked comparison against the stored files, which needed no regeneration (the stored times already kept their order and ties).

### Fields the normalizer rewrites

| Field | Stored file (`stableFixture`) | Comparison (`fixtureShape`) | Does the frontend or a sort depend on it? |
| --- | --- | --- | --- |
| Every UUID, in any field or text | Mapped in the raw IDs' own sorted order, the same stable ID everywhere | Batch, lots, jobs and attempts named from the capture (lot label, stage); every other ID a token by first appearance, the same everywhere | Yes: the frontend joins on them (lots to labels, jobs to attempts, rows to members) and the server breaks member join ties by job ID. Both kept: references stay consistent in both forms, and the stored mapping keeps ID order. Arrays the server orders by random ID compare as sets |
| Times (`*_at`, `at`, `*_since`, `*_time`, including `joined_at`, `queued_at`, `asked_at`, `state_since`) | Mapped to fixed times in their original order, ties kept | In an array of objects, dense rank among that array's values of the field, ties kept; elsewhere one token | Yes: the frontend sorts attempts by `queued_at` and questions by `asked_at`, and the server orders group members by `joined_at`; each of those sorts runs within one array, where the rank keeps order and ties. A time outside an array (an `observed_at`, a row's `state_since`) feeds no sort |
| Digests (`*sha256*`, `*digest*`) | Mapped by first appearance, the same token for the same digest | One token | Only by equality (an answer echoes its question's `input_sha256`) and debug display; no sort reads them. Equality is kept in the stored file |

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 merge of main (#652)

Merged `origin/main` at c4ba787f, which includes #652 (intake tests moved to `tests/<kind>/<tier>/<area>/`, `intake-server/TESTING.md`). No runtime change.

### Conflicts and how each was resolved

| File | Both sides | Resolution |
| --- | --- | --- |
| `intake-server/src/agents/ARCHITECTURE.md` | This branch rewrote the continuation paragraph (crash limit, read levels); main changed only its test path | This branch's text, with main's path |
| `notes.md`, the #542 open item | This branch named the production site; main changed the test path | Both: the production site and the new path. Every other line of main's notes is unchanged; a line-by-line comparison against `origin/main` finds only this line differing, so the BI-032 PR-D sections keep both sides |
| `tests/functional/local/header/header-routes.test.ts` | Imports: this branch added `CRASH_LIMITED`; main moved the support import | Both, at main's depth |
| `tests/functional/pg/agents/session-continuation-groups.test.ts`, `session-continuation.test.ts`, `tests/functional/pg/processing/stage-briefs.test.ts` | Imports: this branch added imports; main changed the depth | This branch's imports at main's depth |
| `tests/pg/session-crash-wakes.test.ts`, `tests/pg/session-lock-pairs.test.ts` | Added here in a directory main removed | Placed by kind, below |

### Files this branch adds, placed by kind

The rule is `intake-server/TESTING.md`'s: functional when the test file itself sends a request to, or starts, one of the server's entry points; unit when it calls functions with values and reads only fixtures.

| Was | Now | Why |
| --- | --- | --- |
| `tests/pg/session-crash-wakes.test.ts` | `tests/functional/pg/agents/session-crash-wakes.test.ts` | Sends its own requests (`fixture.http`, `app.inject`) |
| `tests/pg/session-lock-pairs.test.ts` | `tests/integration/pg/agents/session-lock-pairs.test.ts` | Calls the writers on two connections; no request to an entry point |
| `tests/read-level-schemas.test.ts` | `tests/unit/local/api/read-level-schemas.test.ts` (moved again to `contracts/tests/contract/local/` in round 24) | Derives schemas in memory and reads fixture files |
| `tests/session-fixtures.test.ts` | `tests/unit/local/support/session-fixtures.test.ts` | Calls the fixture normaliser with values; area `support`, as main's `integration/local/support/owned-resources.test.ts` |

Support and fixture files stay where they were, since `tests/support/` and `tests/fixtures/` hold them in the new layout: `support/{session-fixtures,read-level-schemas,landing,latches}.ts` and `fixtures/{main-level-2-classifier,main-level-1-header}.ts` and the two schema JSON files. Only their importers' relative depth changed.

Two changes the placement rules forced:

- **The fixture writer moved to its own module.** `tests/support/session-fixtures.ts` imported `writeFile` for `checkSessionFixture`, so the static placement check refused a unit test importing it (a unit file reaches no support module that writes files). `checkSessionFixture` is now in `tests/support/session-fixture-check.ts`, imported by the two PG capture tests; `session-fixtures.ts` keeps the pure normaliser and `sessionFixtureFile`.
- **Fixture paths no longer count depth.** `read-level-schemas.test.ts` reads its schemas through `FIXTURES` (`tests/support/paths.ts`), and `header-routes.test.ts` reads `group-crash-limited.json` through `sessionFixtureFile` instead of a URL relative to its own file.

Main's frontend `lint:tests` now runs `@stylistic/padding-line-between-statements` on test files; it refused one statement this branch added to `frontend/src/processing/source.test.ts`, which now has the blank line it asks for.

Paths in `notes.md`, `design.md`, `tasks.md`, `intake-server/src/agents/ARCHITECTURE.md` and comments were rewritten from main's move table plus the four moves above.

### Open items

Unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 24 (at 550ac149)

Two Medium findings; no runtime change.

### Findings and decisions

1. **Migration number, again.** After the #652 merge, main added `0074_catalogue_drafts.sql`, so the two trees together broke `migration-names`' unique-number rule. Merged `origin/main` (e8b0f103) with no conflicts and renamed the crash-streak migration to `0075_crash_streak.sql`. The number is updated in `intake-server/src/agents/schema.ts`, `intake-server/src/agents/ARCHITECTURE.md`, `tooling/deployment/README.md` (the rollout grant steps), `design.md`, `tasks.md` and the comments in `session-crash-wakes.test.ts` and `stale-slots.test.ts`. Search: `grep -rn 0074` over `intake-server/src`, `intake-server/tests`, `tooling` and this change. Its only remaining matches are main's `0074_catalogue_drafts.sql`, escaped `t` strings in `raw-output.test.ts`, and round 21's notes, which record the number at that time. No migration list or digest names the file.
2. **The schema comparisons were in the wrong kind.** `read-level-schemas.test.ts` compared contract schemas with recorded ones and called no server code, so it is a contract test.
   - **Moved to contracts:**
     - the test, to `contracts/tests/contract/local/read-level-schemas.test.ts`;
     - its fixtures, to `contracts/tests/fixtures/` (`level-1-session-continuation.schema.json`, `level-2-reads.schema.json`);
     - `beforeCrashVocabulary`, to `contracts/tests/support/read-level-schemas.ts`.
   - **`beforeCrashIssues` now compiles the recorded level-2 schemas directly.** It stays in `intake-server/tests/support/read-level-schemas.ts` and no longer derives them from today's schemas. The PG tests therefore check real responses against what level-2 builds shipped, and the contract test checks that today's schemas reduce to those.
   - **The server projection is still covered at every level:**
     - `session-crash-wakes.test.ts` reads each of the three session reads at levels 0 (no continuation; the session failed and can't resume), 1 and 2 (`beforeCrashIssues`, `failed` in place of `crashed`, and level 2 equal to today's read apart from the crash vocabulary) and today's level 3 (`crashed`);
     - its header test reads `/header-work` at levels 0–3;
     - `session-continuation-groups.test.ts` checks a group's histories at levels 1 and 2;
     - `header-routes.test.ts` checks `forHeaderReadLevel` on the captured header.

Impact check. `beforeCrashVocabulary` had one other reader, intake's `beforeCrashIssues`, which now reads the recorded schemas instead. `beforeCrashIssues`' readers are `session-crash-wakes.test.ts` and `session-continuation-groups.test.ts`; both pass (below). The intake support reads a file in `contracts/`, as `session-fixtures.ts` reads the frontend's fixtures; it reads through `PACKAGE_ROOT` and doesn't count its own depth.

### Open items

- **Re-check the migration number against `origin/main` immediately before the PR merges.** Main keeps adding migrations, and two have collided with this branch already.
- Otherwise unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 25 (at 4c2b7287)

Two Medium documentation findings; no runtime change.

### Findings and decisions

1. **`intake-server/ARCHITECTURE.md` said only `resume_unavailable` counts an interrupted job as failed.** A crash-limited session also counts as failed, though its session state stays `interrupted` (`interruptedCannotResume` in `processing/steps.ts` and `header/processing.ts`). The paragraph now separates the two:
   - the header's `resume_unavailable` flag is derived and set for either reason;
   - the stored session state and the work item's `state` stay `interrupted`;
   - below read level 2, `forHeaderReadLevel` sends a crash-limited item's state and steps as `failed`.
2. **`design.md` said only a finished turn moves the inbox cursor.** `read_inbox` acknowledges during a turn (`readSessionInbox` in `tools/inbox.ts`; `acknowledgeGroupLane` in `lot-delivery.ts`), and those commits stand if the turn then crashes. The design now says that settlement acknowledges steered items only for a `finished` turn (`session-runner.ts`, the `next === 'finished' && live` branch), and that earlier acknowledgements stand. It also says the sweep wakes the session only while unread items remain or the group is owed other work (`resumeOwed`).

### Claims checked against the code

Search: every sentence mentioning acknowledgement, cursors, `acked_seq`, counting as failed or waiting, `resume_unavailable` or crash-limited in:

- `design.md` and the spec delta;
- `intake-server/ARCHITECTURE.md`, `intake-server/src/agents/ARCHITECTURE.md` and `frontend/ARCHITECTURE.md`;
- `tooling/deployment/README.md`.

| Claim | Where | Checked against | Result |
| --- | --- | --- | --- |
| Settlement acknowledges a turn's steered items only when it finished; `read_inbox` acknowledgements stand | design.md | `session-runner.ts` settlement; `readSessionInbox`; `acknowledgeGroupLane` | Fixed (finding 2) |
| The ack log row is written by `acknowledgeSessionInbox` for `read_inbox` and a steered turn's settlement | agents ARCHITECTURE | `acknowledgeGroupLane` delegates to `acknowledgeSessionInbox` for a lane it holds | Holds |
| A waiting, finished or interrupted session with an unread item is woken, gated by `wakePendingSessions` and `resumeOwed`, which refuses a crash-limited session | agents ARCHITECTURE, design.md | The pending-inbox query filters `NOT crashLimitSql`; `queueSessionResume` asks `resumeOwed`; `pendingGroups` asks `resumeOwed` | Holds |
| A crash-limited session keeps the instruction unread; Start fresh's session is given it | agents ARCHITECTURE | Replacement keeps the lineage's cursor (same section); the crash-wakes Start fresh tests | Holds |
| `crashLimitSql` readers: `resumeOwed`, the sweep page, `readFacts`, `processingSummary`, the header's other batches | design.md | `crash-limit.ts` importers | Holds |
| An interrupted job counts as failed when no message continues it; the header flag is derived and the retained state stays `interrupted` | intake ARCHITECTURE | `stageJobState` (`processing/steps.ts`); `header/processing.ts` open-batch and other-batch paths | Fixed (finding 1) |
| Below level 3 a crashed stop reads `failed`, with no `lot_group`, and the session state `resume_unavailable`; below level 2 the header sends `failed` | design.md, agents ARCHITECTURE | `forReadLevel`, `forHeaderReadLevel` (`api/read-level.ts`) | Holds |
| Frontend: an interrupted job whose session "can't resume (`resume_unavailable`)" reads Failed | frontend ARCHITECTURE | `sessionAwareState` takes the continuation and counts a `crashed` stop as failed too | **Same class as finding 1; fixed.** It now names both reasons and says the retained states stay as sent. The header-flag sentence says the server sets the flag for a crash-limited item, whose `state` stays `interrupted` |
| "`interrupted` keeps the session resumable with the unacknowledged item still pending" | design.md, PR-B section (from main) | One interrupted settlement; the limit needs `CRASHED_TURN_LIMIT` in a row | Holds for that settlement; left as main wrote it |
| Live cursors, revision acknowledgements, history cursors, credential and receipt acknowledgements | Both ARCHITECTURE files, deployment README | Not touched by this change | Out of scope; unchanged |
| The spec's scenarios ("the message stays unread", "is given the unread message") | spec delta | Settlement doesn't acknowledge an interrupted turn's steered items; the scenario's message is never read | Holds |

### Open items

Unchanged: re-check the migration number against `origin/main` immediately before the PR merges. Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 26 (at e29cb6b7)

One Medium runtime finding and one Minor doc finding.

### Findings and decisions

1. **A lot cancelled out of a group took the session's standing.** Cancellation keeps the cancelled job's attempt pointer for its history, and the readers attached the session's classification by attempt to every job sharing it. A lot cancelled out of a crash-limited or `resume_unavailable` group then read in the header as `state: 'cancelled'` with `resume_unavailable: true`, which builds at level 2 or later count as Failed while the stage counts and the lot pill say Cancelled.
   - The crash-limited case is this change's. The `resume_unavailable` case was already on main and is now #699, which this branch fixes.
   - **Fix: the classification is per job.**
     - `processingSummary` (`processing/read.ts`) attaches the session state and the crash-limited continuation only to a job whose own effective state is `interrupted`.
     - The header's work items take the `resume_unavailable` flag and the crash marker through one helper, `interruptedFlags` in `header/processing.ts`. It gives nothing unless the job itself is `interrupted`, on both the open-batch and the other-batches paths.
     - The frontend's `jobState` (`header/workSegments.ts`) reads the flag only on an interrupted item, so a build reading an older server's leaked flag still reads a cancelled lot by its own state.
   - **Other readers that map a per-attempt classification onto jobs.** Search: `grep -rn "interruptedCannotResume(\|crashedStop(\|sessionAwareState(\|resume_unavailable: true\|CRASH_LIMITED\]"` over `intake-server/src`, `frontend/src` and `contracts/src`.
     - `processing/steps.ts` `stageJobState` gates on `job.state === 'interrupted'`.
     - `continuation.ts` decides per job and attempt (`viewKey`).
     - Every frontend `sessionAwareState` gates on `state === 'interrupted'`: `source.ts`, `lot-steps.ts`, `AgentSessionTable.tsx` and `workPill`.
     - `sessionEnded` and the Examine lead in `lot-steps.ts` read the session, not a job.
     - `workSegments.ts`' uncounted step (the `step.state === 'interrupted'` check) was already gated.
     - The full Processing read still sends `session_state` on every job of the attempt, as main does. Its readers all go through `sessionAwareState`.
   - **Regressions.** `session-continuation-groups.test.ts` has "a lot cancelled out of a crash-limited group reads Cancelled in /header-work, not failed" and its `resume_unavailable` twin. Each cancels a lot after its peers settle; the crash-limited one cancels after the limit, so the crashed turns take only the message. Each then checks three things:
     - the summary: the cancelled job is `cancelled`, with no session state or continuation, and the peers keep theirs;
     - the real `/header-work` route at levels 0–3, inside and outside the batch: the cancelled item reads `cancelled` with `cancelled` steps and no flag, and the peers read `interrupted` and flagged at level 2 or later;
     - agreement: the header's research counts equal `countStageWork` over the Processing read, where the peers count as failed and the cancelled lot doesn't.

     `workSegments.test.ts` adds "reads a cancelled job by its own state, even flagged with its former session's standing".
   - **Mutations,** each restored from a backup and confirmed with `cmp`:
     - **Both server gates removed:** both regressions fail ("level 2, inside the batch").
     - **The `processingSummary` gate alone:** both fail, at the summary assertion.
     - **The header helper's gate alone:** both pass. Its open-batch inputs are already gated by the summary, and the other-batches path only lists jobs in active states or a held lane, where an interrupted session's attempt can't be. So it is a second line for that path, kept so both paths follow one rule, and not observable alone.
     - **The frontend gate:** the new `workSegments` test fails.
   - The captured fixtures have no cancelled member, so they are unchanged, and their drift checks pass (below).
2. **The rollout docs said every settlement writes the streak.** The early requeues return before `recordCrashStreak` (`session-runner.ts`, `requeueUnstartedTurn` and `requeueStartupTimeout`): a turn refused capacity before its work started, or an admission timeout with retries left. The fix keeps the claim that ordinary settlement and worker-loss interruption need the grant, and says the early requeues leave the streak untouched, in:
   - `tooling/deployment/README.md` (the migration note and step 4);
   - `intake-server/src/agents/ARCHITECTURE.md` (the worker);
   - `design.md` (the migration paragraph);
   - the `crashStreakWritable` comment in `crash-limit.ts`.

   The startup gate is unchanged.

The intake and frontend ARCHITECTURE files also say the header flag applies only to an interrupted item.

### Open items

- Fixes #699.
- Re-check the migration number against `origin/main` immediately before the PR merges.
- Otherwise unchanged: Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 27 (at ea1f97b9)

Two Medium findings, both introduced. The first is the second round in a row of the same class, so the fix is structural (Mitch's decision).

### The shared rule

A group lot's own standing (Match holds it, or it has left) was decided inside `decideContinuation`'s outcome branches, so each branch had to remember to carry it. Round 26 leaked a session's flags onto a cancelled lot; round 27 found the `fresh`/`crashed` branch carried `held` but not `departed`. The rule is now one helper, `viewerStanding` (`continuation.ts`), read once before any outcome is decided. Every outcome that keeps the lot in its group (all but `none` with no session, `replaced`, `history` and a claim that settles the session) attaches `lot: { standing, via }` from it. Only the `message`, `queued` and `none` paths add a peer `via`, through `peerRoute`, as before.

### Findings and decisions

1. **A cancelled lot of a crash-limited group read Not started in Processing's session list.** Its `fresh`/`crashed` continuation carried no standing, so `snapshotLotStatus` (`frontend/src/processing/source.ts`) read it by its job, while the Agents list and history read its `cancelled` membership as Cancelled.
   - **Fix:** the standing rule above. The same mismatch beside a `resume_unavailable` peer was already on main (the reviewer's out-of-scope note); the same rule closes it, so it is fixed here and needs no known issue. A held or departed lot of a `running`, `failed` or `cancelled` session now carries its standing too.
   - **Unit table:** `session-continuation.test.ts` "a group lot's standing is the same on every outcome that keeps it in the group" enumerates held, departed and reading viewers over every session state, crash-limited or not, and the ended cases.
   - **PG table:** the new `functional/pg/agents/session-lot-standing.test.ts` runs one group per outcome (crash-limited, `resume_unavailable`, interrupted and resumable, and active, a session waiting for input), each with a lot the session reads, one cancelled and one Match holds. For each lot it checks that the Processing read's continuation, the Agents list's lot and the history's lot and attempt agree, that the list's and history's membership and hold are the arrangement's, and that the standing is the expected one. It then checks that no job that isn't interrupted carries a session state or continuation in `processingSummary`, or a flag or projected state in `/header-work` at levels 0–3. Each assertion names its outcome and lot.
   - **Pills:** the PG table writes one captured fixture per outcome (`group-standing-*.json`). `CapturedSessionSurfaces.test.tsx` renders each lot's pill from the snapshot's session list, the Agents list and the history, requires the three to agree, and requires Cancelled and Waiting on Match on the cancelled and held lots.
   - The `active` outcome needed a repeatable turn: the shared support's new `asking` ending runs the synthetic turn with its lots in label order, since the claim ties them on random job IDs and the synthetic questions follow that order.
2. **The cancelled-group regressions could pass without the outside-batch response.** `session-continuation-groups.test.ts`' two "a lot cancelled out of a … group" tests now require, at every level inside and outside the batch:
   - the exact group job IDs: the peers and the cancelled lot inside the batch, and only the peers outside;
   - each peer's state and steps: `failed` at levels 0 and 1 for a crash-limited group, otherwise `interrupted`, with the flag at level 2 or later only;
   - the batch's research counts, written from the arrangement (two failed, none waiting), in both modes, and the same from `countStageWork` over the Processing read.

   They have no "if present" guards.

The group arrangement helpers (`arrangeGroup`, `crashGroupToLimit`, `captureReads`, the header route app) moved unchanged to `tests/support/group-sessions.ts`, which both PG files import.

### Mutations

Each was restored from a backup and confirmed with `cmp`.

- **`continuation.ts` from `ea1f97b9`:** the unit table fails ("held viewer, running"), and the PG table fails for crash-limited and `resume_unavailable` at "departed lot: Processing read". The interrupted and active outcomes pass, as they did before the fix.
- **The crash-limited fixture without the cancelled job's `lot`** (what the old server sent): the frontend test fails with "Not started" against "Cancelled", the finding's symptom.
- **The other-batches path lists no item** (`header/processing.ts`): both cancelled-group tests fail at "level 0, outside the batch".
- **`batch_steps` only for the open batch** (`header/work.ts`): both fail at "outside the batch: the batch is counted".
- **No `failed` projection below level 2** (`forHeaderReadLevel`): the crash-limited test fails at level 0; the `resume_unavailable` one passes, as it should.

### Adversarial pass (mine, before review)

- **What changed:** `viewerStanding` and `peerRoute` replace `groupRoute`'s standing; the base continuation carries `lot` on every outcome past `history`; the contract's `lot` description and `design.md` say so.
- **Equivalence with the inbox:** the old standing came from `own.reads` (`readsLot`). With the job current (every path past `replaced` and `history`), `readsLot` refuses exactly the lots whose membership isn't active or that Match holds, and `groupMembers` reads `held` with the same `matchHolds`, in the same repeatable-read transaction for the list and the Processing read. So the `message` and `queued` paths give the same standing as before; the unit and PG group cases are unchanged.
- **A viewer missing from the members:** `viewerStanding` gives none, as `groupRoute` did, since `gates.lots` is built from the same members.
- **New `lot` on `running` and `fresh`:** each reader was checked.
  - `continuationAdvice` ignores `lot` for `running` (null) and `fresh`.
  - `continuationNeedsSaying` is then true for a running session, but `continuationNote` gives null and both callers (`nextStep`, `sessionReason`) return nothing.
  - `deliveryNote` says a departed lot's answer isn't read while it is out of the session, which is now also true on `running` and `fresh`; a held lot's `running` and `fresh` wording is unchanged.
  - `sessionSendReason` gives "isn't reading this lot's messages", which the inbox's refusal (`readsLot`) confirms for these lots.
  - `nextStep`'s `fresh` flag is set by the action either way.
- **Older builds:** `lot` was in the level-1 schema with no tie to the action, so a level-1 or level-2 tab validates it (the read-level schema checks in the PG files pass).
- **Ordering:** `decideContinuation` is pure, and its facts are read before it runs. Under the repeatable-read reads, a cancel or hold landing mid-read is not seen at all. A read-committed caller could see a cancel between `groupMembers` and the inbox gates and give one read with `own.reads` false and no standing. That read sends the message from the lot itself, and the next read corrects it. Before, the same gap gave a wrong `held`. No new gap is added.

### Pre-review impact check

- **Readers of the changed continuation output:**
  - Server: `processing/read.ts` (snapshot jobs), `agents/session/sessions.ts` (Agents rows and lots), `agents/session/session-lots.ts`, `agents/tools/history.ts`, `agents/failures.ts` (advice only) and `api/read-level.ts` (no `lot` rule).
  - Frontend: `source.ts` `snapshotLotStatus`, `continuation.ts` (`continuationNeedsSaying`, `continuationNote`, `deliveryNote`), `session-history.ts` `sessionSendReason`, `SessionChatPanel` `nextStep` and `ProcessingJobCard` `sessionReason`.
  - Each was checked above.
- **Sibling call sites:** `grep -rn "standing\b\|standing:"` over `intake-server/src`, `frontend/src` and `contracts/src`.
  - The only decision of a group lot's standing is `continuation.ts`; the old `heldViewer` and `groupRoute` are gone.
  - The other matches are Match's `MatchStanding`, `ValidationStanding` and `QuestionStanding`, the round-26 comments, and the readers listed above. They are unrelated rules, or readers of `lot`.
  - `lot_group` (`othersActive`) is a separate rule about the other lots and is unchanged.
- **What moved, and what runs before or after it:** the standing is read once after `committedState` and `stateStep`, before the gates. `SETTLED` still returns no `lot`, since the claim ends the session.
- **Set and cleared:** the field is derived on each read and never stored.

### Open items

- Unchanged: Fixes #699; re-check the migration number against `origin/main` immediately before the PR merges; Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.

## 2026-12-11 — #527 review round 28 (at a1eed2f6)

Round 28 found two blockers, both introduced. The first is the round-27 class again: round 27 made `viewerStanding` the one place that decides held or departed, but how a departed lot left was still worked out twice.

### Findings and decisions

1. **A cancelled lot read Left this session in Processing once its batch was archived.** The Agents list and the history name a departed lot by its retained membership. Processing's snapshot list named it from its job's state through `LEFT_BY_JOB`, and the Processing read gives every job of an archived batch as `superseded`, which that table doesn't list, so the lot fell back to `released`. The same gap shows wherever a departed lot's job has moved on since it left.
   - **Rule:** how a lot left is part of its standing, decided once, from the retained membership. `viewerStanding` now returns `{ standing: 'departed', departure: <membership> }`, and the continuation's `lot` carries `departure`. The snapshot list reads it (`snapshotLotStatus`); `LEFT_BY_JOB` is gone. The list and the history already read the same membership, and the PG table requires their continuation to equal the Processing read's.
   - **Contract:** `lot.departure` (`SESSION_LOT_DEPARTURES`: released, finished, cancelled, failed), present exactly when `standing` is `departed`. It is read level 3's (`FIELD_LEVEL`), since a level-1 or level-2 tab's schema refuses an unknown field; level 3 is this branch's and hasn't shipped. The contracts' `beforeCrashVocabulary` drops it with `lot_group`, so the recorded level-1 and level-2 schemas still equal today's reduced ones.
   - **Older server:** a tab from this build on a server that sends no `departure` reads a departed lot as Left this session, rather than guessing from the job's state. That window is a rollback only.
   - **Already on main:** a resumable group's cancelled lot in an archived batch read the same way. That is fixed here too, and needs no known issue.
2. **The `/1` native worker recovered held capacity without the grant check.** `requireFreeCapacity` releases a slot with `interruptSessionState`, which writes `crash_streak`. Under a role granted before `0075`, the write was refused, the release rolled back, and the worker stopped with the generic `agent_database_permission_denied`. With nothing to release, the same stale role started.
   - **Fix:** one helper, `requireSessionRoleGrants` (`session/crash-limit.ts`), throws `session_role_grants_stale`. Both entrypoints call it right after the schema check and before the supervisor lock and recovery. `worker-main.ts` adds the code to its startup allowlist. The rollout README, `agents/ARCHITECTURE.md` and design.md's rollout paragraph now name both workers.
   - **Test:** `stale-slots.test.ts` starts the real `/1` worker under a role without `UPDATE(crash_streak)`. It must exit 1 with `{event: native_agent_stopped, code: session_role_grants_stale}`, beside the session worker's existing case. It has no releasable slot. The check runs before recovery, so a slot doesn't change the path, and without the check the worker starts, which the test catches.

### Tests

- **Unit table** (`session-continuation.test.ts`): the departed viewer now runs once per departure. Each one's job state is deliberately unlike its membership: `superseded`, and `queued` for a cancelled lot. Every state, crash-limited or not and archived or not, must give exactly `{ standing, departure, via }`.
- **PG table** (`session-lot-standing.test.ts`): every outcome also runs once its batch is archived, after the group has its outcome. That makes eight cases.
  - The Processing read's `departure` must be the membership's, and the departed job reads `superseded` there.
  - Each of the three reads at levels 1 and 2 must pass the recorded schemas (`beforeCrashIssues`) and carry `standing` without `departure`.
  - The summary and header checks expect `superseded` in an archived batch.
- **Pills** (`CapturedSessionSurfaces.test.tsx`): there are four new fixtures (`group-standing-*-archived.json`). In an archived batch only the held and cancelled lots are compared across the three views, and the out-of-scope finding below says why.

### Mutations (each on a copy, restored from backup and checked with `cmp`)

- **`viewerStanding` without `departure`:** the PG table fails for both crash-limited cases at "departed lot: how it left".
- **`snapshotLotStatus` inferring from the job's state again:** all four archived frontend cases fail, showing "Left this session" where they expect "Cancelled". The live cases pass, as on main.
- **`departure` left out of `FIELD_LEVEL`:** the PG table fails at "AgentSessionList at 1", since the recorded level-1 schema refuses the field.
- **No grant check in `worker-main.ts`:** the `/1` test fails because the worker reaches "supervisor ready" and keeps running. The session worker's test still passes.

### Adversarial pass (mine, before review)

- **What changed:** `viewerStanding`'s result now includes `departure`, and every `lot` spreads it. `FIELD_LEVEL` gains `departure`. The frontend's snapshot fallback reads it. The grant check is one helper that both workers call.
- **Membership values:** `departure` is the membership narrowed past `active`, so it is always one of the four the contract lists. The type checks this, and the unit table runs each value.
- **A departed lot whose job moved on:**
  - In another session, or ready, its departure is still this group's membership, as the list says. Before, the snapshot read Finished for a released lot whose job was ready, where the list read Left this session, which is the same class, now closed.
  - A job a newer attempt holds gives `replaced` and no `lot`.
- **Name collision:** `forReadLevel` strips by key anywhere in a response. A search of `contracts/src` for a `departure` property found none other; `left` was taken (media and sessions counts), which is why the field isn't called that.
- **Mixed versions:**
  - A level-1 or level-2 tab on this server gets no `departure`, which the PG table checks against the recorded schemas.
  - This build on a main server gets none either, and reads Left this session.
  - This build on this server always gets it with `departed`.
- **Grant check order:** it runs after `compatibleSchema`, so a schema before `0075` (no column, where `has_column_privilege` would raise) still stops as `database_version_quarantined`.
  - It runs before the supervisor lock, so a refused start takes no lock and releases nothing.
  - A missing grant raises no SQL error (the check returns false), so the 42501 mapping doesn't relabel it.
- **Ordering:** `departure` is read with `held` and `membership` in `groupMembers`, in the same transaction as the standing, so no gap is added. Between two separate requests a lot can leave, and the next read converges, as with the standing.

### Pre-review impact check

- **Readers of the changed continuation output:**
  - Frontend: `snapshotLotStatus` (now reads `departure`), `deliveryNote` and `continuationAdvice` (standing only, unchanged), and `LotStatusPill` (maps `how`, unchanged).
  - Server: `forReadLevel` (strips `departure` below level 3), and the three reads that carry the continuation unchanged.
- **Sibling derivations of how a lot left, by search:**
  - `grep -rn "LEFT_BY_JOB\|kind: 'left'\|'departed'\|how: '\|'released'"` over `frontend/src`, `intake-server/src` and `contracts/src`.
  - `grep -rn "Left this session\|has left\|LEFT\["` over the same folders.
  - Matches:
    - `source.ts` `snapshotLotStatus` (fixed) and `lotStatus` (retained membership, unchanged).
    - `LotStatusPill` `LEFT` (renders `how`).
    - `continuation.ts` `viewerStanding` (now the one source).
    - `workSegments.ts` `jobState`, which reads a header item's own job state and names no departure.
    - The membership writers `lot-groups.ts`, `lot-work.ts`, `supersede.ts` and `group-turn.ts` (`leaveGroup`), which record how a lot left, the fact the projection reads.
    - The `lot_left` control notice (its own `why`).
  - No other code works out how a lot left from its job's state.
- **Sibling recovery call sites, by search:**
  - `grep -rn "requireFreeCapacity\|recheckSettledCapacity\|interruptSessionState\|recordCrashStreak("` over `intake-server/src`, and `grep -rln lockAgentSupervisor intake-server/src`.
  - `worker-main.ts` and `session-worker-main.ts` now check first. `recheckSettledCapacity` runs only in the session worker, after its check.
  - `worker.ts` `acquireAgentSupervisor` (lock plus recovery) has no production caller, only PG tests whose roles have the grant, so it is unchanged.
  - Settlement's `recordCrashStreak` runs only in workers that checked at start.
- **What moved:** the grant check in `session-worker-main.ts` is the same check, behind the shared helper, in the same place.
- **Set and cleared:** `departure` is derived on each read and never stored. The grant check stores nothing.

### Found outside #527 (reported, not fixed or filed)

- **An archived group's reading lot shows a different pill in Processing's snapshot list than in the Agents list and the history.** The snapshot shows its job as the Processing read gives it, `superseded` ("Queued"). The other two show the job's stored state: Failed, Interrupted or Waiting for you. This is the job's own state, not its standing, and main does the same: its `snapshotLotStatus` and `lotStatus` read `member.state` and `lot.state` as they do here. Suggested priority: Medium. The archived pill comparison leaves that lot out until it is fixed.

### Open items

- Unchanged: Fixes #699; re-check the migration number against `origin/main` immediately before the PR merges; Fixes #578; #585; #586; the planned-restarts limit (to file at merge); #559; #567.
- The archived reading-lot pill mismatch above, for the coordinator to file.

## 2026-12-14 — #527 review round 29 (at 6532318e)

The review is `r527-r29`. Mitch chose the structural fix for the standing class: one projection for every surface.

### Merge of `origin/main` (fc27585f), committed alone as 2e5e9918

- Main took migration `0075` (drain fence), so the crash streak is now `0076_crash_streak.sql`. It adds a column with a default and backfills nothing. References in `schema.ts`, `src/agents/ARCHITECTURE.md`, design.md, tasks.md, the deployment README and test comments now say `0076`.
- Main moved the intake tests next to their code. Each of this change's test diffs was ported to its new path, and the four new files were moved to the layout (`src/agents/session-lot-standing.integration.test.ts`, `tests/agents/session-crash-wakes.integration.test.ts`, `tests/agents/session-lock-pairs.integration.test.ts`, `tests/support/session-fixtures.test.ts`), each with one outer `describe`.
- Main's behaviour and tests are kept:
  - its new groups test (a requeued research lot leaving a failed group);
  - its `executedTuples` report;
  - its cancel helper's current-revision change;
  - its `wakeCandidates`;
  - its `IntakeError` rule (`SlotLockBusy` now extends it);
  - its continuation vector test (its facts gain `crashLimited: false`).
- `queueSessionResume` keeps main's drain-fence check, before this change's attempt lock.
- The merge left a duplicate `IntakeError` import in `slots.ts`; this round removes it.

### Database contents rule

The older-server fallback below is a read-level rule about what a response from an older server carries. It is not compatibility with stored rows: there is no backfill, no dual read and no shim for an old stored shape, and `0076` backfills nothing. AGENTS.md's stop on new compatibility work covers stored shapes, and read levels already exist on main, so the fallback was built.

### 1. One projection for every lot pill

- `groupLotStatus` in `frontend/src/processing/source.ts` is the one rule. The Processing read (`snapshotLotStatus`), the Agents list (`listedLots`) and the history (`groupLots`) all reach it through `lotStatus`:
  - On a current continuation, the server's standing decides: `departed` with its `departure` reads how the lot left, `held` reads Waiting on Match, and anything else reads the lot's own job.
  - `retainedOutcome` is the one place for everything else. A lot whose continuation is `replaced` or `history` reads its retained membership or hold, as the history keeps them. So does a payload from a level-1 or level-2 server, which names a standing only with `message`, `queued` and `none`, and no departure. Its labels are main's: membership in the list and history; `LEFT_BY_JOB` (cancelled, failed, finished, else released) on the Processing read.
  - A level-3 server names every current held or departed lot's standing, so for its current reads `retainedOutcome` only returns the job.
- Whether lots show:
  - The Processing read builds lots for a session with more than one current member, or with a lone member whose continuation names a standing. This fixes the held lot left alone after its peers start fresh. It also fixes main's resumable lone held lot, which had no pill, by the same rule, so no known issue is needed.
  - `shownLots` shows a lone lot whose pill is not its job's (held or left), not only a held one.
- The client can't tell an older server's read apart per payload. `lot_group` is sent only with `stopped: 'crashed'`, so the fallback applies wherever a current continuation names no standing.
- The search for every pill or standing derivation: `git grep -nE "\.membership|\.held\b|\.standing|departure|lotStatus\(|snapshotLotStatus|shownLots\(|kind: 'left'|kind: 'held'|LotStatusPill"` over `frontend/src`, without tests. Each match:
  - `source.ts` `groupLotStatus`, `retainedOutcome`, `snapshotLotStatus` and `lotStatus`: the projection.
  - `listedLots` and `groupLots`: call `lotStatus`.
  - `shownLots` and its callers (`listedSessions`, `AgentSessionTable.tsx:85`, `SessionPage.tsx:145`, `SessionDrawerTop.tsx:45`): read the projected status.
  - `SessionLots.tsx` and `LotStatusPill.tsx`: render it.
  - `continuation.ts` `deliveryNote`: reads `lot.standing` for its sentence; it draws no pill.
  - `useNavigationGuard.ts`: an unrelated "departure".
- Vector table: not extended. The pills are checked against server-captured fixtures, and contracts/TESTING.md keeps lot-group cases hand-set in the frontend.
- Tests:
  - A new server-captured fixture, `group-crash-limited-held-alone`, comes from the groups PG test. It is a crash-limited group with one held lot, after Start fresh on both peers. The three-surface test shows Waiting on Match for the held lot on each surface, and Left this session for the peers where the list and history list them.
  - Older-server cases use the live `group-standing-*` fixtures stripped to what a level-2 server sends. The list and history read the cancelled lot Cancelled, and the Processing read agrees where the continuation is `queued`. With `fresh`, main's Processing read showed the cancelled lot's own job ("Not started"), and so does this one.
  - Source unit tests cover a lone departed lot (shown as Cancelled), a lone resumable held lot (shown), and a lone lot with no standing (not shown).
  - The hand-built lots in `InterruptedSessionSurfaces.test.tsx` that were held or released with no standing now carry the standing a level-3 server sends with them.

### 2. Grant tests

- Both grant tests in `src/agents/stale-slots.functional.test.ts` now seed a running `/3` session holding slot 0 through a `none` turn. Startup recovery releases a slot like this, and `/1` recovers the actor's shared session slots too. Each test asserts that the worker exits 1 with `session_role_grants_stale` and leaves the slot and its running session unchanged.
- The `/1` test now cancels its losing 60 s timer through an `AbortController`.

### 3. Rollout guide

Step 3 of the deployment README's rollout now names both workers' roles:

- the session worker's `INTAKE_AGENT_DATABASE_URL` user, which needs the grant for settlement and worker-loss interruption;
- the `/1` worker's own `INTAKE_AGENT_DATABASE_URL` user, which needs it for shared session-slot recovery.

It grants each role when the two differ, and step 4 checks each. The `0076` paragraph says the same.

### Mutations (each on the file, restored from a backup and confirmed with `cmp`)

| Mutation | Caught by |
| --- | --- |
| M1: the Processing read builds lots only for more than one member | the held-alone three-surface test and the lone-lot unit test |
| M2: `shownLots` shows a lone lot only when held | the lone-lot unit test |
| M3: the projection ignores the standing | 14 tests, including the held-alone, crash-limited held and hand-built held tests |
| M4: no `LEFT_BY_JOB` fallback for a departure the read doesn't name | the older-server `interrupted` and `active` cases |
| M5: no retained membership | the held-alone test, the listed-group unit test and the older-server cases |
| M6: both workers check grants after `requireFreeCapacity` | both grant tests, through the stopped event (`agent_database_permission_denied`) |

In M6, recovery's own write is refused by the same missing grant and rolls back, so the slot assertion holds under the mutation; the event code is what fails.

### Adversarial pass and impact check (my own)

- **What the change does:** one projection for the lot pills on the three surfaces, presence of a lone lot from the standing, one legacy rule, the grant tests' recoverable slot, the README roles, and the duplicate import removed.
- **Inputs tried:**
  - each continuation action, with and without `lot`, with and without `departure`;
  - with and without retained facts;
  - a lone member with a null subject (lots empty, so nothing is shown and the title is the lot's own);
  - `replaced` and `history` on the Processing read (no retained facts, so the job is shown);
  - a departed standing whose retained membership is still active (`LEFT_BY_JOB`, as main's snapshot).
- **Readers:**
  - every pill and presence reader in the search above;
  - `sessionSubject` (counts only more than one lot, unchanged);
  - `deliveryNote` and `continuationAdvice` (read the continuation, unchanged).
- **Ordering and gaps:** none new. This is a pure render of one response, and the server is unchanged this round apart from tests.
- **Found and kept as a decision for the coordinator:**
  - After Start fresh, the list and history list the peers that moved on as Left this session, through their `replaced` continuation's retained membership. The Processing read can't list them, since their jobs are on new attempts, so the held-alone session shows one lot there and three in the list.
  - The session title differs in the same way ("Research · Packet C" against "3 lots"). Main does the same.
  - The brief keeps a retained outcome for `replaced` lots in the history; the list follows the same rule. Dropping `replaced` lots from the list's pills would make the list match the Processing read, at the cost of the list's record of the group.

### Checks (on the round's staged tree)

- Each file run alone under `timeout 900`:
  - `src/agents/session-continuation-groups.integration.test.ts`: 27 passed. It checks the new fixture against what the server reads.
  - `tests/agents/session-slots.integration.test.ts`: 6 passed.
  - `src/agents/stale-slots.functional.test.ts`: 9 passed.
  - `tests/support/session-fixtures.test.ts`: 5 passed.
- `pnpm test:frontend`: 301 files, 3299 tests passed (1 expected fail).
- Static checks passed: `typecheck`, `lint:tests`, `lint:readability`, `lint:frontend`, `lint:unused`, `format:check`, `lint:markdown` and `contracts:check`. The merge's `SlotLockBusy` class-member spacing was fixed here.
- Not run: the full PG and process tiers, which are left to CI.

### Open items

- Unchanged from round 28, including the archived reading-lot pill mismatch for the coordinator to file.
- New: the `replaced` peers' presence in the list against the Processing read (above), for the coordinator to decide.

## 2026-12-14 — #527: main merged at 5f760219 (#803), known issues marked

- The merge of `origin/main` (#803, VM lanes per credential version) was clean. It overlapped with this branch only in `session-runner.ts` (an optional `credentialVersion` on the driver context), `stale-slots.functional.test.ts`, the deployment README and `src/agents/ARCHITECTURE.md`. `0076` is still this change's alone. The merged `stale-slots.functional.test.ts`, run alone, passed 10.
- The coordinator filed round 29's open decision as #820 (Low, related to #736) and kept the choice. `TODO(#820)` and `TODO(#736)` now mark `groupLotStatus`.
- The draft PR is opened before the next review round, per main's rule.
