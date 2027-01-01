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

| #   | Finding                                                                                                                                                                                                                                            | Decision                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | A VM turn's failed host inbox read never reaches the precedence function: the coordinator throws before replying (`coordinator.ts:955–960`), closes the connection, and the guest skips its outcome line (`guest-turn.ts:188`, `journal.ts:68–69`) | Inbox arbitration limited to host sessions in the spec, design and tasks; the VM gap registered as #424 (then #428) rather than adding a versioned reply across both relay paths. The scenario "Reading the inbox fails while the CLI is killed for memory" was a VM scenario that only held at adapter level, so it is removed; the adapter test stays as a row-8 guard |
| 2   | The worker frame emits `cause: 'agent_unknown'` on `resume_unavailable` and the final frame none (`worker-outcome.ts:15–33`, `native-outcome.ts:34–35`)                                                                                            | `turnEndOf` gives an unavailable resume no cause; the worker encoder keeps the legacy cause as an explicit exception; characterization per hop                                                                                                                                                                                                                           |
| 3   | The provider-first ordering is already green on HEAD (`session-adapters.ts:316–321, 614–617`)                                                                                                                                                      | It becomes a characterization test; the spec scenario says "as before"; the RED gates are the orderings that do change                                                                                                                                                                                                                                                   |
| 4   | The memory test's non-memory contrast expects `provider_network` for a wrapped `agent_process_failed` (`session-failures.test.ts:180–184`)                                                                                                         | Memory assertions unchanged; the contrast moves into the category table expecting `interrupted`                                                                                                                                                                                                                                                                          |
| 5   | `shared-vm-native-outcome` tests assert the string return and callbacks PR-C removes                                                                                                                                                               | Those tests are migrated to assert the returned `TurnEnd`; task 4's characterization uses per-hop bindings so only they are rebound                                                                                                                                                                                                                                      |
| 6   | Missing detail was both logged (spec) and silent (design, tasks)                                                                                                                                                                                   | Split: absent is silent, present but invalid logs the event                                                                                                                                                                                                                                                                                                              |
| 7   | The no-trailer replay test didn't require a negotiated replay                                                                                                                                                                                      | The journal-hit branch suppresses capture whatever cutoff arrives; the test replays in a negotiated envelope with a live cutoff                                                                                                                                                                                                                                          |
| Low | #417 (now #422) and the real-VM lost-report limit marked Planned without a fixing task                                                                                                                                                             | Both marked Open                                                                                                                                                                                                                                                                                                                                                         |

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

\#422, #423 and #424 (renumbered from draft ids 032, 034 and 043) and trunk's #420 (covering the old draft 033), and the deferred real-VM lost-report limit (task 6.6).

## 2026-12-07T19:57+11:00 — Scoped review round 2 (at 316a350c)

Four blocking findings and one Low; all held and were fixed.

| #   | Finding                                                                                                                                                                                                                                                                                                      | Decision                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The round-1 resume fix rested on a wrong reading. `SessionResumeUnavailable` extends `NativeSessionError` with code `resume_unavailable` (`session-adapters.ts:47–51`, checked directly), so `failureCauseCode` returns `resume_unavailable` and `workerFailure` omits the cause (`worker-outcome.ts:28–33`) | The characterization is pinned to what HEAD emits: worker `{ outcome: 'resume_unavailable' }`, final `{ failure: 'resume_unavailable' }`, and an injected cause dropped by both readers. The legacy worker exception is removed. Round 1's sweep line on task 4's resume case and its `resume_unavailable` impact-check line were wrong for the same reason |
| 2   | A late inbox failure could take the latch after the body had already thrown `agent_result_missing` and flip a host `failed` to `interrupted`                                                                                                                                                                 | Another case of rules 1 and 2. The body's own error is recorded as source `body` in the adapter's `catch`, before teardown awaits the delivery, which is when both adapters select it today (`session-adapters.ts:310–332, 611–623`); row 6 maps it. A held-read regression on both adapters, a characterization that passes today                          |
| 3   | The stop-wins expectation flips once BI-031 PR-D makes Claude operator writes wait for the exit                                                                                                                                                                                                              | Another case of rule 5. The stop-wins test stays on the default refusal path; task 3.5 switches the Claude deployed-route adapter and process assertions to success with the item pending, whichever merges second                                                                                                                                          |
| 4   | The trailer test passed even if a receiver waited for the trailer before classifying                                                                                                                                                                                                                         | Another case of rule 5. At both receiving hops the trailer is held behind a barrier and the terminal result must be observable before release; at the coordinator a shutdown in that gap loses only the capture                                                                                                                                             |
| Low | The real-VM lost-report entry (then #420) named `tests/support/fake-vm-guest.ts`, which answers probes with `worker_removed`                                                                                                                                                                                 | The entry and the plan now name the inline peer in `src/agents/shared-vm-terminal.functional.test.ts`                                                                                                                                                                                                                                                       |

### Pre-review impact check

- Readers of the latch: the `TurnEnding` source table, the mapping table and the turn-error tests. Adding `body` leaves rows 1 to 5 and 7 to 8 as they were: a delivery that aborted the turn is recorded before the body's resulting error, so row 3 still wins there, and a child failure the drain reads is recorded as `child` before the `catch` runs.
- Siblings, found with `grep -n "resume_unavailable"`, `grep -n "stop-wins\|stopDelivery"`, `grep -n "trailer"` and `grep -n "fake guest\|fake-vm-guest"` over the change's Markdown and the register: each match now agrees with the fix. Task 4's coordinator characterization named `fake-vm-guest.ts`, which sends only `{ done: true }`; it now uses a peer that sends each final frame and probe answer.
- Nothing moved, and no persisted state changed.

## 2026-12-07T20:30+11:00 — Register holds only defects in merged code

Trunk moved the register to one file per entry and took #417 to #419, and the project rule now registers only defects in merged code. Each entry this branch had added was checked against today's code:

| Old ID | Decision             | Evidence in today's code                                                                                                                                                                                                                                                            |
| ------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #417   | Registered as #420   | `journal.ts:70–71`: a full outcome-line append whose `fsync` fails propagates the error, but the entry reads as complete                                                                                                                                                            |
| #418   | Registered as #421   | `child.ts:120` and `child.ts:199–206`: a refused stdin write fails the child and clears its queued frames                                                                                                                                                                           |
| #419   | Registered as #422   | `failure-model.ts` gives `agent_request_refused` `provider_network` for every Codex request, local ones included                                                                                                                                                                    |
| #420   | Deferred to task 6.6 | Journal detail recovery doesn't exist yet, so recovering it on a real paired guest is a limit of this plan. A qualification run that drops a real guest's connection mid-turn needs a fault hook in the deployment scripts, out of proportion to PR-D; PR-D adds the register entry |
| #428   | Registered as #423   | `coordinator.ts:955–960, 1031` throws before replying to a failed inbox read; `guest-turn.ts:188` and `journal.ts:68–69` then skip the outcome line                                                                                                                                 |

## 2026-12-07T20:45+11:00 — Renumbered after #337 merged

\#337 merged trunk's #420 and #421, so the entries this branch had taken as #420 to #423 moved:

| Before                           | After                    | Why                                                                                                                                                                                                                         |
| -------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #420 (outcome-line `fsync`)      | #422                     | Next free ID                                                                                                                                                                                                                |
| #421 (late refused Claude write) | Folded into trunk's #420 | Same defect: the refused stdin write fails the child and clears its queued frames (`child.ts:120`, `child.ts:199–206`), and the same fix, BI-031's `awaitExit`. #420's impact now names the lost later failure and task 3.5 |
| #422 (`agent_request_refused`)   | #423                     | Next free ID                                                                                                                                                                                                                |
| #423 (VM inbox read)             | #424                     | Next free ID                                                                                                                                                                                                                |

The table in the previous entry gives the IDs as they stood then.

## 2026-12-09T13:15+11:00 — PR-A implementation (tasks 1 and 2)

Built on `fix/bi-032-name-agent-failure-causes-categories` from `main` at `aeda3e6c`. Departures and decisions:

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

| #   | Finding                                                                                                                                                  | Decision                                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `agent_process_failed`'s recovery offered "Resume the session" on the VM, where the outer `agent_turn_failed` settles `failed` and can't resume          | Recovery now reads "If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing."; the test pins the summary and recovery as literals on both routes                                                                                                |
| 2   | The provider-error test passed with the `keptProviderError` guard removed: its fixture had no cause                                                      | A fixture with an `overloaded` provider error and an `agent_frame_capacity` cause: both fields survive, the category is `provider_network` and the guidance is the hand-written provider text. Mutation (guard removed, on a copy restored from a backup and confirmed with `cmp`): the test fails, 14 pass 1 fail                |
| 3   | The remap test took its expected text from the implementation, so `resources` with the provider text would pass                                          | A test pins hand-written `resources` guidance for `agent_frame_capacity` and `agent_output_capacity` on host and VM; the host/VM equality test stays. Mutation (`resources` given the provider text): that test fails, 14 pass 1 fail                                                                                             |
| Low | The pre-send regression waited a fixed 100 ms after the guest's close                                                                                    | The test captures the coordinator's side of the connection through the `net.server.socket` diagnostics channel and releases `recordChild` only once it has closed, which follows the TLS socket's destruction. Passed 5 of 5 runs; with the pre-send check reverted to the untyped error it fails with `paired_guest_unavailable` |
| Low | Tasks 1.4 and 2.4 overstated the verification                                                                                                            | Each now says exactly what ran (the wrapped VM admission-timeout retry case, `intake-server/tests/integration/pg/agents/turn-capacity`'s busy route, only `intake-server/tests/system/process/agents/concurrent-relay-turns` from the process tier) and leaves the rest to CI                                                     |
| Low | The deployment README missed the pre-send disconnect on a subscription route; the proposal's "every route without a relay" dropped the sign-in exception | Both qualified                                                                                                                                                                                                                                                                                                                    |

Shared cause of findings 2, 3 and the Low on the regression: rule 5, a test whose expectation came from the code under test or from timing. The fix applies the rule to every test this PR added: expected guidance is written out where a category's text is the point (`RESOURCES_GUIDANCE`, `PROVIDER_GUIDANCE`, the CLI-stopped text, the two guards), and the equality tests stay only where the requirement is "as a host turn would".

Pre-review impact check:

- Readers of the changed recovery text: `sessionFailure` only; no test elsewhere asserts it (`git grep -n "Resume the session\|can be resumed"` in `intake-server` and `frontend`: the description and the new test).
- Siblings: other own-guidance recoveries (`agent_profile_retired`, `agent_admission_timeout`, `agent_memory_exhausted`, `agent_vm_unavailable`) say "run the step again" and promise no resume; unchanged.
- The `net.server.socket` subscription is per test and removed in `t.after`; it reads sockets, never changes them.
- No persisted state or ordering changed.

## 2026-12-09T13:41+11:00 — PR-A review round 2 (at a33d952a)

Two blocking findings and one Low; all held and were fixed. Both blocking findings repeat round 1's classes: advice the system can't honour (round 1 finding 1) and expectations taken from the code under test (round 1 findings 2 and 3, plan-wide rule 5).

| #   | Finding                                                                                                                                                                                                                                                                                                             | Decision                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `interrupted`'s recovery ("Wait until the process is confirmed stopped before explicitly resuming or starting fresh.") reaches a direct `agent_input_closed` and a VM-wrapped `agent_delivery_failed` or `agent_input_closed`, which settle `failed` and can't resume (`session-runner.ts` settlement; `RESUMABLE`) | The category's recovery now reads "Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one." Settlement is unchanged |
| 2   | The category table and the VM test took their expected guidance from the implementation                                                                                                                                                                                                                             | Fixed by rule, below                                                                                                                                                         |
| Low | `design.md`'s verification said `intake-server/tests/integration/pg/agents/startup-timeouts` covers the requeue on both routes                                                                                                                                                                                      | Now says it drives the wrapped VM error only, and the host's unwrapped timeout is checked for its text only, as task 1.4 does                                                |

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

| #   | Finding                                                                                                                                                                                                                                           | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The untyped VM failure test compared its guidance with another `sessionFailure` result, so `internal` given the provider text passed; no table covered `agent_unknown`, and the raw-text check looked for a string the tested call never received | The test now drives `nativeTurnOutcome` with a policy step that throws an ordinary `Error` carrying a sentinel, rebuilds the failure from the reported outcome and cause as the coordinator does (`retainedCause`), and asserts `agent_unknown` as the retained cause, `CATEGORY_GUIDANCE.internal` and no sentinel in the diagnostic. `agent_unknown` is a VM row of the settlement table, and the all-codes table checks an untyped `Error` and `agent_unknown` against the written text. Mutation (`internal` given the provider text, on a copy restored and confirmed with `cmp`): three tests fail, 14 pass |
| Low | The delta said every other code keeps its guidance, though the shared `interrupted` text changed for worker interruption, cancellation and reap-pending; round 2's notes described the settlement table as covering settlement                    | A new requirement, "Resume advice is offered only where a session can resume", with a scenario for the VM case and one for the shared text (split out because the categories requirement grew past the validator's length limit); the proposal and task map list it. Round 2's paragraph now calls the table a diagnostic assertion over fixture states and names what it leaves out                                                                                                                                                                                                                              |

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

| #   | Finding                                                                                     | Fix                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Neither child-process test checked the JSON event's stack, so a stack-free event would pass | Both assert the event's full field set (`code`, `event`, `message`, `name`, `stack`), its name and code, and a stack with at least one `at` frame, without pinning Node's frames. Dropping the stack from `media-main.ts`'s event now fails both |
| 2   | No escape test used a control below tab, so narrowing the C0 range would pass               | A table of all 65 code points (C0, DEL, C1), each with its `\uXXXX` form written out, checked in the code and the message; their printable neighbours stay raw. Narrowing the range to `\u0009–\u001f` now fails it                              |
| Low | `media-main.ts` read the thrown error twice, once per line                                  | `stopEventLine` takes a built `StopReport`, and `media-main.ts` builds one and passes it to both lines. A unit test with a `code` getter that throws on a second read checks that one report gives both lines with one read                      |

### Pre-review impact check

- Readers of the changed function: `stopEventLine` is called only by `media-main.ts` and the test file (search: `grep -rn stopEventLine` over the repository, three matches); both pass a report now. `ownerFailureLine` and `ownerFailureMessage`, its siblings, already build one report each and are unchanged.
- Moved: the report is built before both writes, so the JSON line and the summary come from one read of the error; the exit code is still set after both writes.
- No state is set or cleared.

## 2026-12-09T13:24+11:00 — PR-E review round 2 (at 58f2b0cf)

One blocking finding and one Low, both held and fixed.

| #   | Finding                                                                                                        | Fix                                                                                                                                                                                                                                                                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The child-process tests required only one stack frame, so a JSON stack trimmed to its first frame still passed | A third child-process test runs the real `media-main.ts` stop path with a test preload (`tests/fixtures/decoder-stop-realpath.ts`) that makes `realpath` reject with a fixed three-frame error. It asserts the whole JSON event, the exact stack included, and the stack-free summary. Trimming the event's stack to one frame in `media-main.ts` now fails it |
| Low | The design said the JSON line escapes terminal controls, but `JSON.stringify` leaves DEL and C1 raw            | The design now says JSON escapes newlines and the other C0 controls, and the summary separately escapes C0, DEL and C1. The JSON event is unchanged                                                                                                                                                                                                            |

### Pre-review impact check

- The preload replaces `fs.promises.realpath` and calls `syncBuiltinESMExports`, so only the spawned child sees it; the test process never imports the fixture. `readDevState` calls `realpath` first, so the child stops before any database or decoder effect.
- Siblings of the corrected sentence: search `grep -n "escape" design.md tasks.md proposal.md` in the change; the task 7 outcome ("control characters in it are escaped") and the testing line refer to the summary only, so they hold.
- No production code changed in this round.
- The fast suite's `failedSpawn` comparison in `child-differential.test.ts` failed again in this round, and also on an untouched `aeda3e6c` checkout; it is the failure #480 fixes, not this change's.

## 2026-12-09T13:40+11:00 — PR-E review round 3 (at cfa68296)

Two blocking findings and one Low, all held and fixed. Rounds 1 to 3 all found the same class: a test that can't tell the required output from a plausible regression (a dropped stack, a narrowed escape range, a trimmed stack, an escaped C1 in the JSON line, a normalized non-error). The shared cause was asserting decoded or partial output, or calling the helpers instead of the stop handler. The rule this PR now follows: every kind of input the summary distinguishes goes through the real `media-main.ts` stop handler, and the test compares the raw standard error bytes with both lines written out by hand, with standard output and the exit status.

| #   | Finding                                                                          | Fix                                                                                                                                                                                                                                                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The process tests parsed the JSON line, so escaping U+0085 in it would pass      | One table of fixture kinds through the real stop handler: an error with a code, one with an errcode only, one with a name only, a multi-frame stack, a message with C0, DEL and C1 characters, a thrown string and a non-string message. The preload rejects `realpath` with the kind `DECODER_STOP_FIXTURE` names; each case asserts the exact standard error, empty standard output and exit status 1 |
| 2   | The non-error summary was tested only through the helpers                        | The thrown-string kind in the same table                                                                                                                                                                                                                                                                                                                                                                |
| Low | A non-string `message` serialized in the JSON line and then threw in the summary | `stopSummary` checks each field's type at runtime and uses `unreadable message` or `unreadable error name`; the JSON event is unchanged. A unit test and the table's non-string-message kind cover it                                                                                                                                                                                                   |

Mutations that now fail: escaping U+0085 in the JSON line (the control-characters kind); normalizing a thrown string to an `Error` in `media-main.ts` (the thrown-string kind); skipping the summary for non-errors (the thrown-string kind); dropping the type check (the unit test and the non-string-message kind).

### Pre-review impact check

- `stopSummary`'s callers: only `media-main.ts` (search `grep -rn stopSummary intake-server/src`). The guard changes only reports with non-string fields, which `stopReport` can pass through from an `Error` whose `message` or `name` isn't a string; `stopReport`'s own `code` and `errcode` checks are unchanged.
- The preload is loaded only by the table's children and throws on an unknown kind, so a typo can't fall back to Node's real `realpath`.
- The two tests with real Node errors (no state path, and a missing path with control characters) stay, as checks that a real filesystem error reaches the same handler.

## 2026-12-09T14:03+11:00 — PR-E post-merge review (at 0417e2dd)

[#486](https://github.com/MitchReyno/InvenTree-Importer/pull/486) merged after round 3 under the stopping rule, so the round-3 fixes had no review. A fresh review of the squash commit `0417e2dd` against the development-tooling bar found one in-bar defect in merged code and two doc corrections.

| # | Severity                                    | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Outcome                                                                                                                               |
| - | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important (in bar: the stop path can crash) | `stopReport` trusts the field types: an `Error` whose own `message` is `undefined` or `null` makes `clip` read `.length` of it and throw, and a truthy non-string `stack` that `JSON.stringify` cannot serialise throws in `stopEventLine`. The `main().catch` handler then rejects unhandled, so Node prints that `TypeError` with its stack and neither line is written. Reached only when code assigns an empty value to an error's message; rare, development only. Round 3 guarded `stopSummary` and tested a numeric message, which `clip` passes through, but not these values | [#488](https://github.com/MitchReyno/InvenTree-Importer/issues/488), Medium, marked with a TODO comment in `stopReport` until its fix |
| 2 | Doc                                         | Round 3's impact check says `stopReport` can pass a non-string `message` through; that holds for a number or object, not for `undefined` or `null`                                                                                                                                                                                                                                                                                                                                                                                                                                    | Corrected by this entry and #488                                                                                                      |
| 3 | Nitpick                                     | The preload's header said every value has fixed fields and a stack; the `string` kind is a thrown string                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Header corrected                                                                                                                      |

Checked and found sound:

- The preload loads only in the spawned children: the fast suite's glob is `tests/*.test.ts`, the only reference is the `--import` in `runDevelopmentDecoder`, and an unset or unknown `DECODER_STOP_FIXTURE` throws before the decoder runs. `readDevState`'s first effect is the `realpath` the preload replaces, and each table case compares the exact standard error, standard output and exit status, so the cases prove the real stop handler's bytes, the stack's absence from the summary and the JSON event's fields.
- The JSON event line is unchanged apart from taking a built report; the summary's label order (code, errcode, name), escapes (C0, DEL, C1) and unknown-reason line match the design, `intake-server/ARCHITECTURE.md` and the tests.
- Not a defect: Unicode format characters such as bidi overrides (U+202E) stay raw in the summary. They are outside the C0, DEL and C1 set the design names and cannot move the cursor or start an escape sequence.

### Open items

[#488](https://github.com/MitchReyno/InvenTree-Importer/issues/488).

## 2026-12-09T14:40+11:00 — PR-A post-merge review (at b9bf8ea8)

[#487](https://github.com/MitchReyno/InvenTree-Importer/pull/487) merged after round 3 under the stopping rule, so its round-3 fixes and its merge of `main` had no review. A fresh review of the squash commit `b9bf8ea8` against the deployed-path bar (wrong category or guidance, advice the settled state can't honour, stored diagnostics, requeue and login-required behaviour, contracts, tests that pass without the behaviour) found one in-bar defect and two doc corrections.

| # | Severity                                       | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Outcome                                                                                                                                                         |
| - | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important (in bar: guidance the operator sees) | The changed resume advice contradicts the session page. `SessionPanel` shows the failure's "What to do" (`agent_process_failed`: "If the session can be resumed, resume it…"; `interrupted`: "…resume the session if it can be resumed, or start a fresh one.") above `SessionChatPanel`, which says every `failed`, `interrupted`, `resume_unavailable` and `waiting_for_login` session "needs a fresh conversation"; the job card says "Interrupted. Start a new attempt to continue." Nothing in the UI says whether the session can resume or that a message resumes an `interrupted` one (`RESUMABLE` and the inbox wake in `session-runner.ts`), so the conditional advice can't be acted on. Reached by a host CLI crash, delivery failure, cancellation or worker restart, and by the same causes on the VM. Rounds 1–3 checked the text against settlement but not against the frontend's copy. The `interrupted` sentence's resume clause predates this PR; PR-A rewrote it and extended it to three more codes | [#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490), High. The fix spans the server text and the frontend copy, so there is no single-site TODO |
| 2 | Doc                                            | `agents/ARCHITECTURE.md` said a claimed connection closed before sending "fails the same way", after a sentence where a subscription route without tools fails with `agent_login_required`; it fails with `agent_vm_unavailable` on every route                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Corrected                                                                                                                                                       |
| 3 | Doc                                            | The memory paragraph pointed to the general cause rule as "(below)"; it is in the paragraph above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Corrected                                                                                                                                                       |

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

| #   | Finding                                                                                                                              | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | The output-after-failure test passed without the CLI writing its frames: the child's SIGTERM ended the fixture first                 | Renamed from "queued refusal" to "output after a refused write". The fixture writes the success and refusal from its SIGTERM handler and logs `results-written` only from the write's callback. The test asserts that log separately from the adapter's result                                                                                                                                                                             |
| 2   | The stop-wins tests built backpressure from a 4 MiB item, which the chat route (4,096 characters, one item a delivery) can't produce | The adapter and process tests use a valid short item. `tests/support/held-write.ts` corks the child's stdin for that one write, which keeps it in the app's write buffer as a CLI that isn't reading would, until the adapter ends the input. The success hook has the CLI close its input before stopping delivery wins. The Codex teardown test does the same with its steer. The state, diagnostic and pending-item assertions are kept |
| 3   | The fresh read of the child's failure was tested only in the helper, not at either adapter's call site                               | New RED test for each adapter: the test holds what `AgentChild.next` reports once the child has failed, fails the child after the poll starts, rejects the poll, then releases the body                                                                                                                                                                                                                                                    |
| 4   | tasks.md and design.md still claimed the queued-refusal order and the real-child in-flight order, and 3.4 claimed the process tier   | Both now describe the output-after-failure order and the held body read. The stub-only order is kept apart from the real-child characterization, the RED labels are corrected, and 3.4 names `sessions.test.ts` locally with the full tier in CI                                                                                                                                                                                           |
| Low | `undefined` meant success in `turnError`, so a body that threw `undefined` succeeded                                                 | `turnError` returns a tagged `TurnResult`. A table test records `undefined` from the body, and an adapter test has `onStarted` reject with `undefined`, on both adapters                                                                                                                                                                                                                                                                   |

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
  - `rg -n "'(stop-wins|steer-refused-in-teardown|refused-write-then-results|output-after-refused-write|oversize-on-release)'" intake-server` matches the fixture, `session-effort.test.ts` and `src/agents/session/sessions.functional.test.ts` (stop-wins only).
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

| #   | Finding                                                                                                                                                                                                                            | Fix                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | A Codex steer refused before the completion was documented "as today", but when the body reads the closed input first, main gives `agent_input_closed` (host `failed`) and HEAD gives `agent_delivery_failed` (host `interrupted`) | The plan intends `agent_delivery_failed` (decision below). design.md now states the old and new codes and states for that order, on both adapters, in the refused-write fact, row 4 and "Accepted". The spec delta has a new scenario, "A refused write the turn reads first". The design no longer says "as today" for that order                                                                    |
| 2   | Row 8's promotion of a refused write was not tested through the Claude adapter                                                                                                                                                     | New characterization test: the real child's write is refused (`refusedWrite` confirmed), the CLI is then SIGKILLed on the app's SIGTERM with a rising out-of-memory count, and the result is `agent_memory_exhausted` with the child's `agent_input_closed` recorded first                                                                                                                            |
| 3   | Task 3.5's switched expectations can't pass with fixtures that act only on SIGTERM or never exit                                                                                                                                   | `output-after-refused-write` writes its frames on a release the test writes once the refusal is confirmed (`onRefusedWrite`), or on SIGTERM, whichever comes first. `stop-wins` exits 0 on a release written once the refusal is confirmed. Both adapter tests and the process test write those releases. On the default path the results are unchanged. 3.5 stays unticked, and its text now says so |
| Low | Codex labelled a start reply without a `turn` as `body`, and one with `{ turn: {} }` as `provider`                                                                                                                                 | The whole start-reply validation sits inside the `provider` boundary; the start-reply test adds the `no-turn` reply                                                                                                                                                                                                                                                                                   |

### Decision for finding 1

The plan intends `agent_delivery_failed` for a refused write in every order, because the design's row 4 names Codex before its success explicitly:

> \| 4 | `child` `agent_input_closed`, with `refusedWrite` set (Claude before BI-031 PR-D, including a write that rejected after stopping won; Codex before its success) or a `refusal` fact whose wait expired with the CLI still running (Claude after BI-031 PR-D) | `agent_delivery_failed`, … |

The first-wins rule puts the child's `agent_input_closed` in the latch when the body reads it first, and row 4 maps that record, with `refusedWrite`, to `agent_delivery_failed`. The design's reasons for the stop-wins change apply to this order unchanged:

> The CLI refused the same operator write in both orderings. Which promise settled first is timing, not a different failure, and preserving it would need one more fact recorded only to reproduce a race.

The spec delta's requirement says the same for Claude: "a refused write SHALL be `agent_delivery_failed` unless it waits for the CLI's exit". So the code stays as it is. The drift was the "as today" claim, which held only when the delivery loop handled the refusal first.

### "As today" sweep

Every claim in the PR-B parts of the design, the tasks and the spec delta that a result is unchanged. Each is checked against origin/main's adapters with only the observation calls added, in every order the tests force.

| Claim                                                                                            | Forced orders and tests                                                                                         | On main                        | Holds                                                          |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------- |
| The provider's failure first wins (spec "The provider's error comes first")                      | provider failure, then a held read rejected; both adapters                                                      | same                           | yes                                                            |
| The pump only queues notifications; a completion before the start reply can't mask it            | completed, failed and error notifications before a refused start, one without a turn ID, and one without a turn | same                           | yes                                                            |
| A clean exit without a result is `agent_result_missing`                                          | held read rejected after the body threw; both adapters                                                          | same                           | yes                                                            |
| The delivery failing first while a success is buffered is `agent_delivery_failed`, `interrupted` | the read fails while the CLI's success is unread; both adapters                                                 | same                           | yes                                                            |
| After a success, a later refusal frame is `agent_tool_refused`                                   | refusal after success, no delivery failure                                                                      | same                           | yes                                                            |
| After a success, the drain still records the exit and later failures                             | non-zero exit after the success: Claude `agent_process_failed` (new test)                                       | same                           | yes                                                            |
| Codex records nothing after a success                                                            | non-zero exit after the completion (new test); a read failing during teardown                                   | same                           | yes                                                            |
| A Codex steer refused during teardown after the success is a successful turn                     | steer held, refused at `endInput`                                                                               | same                           | yes                                                            |
| A refused write before a success is `agent_delivery_failed`                                      | (a) the delivery handles it first, with the body's read held (new test, both adapters)                          | `agent_delivery_failed`        | yes                                                            |
|                                                                                                  | (b) the body reads the closed input first: output-after-refused-write (Claude), steer refused (Codex)           | `agent_input_closed`           | **no: now recorded as a change**                               |
| A Claude write refused after stopping won                                                        | stop-wins: adapter and process tier                                                                             | `agent_input_closed`, `failed` | already recorded as a change                                   |
| Row 8: a write the dying CLI refused is memory exhaustion                                        | refused write, then a memory kill (new test)                                                                    | same                           | yes                                                            |
| Row 8: an inbox poll failure keeps its delivery failure                                          | the existing `oom-on-delivery` test                                                                             | same                           | yes                                                            |
| Cancellation during a delivery failure settles as cancelled                                      | external abort, then the read rejected; both adapters                                                           | same                           | yes                                                            |
| A child failure before or during a read is the child's                                           | stub-child and held-body tests                                                                                  | `agent_delivery_failed`        | already recorded as a change (spec "An earlier child failure") |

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
  - `rg -n "'(stop-wins|output-after-refused-write|input-closed|success-then-crash|refused-write-then-oom|steer-refused)'" intake-server` matches only the fixture, `session-effort.test.ts` and `src/agents/session/sessions.functional.test.ts`.
  - `rg -n "release-(exit|results|crash)" intake-server` matches only those files. `release-exit` was already used by the `no-result` mode, which the new `stop-wins` trigger doesn't touch.
- **What moved.** Neither fixture waits for SIGTERM alone any more:
  - `output-after-refused-write` writes on whichever of the confirmed-refusal release and SIGTERM comes first;
  - `stop-wins` exits cleanly on its release.
- **Where state is set and cleared.** The new releases are files in the test's own directory, written once per test.
- **Production settlement.** Unchanged in this round: the start-reply change moves only a source tag, and the code is `agent_protocol_invalid` either way. The VM smoke from 02bbf5b7 still covers the runtime behaviour.

## 2026-12-09T17:26+11:00 — PR-B review round 3 (at 271bc044)

Three blocking findings, none in production code. All held against the tests and the spec. Under the review-loop stopping rule this is the last round before the PR.

| # | Finding                                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                                                       |
| - | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The Codex post-success crash test passed even if the app signalled the CLI before its scripted exit                 | The test now holds the inbox read, so Codex's teardown waits. It releases the crash, waits on the real CLI process's `exit`, then releases the read. It asserts the exit was code 3 with no signal and the turn succeeded. The Claude case is a separate test (the drain reads `agent_process_failed`)                                                                                                    |
| 2 | The refused-write memory test relied on the fixture SIGKILLing itself on SIGTERM before the app's 250 ms escalation | The test now plays the kernel: a wrapper on `AgentChild`'s event handler SIGKILLs the CLI in the same step in which the child records `agent_input_closed`, before any timer runs. The fixture only logs SIGTERM. The refusal, out-of-memory sample (2 reads) and `agent_memory_exhausted` assertions are kept                                                                                            |
| 3 | The spec's late-inbox-failure scenario applied to Codex too, where main already succeeds in that order              | Restricted to Claude, after the turn has read the success. A re-read of the whole file found two more scenarios with the same gap, now tightened to what the turn has read: "The provider's error comes first" and "An authentication result before a refused write and a memory kill". In both, a result the CLI wrote but the turn hadn't read is lost when the child fails, on main and on this change |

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

| # | Severity                                                   | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Outcome                                                                                                                                     |
| - | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Minor (a test that depends on timing; outside PR-B's code) | The refused-write memory test still depends on a 250 ms window. Round 3 said the wrapper kills the CLI "before any timer runs". It does, but the same step that records `agent_input_closed` arms the app's 250 ms `SIGKILL` escalation. If the test process doesn't reach the CLI's `exit` within 250 ms, the escalation fires first and sets `killSent`, so `needsOomSample` skips the count and the turn ends `agent_delivery_failed`. A busy-wait after the wrapper's kill confirmed it: 200 ms passes, 300 ms fails. The production path has the same race: a guest whose Node process stalls for 250 ms after a write hits a CLI the kernel killed for memory loses the memory cause. Both need a rare stall | [#514](https://github.com/MitchReyno/InvenTree-Importer/issues/514), Medium, linked to #391 and #421, with `TODO(#514)` in `needsOomSample` |
| 2 | Doc                                                        | BI-031's task 5 (its PR-D) still described the adapter's `failDelivery` and `memoryKillOr`. It didn't say that PR-B merged first, so PR-D must add the `refusal` fact, map the expired wait in row 4 and do task 3.5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Task 5 now says so                                                                                                                          |
| 3 | Doc                                                        | #420 cited `failDelivery`, the Codex `turnSignal.throwIfAborted()` and the adapter `catch` by line. Its behaviour is unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | A comment on #420 names the new sites                                                                                                       |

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

Built on `refactor/bi-032-name-agent-failure-causes-codec` from `main` at `9b5dc710`. BI-029 PR-C (`feat/bi-029-capture-agent-raw-output-vm`) has not merged and has no branch, so the codec has no trailer frame type; BI-029 adds it to the codec, as the order table prefers.

Task 4 departures and findings:

- **More hops run through their real code than the plan's bindings.** The supervisor's reading runs through `isolatedToolTurnAt` with a fake worker socket, the guest's final frame and probe answer through `serveGuestTurn` on a paired TLS connection, and the coordinator's readings through `startSessionBridge`. Only the tool worker's encoder, which runs in its entrypoint, is a binding (`encodeWorkerFailure`), so task 5 rebinds one line.
- **A synthetic turn's final frame never carries a provider error.** The synthetic branch of `serveGuestTurn` passes `nativeTurnOutcome` no `onProviderError`, so a provider error on its error is dropped before `finalFrame`. Not in the design's table; the characterization pins it per profile, and the codec keeps it.
- **An unknown outcome is not a turn end at either reader.** The supervisor refuses it as a request (`tool_worker_refused`); the coordinator treats a `failure` it doesn't list as another message, refuses it, and keeps the slot (`ResearchReapPendingError`). Pinned.
- **Task 4.3.** With `finalFrame`'s cause dropped on a copy (restored from `/tmp` and confirmed with `cmp`), the guest final-frame test fails at its first case with a cause ("a login failure with a wrapped cause"); 4 pass, 1 fail.

Task 5 departures and decisions:

- **`worker-outcome.ts` is folded into `turn-end.ts`.** `workerFailure` keeps its signature there. `workerOutcomeError` is gone, since the supervisor now reads `done` through the codec too, so `turn-end.worker-outcome.test.ts` gains a three-line local `workerOutcomeError` over `readWorkerFrame` and `turnEndError`; its assertions are unchanged.
- **Drop reasons.** `not_accepted` (the envelope carries no such field for the outcome), `no_provider` (a provider error on a route with no provider), `not_an_object` and `unregistered`. An unlisted provider error kind is normalized to `unknown` and not reported, as the design says.
- **The probe envelope accepts no fields in this PR.** Today's guests send none; a `provider_error` or `cause` on a probe answer naming a known outcome is dropped and logged with hop `probe`, so a newer guest's detail reaching this coordinator is visible. Any other key is ignored without a log. PR-D gives the envelope its fields.
- **`probeTerminal` returns the answer frame**, not its `terminalOutcome`, so the probe reader sees the whole answer; the two removal checks compare `terminalOutcome` with `worker_removed` as before. A removal proof is not a turn end and stays outside the codec.
- **A synthetic turn's end drops its provider error in `serveGuestTurn`**, keeping the behaviour task 4 pinned.
- **The final-frame reader runs where the `failure` checks were**, and its `done` result is acted on where `msg.done` was checked, so the coordinator's message order is unchanged.
- **Error options.** `turnEndError` passes `providerError` and `cause` only when present, where the old readers passed `undefined` values. No reader checks for the keys.
- **Tests.** RED: `turn-end.codec.test.ts` failed to load before `turn-end.ts` existed (1 test, 1 failure). GREEN: it, task 4's tests with only the `workerFailure` import rebound, and the migrated `shared-vm-native-outcome` tests pass.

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

| Mutation                                                           | Fails                                                    |
| ------------------------------------------------------------------ | -------------------------------------------------------- |
| Worker call site sends only the failure's outcome                  | worker frame test (1 of 8)                               |
| Worker success sends an extra `cause`                              | worker frame test (1 of 8)                               |
| Worker never ends the socket                                       | worker frame test, by its 20 s timeout                   |
| Supervisor reads with `'claude'`                                   | Codex test (1 of 8)                                      |
| Coordinator reads the final frame with `'claude'`                  | Codex test (1 of 8)                                      |
| Codec reader checks every provider error as Claude's               | codec provider test (1 of 12)                            |
| Replay sends the journaled outcome with a cause                    | replay test (1 of 8)                                     |
| No-op reporter at the supervisor, the final read or the probe read | drop-event test (1 of 8, each)                           |
| A kept cause is also reported                                      | drop-event test (1 of 8)                                 |
| The worker takes a login by its code                               | codec parity test and worker frame test (2 of 20)        |
| The final frame sends an empty cause                               | codec envelope test and guest final-frame test (2 of 20) |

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

| Hop end                | Owner                                                   | Order                                                                                   | Test                                                                                         |
| ---------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Worker frame, sender   | `runToolWorker` → `serveWorkerTurn` (`worker-turn.ts`)  | relay requests; send the end (none for a pending reap); `socket.end()`; `proxy.close()` | the two tool-worker tests: bytes, end of stream and the recorded order, for every sent row   |
| Worker frame, receiver | `isolatedToolTurnAt` (`tool-client.ts`)                 | read until a turn end; rebuild it; `socket.destroy()`                                   | `supervisorReads`: every received row, and the worker side sees the close                    |
| Final frame, sender    | `serveGuestTurn` (`guest-turn.ts`)                      | journal the turn (or find it journaled); send the final frame; `socket.end()`           | `guestEnds` (both profiles, every sent row) and the replay test: one frame, then a clean end |
| Final frame, receiver  | the bridge's `driver` turn loop (`coordinator.ts`)      | read until a turn end; settle; `socket.destroy()` in `finally`                          | `coordinatorReadsFinal`: every received row, and the guest side sees the close               |
| Probe answer, sender   | `serveGuestTurn`'s probe branch                         | send the journaled outcome; `socket.end()`                                              | `guestEnds`' probe: one frame, then a clean end                                              |
| Probe answer, receiver | `probeTerminal` and the driver's lost-connection branch | send the probe; read one answer; `claimed.destroy()` in `finally`; settle               | `coordinatorReadsProbe`: every answer, and the prober sees the close                         |

The removal receipt (`worker_removed`, `requireReap`) is not a turn end and stays outside the codec; its own tests are unchanged.

RED evidence. Each mutation was applied to a copy-backed source file, `shared-vm-turn-end.test.ts` (and the codec tests for E1) run, and the file restored from the backup and confirmed identical with `cmp`:

| Mutation                                                        | Fails                                         |
| --------------------------------------------------------------- | --------------------------------------------- |
| A1 guest leaves out `socket.end()` after the final frame        | guest final-frame test, replay test           |
| A2 guest sends a second frame after the final frame             | guest final-frame test, replay test           |
| A3 probe leaves out `socket.end()`                              | guest final-frame and probe test              |
| A4 probe sends a second answer                                  | guest final-frame and probe test              |
| B1 worker closes its proxy before the awaited turn              | both tool-worker tests                        |
| B2 worker leaves out `socket.end()`                             | both tool-worker tests                        |
| B3 worker sends a second done frame                             | both tool-worker tests                        |
| C1 supervisor leaves the worker connection open                 | supervisor, Codex and drop-event tests        |
| C2 coordinator leaves the guest connection open                 | coordinator final, Codex and drop-event tests |
| C3 probe reader leaves the prober open                          | coordinator probe and drop-event tests        |
| D1 coordinator strips only a Codex failed turn's provider error | Codex test                                    |
| E1 worker returns a bare resume first                           | tool-worker frame test, codec order test      |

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

| Mutation                                                                                          | Fails                                                                             |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| F1 senders keep `provider_error` only for a provider error with a result (Claude's failed result) | Codex sender test, worker frame test, guest final-frame test, codec envelope test |
| F2 `runToolWorker` leaves its listener open                                                       | listener test                                                                     |
| F3 `runToolWorker` doesn't abort the turn when the connection closes                              | cancellation test (by its 20 s timeout)                                           |

Pre-review impact check:

- No source file changed in this round; only tests and docs. The mutations above were run against the unchanged sources.
- Readers of the docs' claims: `git grep -n "turnEndOf\|workerEnd\|workerFailure\|withDetail"` under `intake-server/src` gives `turn-end.ts` (the definitions), `native-outcome.ts` (`turnEndOf`) and `worker-turn.ts` (`workerFailure`), as the docs now say.
- Frames on the wire: unchanged; no sender changed.

## 2026-12-09T18:05+11:00 — PR-C second merge of main

\#529 conflicted with `main` again after #511, #515, #518 and #520 landed. Merged `origin/main` at `9cc220e0`. The only conflict was this file; both sides are kept, with the PR-B post-merge review section before the PR-C sections. The merge is not reviewed.

\#511 removed the guest management listener: `managementServer` and `credential-http.ts`, its ports 14315 and 14317, `INTAKE_OPERATOR_ORIGIN` and the operator key at `/run/operator/key`. Search over every file this PR changes (`git diff --name-only origin/main...HEAD`), after the merge: `git grep -n -E "managementServer|credential-http|management listener|management server|1431[57]|INTAKE_OPERATOR_ORIGIN|/run/operator|operator key|operator_key"`. No matches. `providerProxy`'s callers after the merge are `catalog-main.ts`, `credential-main.ts` (now `() => providerProxy('codex')`), `guest-main.ts` and `tool-worker.ts`; none passes options, so each keeps port 14316 and `/run/egress`.

## 2026-12-09T18:27+11:00 — PR-C post-merge review (at fc48c0fa)

[#529](https://github.com/MitchReyno/InvenTree-Importer/pull/529) merged after round 3 under the stopping rule, so three parts had no review: the round-3 fixes (`6b52d367`), the first merge of `main` (`f7ecdeaf`, which moved #510's manifest check into `worker-turn.ts`) and the second (`0f54c6fb`, which brought in #511). A fresh review of the squash commit `fc48c0fa` against the deployed-path bar found no changed frame, close order, cleanup order or proxy default, and no drop event that can carry a value or fire on a normal turn. It found stale fixture citations and plan pointers, all fixed here, so nothing goes in the known-issue tracker.

| # | Severity                | Finding                                                                                                                                                                                                                                                                                                                                                                       | Outcome                                                                                                                                                                                                                                                                                                                                                                         |
| - | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Doc (fixture citations) | Both test files cite each fixture's sender by line. The first merge brought in PR-B (#512) and #510, which moved those lines, so every `session-adapters.ts` citation pointed at the wrong code, as did `native-turn.ts:46` and `:90`, `child.ts:337`, `child-lifecycle.ts:531` and `guest-turn.ts:153`. The fixtures still match their senders; only the pointers were stale | Re-pointed to the lines at `fc48c0fa`: the Claude failed result `session-adapters.ts:289–296`, its sign-in failure `:255–262` (throw at `:260–262`), its tool refusal `:279`, the unavailable resume `:354`, the Codex policy refusal `:606` and the Codex turn error `:684–705`; `native-turn.ts:62` and `:104`, `child.ts:343`, `child-lifecycle.ts:532`, `guest-turn.ts:151` |
| 2 | Nitpick                 | In the codec's provider table, the Claude-kind-on-a-Codex-turn row was injected but its own comment didn't say so                                                                                                                                                                                                                                                             | Labelled injected                                                                                                                                                                                                                                                                                                                                                               |
| 3 | Doc (other plans)       | BI-029's task 4 still listed `tool-worker.ts` and `worker-outcome.ts`, and `bi-034-catch-version-skew-early` placed the tool worker's manifest check at `tool-worker.ts:28-39` and `:30`. The check now runs in `workerTurn` (`worker-turn.ts`) through `sessionManifest`, and `worker-outcome.ts` is gone                                                                    | Both plans now name `worker-turn.ts` and the codec                                                                                                                                                                                                                                                                                                                              |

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

| State                                                        | Does a message resume it                                                                     | What the operator does otherwise                                                                                                |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `interrupted`                                                | Yes                                                                                          | Start a fresh session (`start-fresh-eligibility.ts` admits it)                                                                  |
| `failed`                                                     | No                                                                                           | Start a fresh session                                                                                                           |
| `resume_unavailable`                                         | No                                                                                           | Start a fresh session                                                                                                           |
| `waiting_for_login`                                          | No; nothing moves it on                                                                      | Sign in again, then start a fresh session                                                                                       |
| `cancelled`                                                  | No (Processing never revives a cancelled, superseded or replaced attempt, `setSessionState`) | Start a fresh session                                                                                                           |
| `waiting_input`, `finished`                                  | Yes                                                                                          | —                                                                                                                               |
| `running`, `cancelling` with a failure (an unconfirmed reap) | No; the slot is held                                                                         | Wait: the held-capacity check releases the slot once the reap is confirmed and interrupts the session (`interruptSessionState`) |

Where each code whose guidance mentioned resuming settles (turn settlement in `runSessionTurn`):

| Code                                                                    | Host                                                                                 | VM (`agent_turn_failed` with the code as its cause)                                             |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `agent_process_failed`, `agent_delivery_failed`                         | `interrupted`                                                                        | `failed`                                                                                        |
| `agent_input_closed`                                                    | `failed`                                                                             | `failed`                                                                                        |
| `agent_cancelled` (the turn aborted because its attempt left `running`) | `interrupted`, or `cancelled` when the attempt was cancelled, superseded or replaced | the same: the runner checks the abort before the error; a guest-reported cause settles `failed` |
| `agent_worker_interrupted` (shutdown, start sweep, released slot)       | `interrupted` (or `cancelled`)                                                       | the same                                                                                        |
| `agent_reap_pending`                                                    | stays `running` with its slot, then `interrupted` or `cancelled` once released       | the same                                                                                        |

So one code settles in several states, and a session can change state after its failure is stored while that failure stays current: a reap-pending failure and the later interruption share a turn, and the second insert is dropped (`ON CONFLICT DO NOTHING`); an interrupted session can be queued again or cancelled. Text stored once can't be right in each without a condition.

### Decision

The failure summary read (`latestSessionFailures`, `agents/failures.ts`) already joins the session for its current turn; it now passes the session's state to `recoveryFor` (`failure-model.ts`), which gives an `interrupted`-category failure the advice for that state and leaves every other category's stored advice as stored. The stored `interrupted` recovery is "Wait until the process is confirmed stopped. The session then shows how to continue it.", true in any state, and `agent_process_failed` keeps only its own summary. Codes, categories, contracts and the retained diagnostic are unchanged; a failure stored with the conditional wording reads with the new advice. Other categories don't mention resuming and keep their text.

The delta spec's "Resume advice is offered only where a session can resume" now states this rule in place of the conditional wording, and a new requirement, "The session page says what continues a stopped session", covers the page and the job card. The design's remap bullet, the task 1 outcome and map, and the proposal's requirement list follow; `agents/ARCHITECTURE.md` and `frontend/ARCHITECTURE.md` describe the read and the page copy.

Considered and not taken: choosing the text at retention from the settled state, which goes stale when the session later changes state (above); and dropping server advice for the panel's line, which would leave the Agents page and drawers, which show the help without the panel, with no advice.

### Wording, before and after

| Where                                                                      | Before                                                                                                                                     | After                                                                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Server, `interrupted` category (stored)                                    | Wait until the process is confirmed stopped. Then resume the session if it can be resumed, or start a fresh one.                           | Wait until the process is confirmed stopped. The session then shows how to continue it.                                          |
| Server, `agent_process_failed` recovery                                    | If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing. | (the category's)                                                                                                                 |
| Server, read for `interrupted`                                             | (stored text)                                                                                                                              | Send the session a message to continue it, or start a fresh session.                                                             |
| Server, read for `failed`                                                  | (stored text)                                                                                                                              | This session can't continue. Start a fresh session.                                                                              |
| Server, read for `resume_unavailable`                                      | (stored text)                                                                                                                              | This session can't be resumed. Start a fresh session.                                                                            |
| Server, read for `waiting_for_login`                                       | (stored text)                                                                                                                              | Sign the agent in again, then start a fresh session.                                                                             |
| Server, read for `cancelled`                                               | (stored text)                                                                                                                              | This session was cancelled, so it won't continue. Start a fresh session to run the step again.                                   |
| Server, read for `queued`, `waiting_for_capacity`                          | (stored text)                                                                                                                              | The session is queued to continue.                                                                                               |
| Server, read for `waiting_input`, `finished`                               | (stored text)                                                                                                                              | Send the session a message to continue it.                                                                                       |
| Server, read for `running`, `cancelling`                                   | (stored text)                                                                                                                              | the stored text                                                                                                                  |
| `SessionChatPanel`, `interrupted`                                          | This session needs a fresh conversation. History and queued messages will be kept.                                                         | This session was interrupted. Send a message to continue it, or start a fresh session. History and queued messages will be kept. |
| `SessionChatPanel`, `failed`                                               | (same as above)                                                                                                                            | This session stopped with an error and can't continue. Start a fresh session to go on. History and queued messages will be kept. |
| `SessionChatPanel`, `resume_unavailable`                                   | (same as above)                                                                                                                            | This session can't be resumed. Start a fresh session to go on. History and queued messages will be kept.                         |
| `SessionChatPanel`, `waiting_for_login`                                    | (same as above)                                                                                                                            | Sign the agent in again, then start a fresh session to go on. History and queued messages will be kept.                          |
| `ProcessingJobCard`, interrupted attempt of an `interrupted` session       | Interrupted. Start a new attempt to continue.                                                                                              | Interrupted. Send the session a message to continue it, or start fresh.                                                          |
| `ProcessingJobCard`, interrupted attempt of a `resume_unavailable` session | Interrupted. Start a new attempt to continue.                                                                                              | Interrupted and can't be resumed. Start fresh to continue.                                                                       |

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
- `intake-server/src/agents/session-failures.integration.test.ts`: a host and a VM CLI crash run through `runSessionTurn` and read through `/agent-sessions` and the session history; a stored failure with the old wording read in four states; the retained diagnostic unchanged.
- `SessionChatPanel.test.tsx`, `ProcessingJobCard.test.tsx`: every session state's line against hand-written copy, and the same rule.

The Processing fixture page (`frontend/tests/fixtures/processing.html`) takes `?images=interrupted` (a host CLI crash, settled `interrupted`) or `?images=vm-crash` (the same crash on a VM, settled `failed`), so both states can be shown without an agent; in both, the Images session has an answered question it hadn't read. The default page is unchanged.

No test compares the server's text with the frontend's directly: that would need one package to import the other's source (the frontend resolves `#/` through Vite, the server through `package.json` imports). Instead both test files keep the same hand-written rule table, citing each other, so a text that offers resuming where the runner can't, or misses a fresh session where one is needed, fails on its own side.

## 2026-12-09T17:37+11:00 — Pills and unread answers follow the same rule ([#490](https://github.com/MitchReyno/InvenTree-Importer/issues/490))

The first pass left two more places that contradicted what a session state allows; both are the same class as the advice: page copy written for "stopped means failed".

### An unread answer's note

`processing/answered-line.ts` said "‹step› will read it when it resumes" for every session that wasn't running, including ones that never run again. Start fresh keeps the job's lineage and its inbox cursor (`replaceSession`, `processing/session-replacement.ts`; `src/processing/session-replacement.integration.test.ts` checks the pending item survives), so the fresh session reads what the old one didn't.

| Session state                                                                  | Before                              | After                                       |
| ------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------- |
| `running`                                                                      | waiting for ‹step› to read it       | (unchanged)                                 |
| `interrupted`, `waiting_input`, `finished`, `queued`, `waiting_for_capacity`   | ‹step› will read it when it resumes | (unchanged)                                 |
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

| Surface                                     | State                               | Current attempt                                  | Paused                                                  | Archived                                            | Group membership                                                  | Login          | Cancellation    |
| ------------------------------------------- | ----------------------------------- | ------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------- | -------------- | --------------- |
| Failure summary (list, history)             | `recoveryFor`; unit table, PG crash | PG Start fresh                                   | PG pause then wake                                      | PG archive                                          | per attempt; the page's send reason covers a held or departed lot | unit table     | PG cancel       |
| Failure details                             | same function                       | PG Start fresh                                   | PG pause                                                | PG archive                                          | as above                                                          | unit           | PG cancel       |
| Chat panel line and composer (page, drawer) | `NEXT_STEP` table test              | replaced test per state; Start fresh then reopen | paused tests                                            | archived test                                       | existing `sessionSendReason` tests                                | table test     | table test      |
| Send confirmation                           | per-state test                      | composer closed                                  | paused tests per state                                  | sends and drawer retry refused by the page's reason | n/a                                                               | per-state test | composer closed |
| Job card reason and pill                    | card table                          | always current                                   | card paused test                                        | card archived test                                  | n/a                                                               | `STATE_REASON` | existing test   |
| Page and drawer headers                     | header table                        | Replaced row                                     | pill uses `workState` with no paused context, as before | n/a                                                 | n/a                                                               | header row     | Cancelled row   |
| Lot table, step summary, counts             | surfaces test                       | n/a (current job only)                           | existing paused tests                                   | n/a                                                 | n/a                                                               | existing       | existing        |
| Group lot pills                             | surfaces test                       | n/a                                              | `workPill` paused context                               | n/a                                                 | held and departed test                                            | n/a            | n/a             |
| Session rows                                | session state, as before            | row is the newest attempt                        | existing                                                | n/a                                                 | n/a                                                               | existing       | existing        |
| Unread-answer note                          | per-state table                     | the job's current session                        | paused rows                                             | archived rows                                       | n/a                                                               | table row      | table rows      |

Missed pairs found by the pass and fixed: the page header for a replaced attempt (read Queued), the confirmation for `waiting_input`, `finished` and `queued` in a paused batch, and the unread-answer note in a paused or archived batch.

### Pre-review impact check

- **Readers of changed code.** `recoveryFor` is read by `latestSessionFailures` (session list via `sessions.ts`, history via `tools/history.ts`) and `readSessionFailure` (the details route). `workPill` is read by the job card, both headers (now via `attemptPill`), `SessionRowItem` and `LotStatusPill`. `lotStatus` is read by `listedLots` and `groupLots`; the snapshot builder sets `sessionState` itself. `lotStepWord` is read by `LotTable`. `chatConfirmation` is read only by the panel.
- **Siblings, by search.** `git grep -n -E "workState\(|workPill\(|lotStatus\(|recoveryFor\(|'interrupted'" -- frontend/src intake-server/src`, tests and fixtures left out. `lot-steps.ts` (two sites) and `source.ts` counts now go through `sessionAwareState`; `SessionRowItem`, `AgentSessionTable`, `AgentLine` and `workSummary` read the session's own state, which already gives Failed for `resume_unavailable`; `EarlierAttempts` prefers the session state the same way; `ActivityPopover` and the masthead segments read the server's counts (#528, out of scope); `NEEDS_RECOVERY`, `ENDED`, `FAILED_SESSION_STATES`, `RECOVERABLE` and the card's cancellable list are groupings, unchanged.
- **What moved.** Nothing changed order in a request or a turn: the facts are read in the same statement as the failure, and the frontend derives during render.
- **Set and cleared.** No state was added. The pause row, the archive flag and `current_attempt_id` are set and cleared by their owners; every read derives from them. A page's facts come from two reads (Processing and history) that refresh on the same live hints, so after Start fresh the page can show the previous read for one refresh; the composer's existing `pageSendReason` has the same window.

### Tests and RED

New and changed tests, all with hand-written expectations: `contracts/tests/session-continuation.test.ts`; `intake-server/src/agents/session-failures.policy.test.ts` (stored strings restored, paused, archived and replaced advice); `intake-server/src/agents/session-failures.integration.test.ts` (crash then pause, wake and queue; archive; Start fresh; reap then recovery; cancel); `SessionChatPanel.test.tsx` (paused, archived, replaced per state); `SessionPage.test.tsx` (Start fresh, then reopening the old attempt); `InterruptedSessionSurfaces.test.tsx` (the exact pair on every surface); `ProcessingJobCard.test.tsx`, `answered-line.test.ts`, `SessionPageHeader.test.tsx` and `source.test.ts`.

On origin/main fc48c0fa they fail: frontend 47 of 146, intake unit 4 advice tests (`recoveryFor` absent), PG 8 of 12, all on advice assertions, and the contracts test can't load the module. On 9d1eef32, the surfaces test fails the `resume_unavailable` pair in the lot table, counts and group pills.

### Left open

- The sweep that re-wakes a crashing session is [#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527) (High), and the masthead's count of an interrupted job as failed is [#528](https://github.com/MitchReyno/InvenTree-Importer/issues/528) (Low). Neither is changed here.

## 2026-12-10T01:29+11:00 — #490 redesign: the server works out the continuation

Round 2 found five more cases of round 1's class: advice worked out from part of the facts. Each surface, and the server's failure reads, held only some of what the gates read, so each round found a gate the shared rule missed: a cancellation committed before the worker's sweep, a lot back in the queue, a group lot Match holds or that has left, and a Start fresh that Match refuses. The loop was not converging, so the design changed: the server alone decides, and every read carries the result as an additive `continuation` field. `design.md` ("The server works out how a session continues") has the field and the rule table.

### The rule table

| Facts                                                                                    | Action     | Steps first                                      | Also                                                                                  |
| ---------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| No session state                                                                         | `none`     | none                                             |                                                                                       |
| The viewing job holds a newer attempt                                                    | `replaced` | none                                             |                                                                                       |
| The job is back in the queue (`current_attempt_id` null), or the attempt is `superseded` | `history`  | none                                             |                                                                                       |
| Attempt committed `cancelled`, session not `running` or `cancelling`                     | `fresh`    | Resume archived batch                            | `stopped: cancelled`                                                                  |
| `waiting_input`, `finished`, `interrupted`                                               | `message`  | Resume the batch's agents, Resume archived batch | a held or departed group lot: `lot` with a peer to message, or `none` when no lot can |
| `queued`, `waiting_for_capacity`                                                         | `queued`   | Resume the batch's agents, Resume archived batch |                                                                                       |
| `running`, `cancelling`                                                                  | `running`  | none                                             | the failure's recovery says to wait until the process is confirmed stopped            |
| `failed`, `resume_unavailable`, `cancelled`                                              | `fresh`    | Resume archived batch                            | `stopped`, and `fresh_refusal` when Start fresh is refused for another reason         |
| `waiting_for_login`                                                                      | `fresh`    | Resume archived batch, sign in                   | `stopped: waiting_for_login`                                                          |

### The generator's fact space

`intake-server/src/agents/session/session-continuation.integration.test.ts` draws each case from a fixed seed (`CONTINUATION_SEED`, default 490) and prints the seed and case on failure.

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

| Gate                                                     | Predicate                                                                                                          | File                                              | Runner caller                                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The inbox takes a send naming the session                | `inboxRefusal` (extracted)                                                                                         | `intake-server/src/agents/tools/inbox.ts`         | `appendSessionInbox`                                                                                                                                                                  |
| A group lot's items are delivered                        | `memberBlock` (extracted), `memberRunnable`, `deliveryLineages`                                                    | `agents/session/group-turn.ts`, `lot-delivery.ts` | `deliveryLineages` (runner's claim and delivery, `handlers.ts` read cursor), `turnOwed`, `groupPendingInbox`, `groupNeedsWake`, `retainHeldLotWaits`, the runner's `runnableLineages` |
| An idle session wakes with no message                    | `resumeOwed` (extracted: `pendingSessionInbox` or `groupNeedsWake`, then `turnOwed`)                               | `agents/session/lot-delivery.ts`                  | `queueSessionResume`                                                                                                                                                                  |
| A queued resume's claim goes back to idle without a turn | `resumeWithdrawn` (extracted, with `withdrawnOnly` moved beside it)                                                | `agents/session/lot-delivery.ts`                  | `runSessionTurn`'s claim                                                                                                                                                              |
| The queued scan takes the attempt                        | `attemptNotHeld`                                                                                                   | `processing/match/held.ts`                        | `session-execution.ts` queued scan, `slots.ts`                                                                                                                                        |
| A one-lot claim runs                                     | `claimGate` (extracted, with the pin check passed in: `claimPinnedIdentity` for the runner, `lookAtPin` for reads) | `agents/session/claim-gate.ts`                    | `runSessionTurn`'s claim                                                                                                                                                              |
| A group lot's claim                                      | `memberClaim` (extracted), `lookAtPin`                                                                             | `agents/session/group-turn.ts`                    | `claimGroupLots`                                                                                                                                                                      |

Each extraction moved code without changing it; the runner calls the extracted function where the inline code was, in the same order and the same transaction. Proven by the runner's own PG files run unchanged (results below).

### The generator

`src/agents/session/session-continuation.integration.test.ts` was rewritten. Each case settles its session through the runner (`runSessionTurn` with a scripted driver: a failure code, an open question, an inbox submission during the turn, or a clean end), then reaches the rest through routes: Start fresh, cancellation, pause, archive, Match checks, the Capture observation edit for a sealed pin. It reads every surface's continuation, then observes, independently of the returned action:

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

| # | Finding                                                                                                                          | Class        | Evidence                                                                                                                                                                                                                                                                                                                                            |
| - | -------------------------------------------------------------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A queued group's unread answer says a Resume reads it, though a Capture edit took the lot out of delivery                        | Pre-existing | `main`'s note promises the same: "Research will read it when it resumes" (`frontend/src/processing/answered-line.ts:59` on `origin/main`), and the runner delivers the same way on both. The branch's `queuedGroup` keeps only the claim's waits, so its "reads it once you resume the batch's agents" is the same promise. Draft known issue 1.    |
| 2 | A retained `shared-vm-agent/2` session reads as resumable by message, but its claim fails it                                     | Pre-existing | On `main` the send confirms "Queued. The session resumes to answer." (`SessionChatPanel.tsx:131`), and the claim settles it `failed` with `agent_profile_retired` (`session-runner.ts:1039–1061`), the same as the branch. Draft known issue 2.                                                                                                     |
| 3 | The failure details read gives the anchor lot's advice while the history gives the viewing lot's, and reads outside one snapshot | Introduced   | `main`'s details read returns the stored diagnostic (`failures.ts:109–127` on `origin/main`), the same as its history, so they agree. Projecting the recovery per view, and reading the gates in a plain `BEGIN`, are this branch's. Fixed.                                                                                                         |
| 4 | A new tab on an old server shows "Interrupted. Start a new attempt to continue." on the step card                                | Pre-existing | `main` shows the same text on every interrupted card (`ProcessingJobCard.tsx:25,91` on `origin/main`), and on an older server the branch's card falls back to it. The branch's spec and architecture claimed no advice is shown without the field; those claims are narrowed to the session page, the drawer and answer notes. Draft known issue 3. |
| 5 | The seeded test can't tell an autonomous wake from one its own probe caused, and doesn't check Start fresh for `none`            | Introduced   | The generator is this branch's. Fixed.                                                                                                                                                                                                                                                                                                              |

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

- [#542](https://github.com/MitchReyno/InvenTree-Importer/issues/542) (Medium): a queued group's unread answer note promises Resume reads it, though a Capture edit took its lot out of delivery. `TODO(#542)` marks the generator's exclusion and the peer-turn regression in `src/agents/session-continuation-groups.integration.test.ts`.
- [#543](https://github.com/MitchReyno/InvenTree-Importer/issues/543) (Medium): a retained `shared-vm-agent/2` session reads as continuing by message, but its claim fails it. Fixed by `bi-069-remove-retired-processing-paths`, which removes the profile.
- [#544](https://github.com/MitchReyno/InvenTree-Importer/issues/544) (Medium): on a server without continuations, an interrupted step card says to start a new attempt. Marked in the code at the card's fallback in `ProcessingJobCard.tsx`.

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

## 2026-12-24T03:10+11:00 — A provider error's kind describes its turn ([#1131](https://github.com/MitchReyno/InvenTree-Importer/issues/1131))

- **Revises PR-A's decision, and task 1.2.2's guard, that a turn with a provider error stays `provider_network`.** That decision settled which of two facts wins, the provider error or a cause beside it, and that part stands. It gave the turn the network advice only because the category had no other text. The [design](design.md#categories-let-a-vm-cause-describe-its-turn-and-five-remaps) and the delta say what replaces it.
- **No new category.** PR-A rejected new ones because an older build refuses a stored failure that uses them, and read levels remove fields, not values. Each kind goes to an existing category, so the category is approximate for some, such as `tool_policy` for a provider's own policy refusal. The summary and recovery are exact, and only debug mode shows the category.

## 2026-12-24T07:40:02+11:00 — BI-077 retired the synthetic VM route

- [`bi-077-move-agent-profiles-to-stage-inputs`](../2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) synced its specs first. Synthetic sessions run only on the host, so the scenario "No relay for a route without tools or a subscription" in this change's `processing-agent-sessions` delta contradicts the main spec's "Synthetic sessions run only on the host". Drop it before this delta syncs. The overlap check can't catch this, because the two are different requirements.

## 2026-12-24T07:52+11:00 — An interrupted VM turn keeps its cause ([#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441), [#442](https://github.com/MitchReyno/InvenTree-Importer/issues/442), [#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443), [#424](https://github.com/MitchReyno/InvenTree-Importer/issues/424), [#554](https://github.com/MitchReyno/InvenTree-Importer/issues/554))

- **Departs from the accepted limit on failed VM inbox reads.** The design left them to the journal probe. They now have a versioned reply, so the guest's adapter arbitrates them, and the design and delta say so.
- **A failed VM delivery settles `interrupted`.** The guest can only end the turn as `agent_turn_failed`, which would settle `failed` and lose the resume that the probe path gave. The coordinator raises `agent_delivery_failed` instead, only for a turn whose failed read it reported itself.
- **No new failure code, category or contract field.** Every cause uses a registered code, so no read level or migration is needed.
- **A cause can't change a retry.** The runner requeues on the cause `agent_admission_timeout`. Neither the frame mapping nor the refusal table contains it, and a refusal code outside the list reads as `unclassified`.
- **#554 needed no change to settlement.** The turn was seen on 2026-12-10, before the keeper wrote a removal record for each run. Its only proof was the tool supervisor's receipt, which needs a claim the guest writes when it runs its command, so a guest cancelled first could never be confirmed. `guest-turn.cancelled.test.ts` reproduces that without a record, and shows the record confirms the same turn.
- **Where PR-D meets this.** PR-D's journal detail isn't written or read here. Once a probe answer carries a cause, `turnInbox`'s `endError` in `turn-faults.ts` already treats a recovered `agent_delivery_failed` as the live one.
- **Open limit.** Until PR-D, a turn that ended for its failed inbox read and then lost its connection before the final frame recovers as `agent_turn_failed` without a cause, and settles `failed`.

### Impact and adversarial pass

- **Readers of a frame error.** Search: `grep -rln "frames.ts" intake-server/src` and `grep -rnE "runner_disconnected|invalid_runner_frame|runner_frame_limit" intake-server`. Only `bridge/catalog-service.ts` told frame errors apart, and it now does so by type. The trailer, status, command and tool proxy readers catch any error alike.
- **Readers of the two outer errors.** `failureCauseCode` decides a requeue only on `agent_admission_timeout`, which no cause here can be. `agent_process_failed` and `agent_delivery_failed` keep the settlement they had.
- **Tried between the calls of a turn:** a cancel, a disconnect, bytes that aren't a frame, a frame no turn takes, a reply over the limit and a failed inbox read, then a cancel or disconnect after that failure, with and without a removal record and with an older guest. `shared-vm-fault-sequence.functional.test.ts` generates these.
- **Tried on a refusal:** a peer that has stopped reading, a closed connection, a code outside the list, a probe that takes only its first answer, and a coordinator that never asked.
- **Found and fixed:** a refused probe would have been taken as a journal probe's first answer, so it counts as none. A guest reported the abort it raised instead of the frame that caused it. An unreadable sealed input had no code of its own.

### Review round 1 (at 092a0f26)

- **Fixed:** no test drove a guest's refusal of a turn through the coordinator, or showed that a refused probe is no answer. `shared-vm-fault-sequence.functional.test.ts` now does both. Its count of provider runs is kept by attempt, so a late start can't count against the next one.
- **Fixed:** the archived BI-078 proposal quoted the #441 marker, which the closing reference check reads as open work.
- **Accepted:** the session list's headline is the innermost cause, so an unconfirmed disconnect reads as the VM connection not being available. The category, summary and advice still say the process isn't confirmed stopped.
- **Impact of the fixes:** tests and docs only; no production line moved.

### Review round 2 (at 67302d7a)

- **Nothing blocking.** Four small findings, three fixed.
- **Fixed:** a connection lost part-way through a frame was stored as `agent_truncated_frame`, whose text says the provider's reply was cut off. It is stored as `agent_vm_unavailable`, as any lost connection is, which departs from #442's suggestion. The log keeps the exact code.
- **Fixed:** `diagnostics.md` said a frame the turn refuses for its contents is `invalid_runner_frame`; only an unknown kind is. The sequence test waits for the guest's close instead of a fixed time.
- **Accepted:** a turn whose inbox read failed and whose worker then can't be confirmed gone stores no cause. It needs two faults, and `vm_inbox_read_failed` names the attempt.
- **Impact of the fixes:** `FRAME_FAILURES` is read by `frameFailure` and the refusal table, and both follow the one row. `agent_truncated_frame` from a CLI's own output is unchanged.

### Review round 3 (at 3ee569a0)

- **Nothing blocking, and nothing to fix.**
- **Accepted:** `invalid_runner_frame` is stored as `agent_protocol_invalid`, whose text blames the provider's reply. No registered code names a protocol fault between the app and the VM, and it needs mismatched builds or a guest bug.

### First full CI run (at 6ad560ec)

- **Two functional tests held the old behaviour.** `stale-slots` read a probe sent to a real guest, which now offers `turn_faults` and is asked. `shared-vm-raw-output` matched a socket error's message, which is now the cause of `runner_disconnected`. Neither is a defect in the change. Search: `grep -rnE "Object.keys\(probe|realGuest\(|reset by peer" intake-server/src`.
- **`guest-turn.test.ts` passed its time budget.** The new cases compile a second input schema, so the refusals and the cancelled turn have files of their own, on a shared `tests/support/guest-pipe.ts`.

### Round 4 and the second full CI run (at b1b56594)

- **The round found nothing blocking.** Accepted, Low: `guest-pipe.ts` repeats the small command fixture of `guest-turn.test.ts`, so that file stays as `main` has it.
- **The written-lines rule failed at 66.2%.** The first run hadn't measured the unit level, as its job had failed. The coordinator's small decisions ran only in functional tests, so they moved to `turn-faults.ts` with unit tests: what to ask, the refusal of a turn or probe, the inbox reads and the settled interruption's log. Behaviour is unchanged, and the coordinator keeps one call for each. The rule now reads 82.8%.
- **Impact check.** `coordinator.ts` is the only caller of each. The probe's refusal is still thrown inside the loop's own `try`, so the next relay is asked. `faultPeers` is read once per turn, after the greeting that sets it, and nothing clears it.

## 2026-12-27T14:59+11:00 — PR-D rewritten small ([#1180](https://github.com/MitchReyno/InvenTree-Importer/issues/1180))

- **Decided by Mitch:** replace the draft in #576 with a small version on today's `main`. #576 was 287 commits behind, and its 28 review rounds were mostly about optional writes racing the outcome, the report and recovery reads.
- **What changed in the design:** the record is written after the outcome line instead of before it, with no rename, and no reader waits for it. A probe reads the run's removal record first, so after a removal the files it reads are final.
- **What that gives up:** a removal or crash in the few milliseconds after the outcome loses the detail, never the outcome.
- **The record is the final frame itself,** so the codec's existing reader checks it, and a Codex tool refusal keeps what it refused too.
- **Task 6.6's known issue is [#531](https://github.com/MitchReyno/InvenTree-Importer/issues/531),** filed for the earlier draft and still open. The guest's probe answer and the coordinator's reading of it are each tested with the real code for the same fields. Dropping a real VM guest's connection between the outcome and the report is still untested, and the PR says so.

### Impact check

- **Readers of the changed codec:** `readProbeAnswer` has one caller, the coordinator's journal probe. `probeAnswer` has one, the guest's. `readFinalFrame` keeps `final` as its default hop, so its other callers don't change. Search: `grep -rn "readProbeAnswer\|probeAnswer\|readFinalFrame" intake-server/src intake-server/tests`.
- **What a recovered cause now reaches:** the same `endError` and `turnError` path as a live final frame, so an admission timeout is requeued and a failed inbox read interrupts, as they do live. This closes the open limit recorded on 2026-12-24.
- **Readers of the session directory:** the smoke's journal check matches only names ending in the turn number, and one test helper listed every file of an attempt, so it now skips the record. Search: `grep -rn "readdir\|peer-sessions" intake-server/src intake-server/tests tooling/deployment`.
- **Order:** the outcome line, the record, the final frame, then the raw-output trailer. The connection closing during the record's write doesn't stop it.

### 2026-12-27T15:25+11:00 — Review round 1 (at 378615b9) and the smoke run

- **Nothing blocking.** Four small findings, all introduced here and all fixed: `diagnostics.md` still said a probe answer accepts no fields, #531 wasn't linked, `design.md` named a removed bullet, and no test pinned the record being written before the report.
- **The order is now pinned.** The replay test reads the record as soon as the first report arrives, and fails when the write moves after the report.
- **Smoke default mode passed** on `bench-agent-m1-local` with Mitch's go-ahead, on a runner image with this change: one Claude and one Codex key turn. The two subscription cases are skipped in that mode. Its turns all succeed, so it shows no regression rather than a recovered cause.
- **Impact of the fixes:** a test and docs only.

## 2026-12-27 — A session that keeps crashing fails ([#527](https://github.com/MitchReyno/InvenTree-Importer/issues/527))

- **Smaller than draft #822.** That draft kept the session `interrupted` and taught each reader about the limit. Settling it `failed` reuses what a failed session already does, so no contract, page or sweep query changes. The draft's other fixes (lock order of a wake, delivery receipts, group standing) are not carried over.
- **Reproduced first.** With the limit switched off, one unread message ran all seven turns the test allows. With it on, three.
- **Reach.** A host CLI that crashes, a failed delivery on either route, and a VM turn the coordinator stopped for what its guest sent. A CLI crash the VM guest reports already failed the session on its first turn. A lost VM worker also woke the session without a limit, and still does.
- **Left open:** [#1466](https://github.com/MitchReyno/InvenTree-Importer/issues/1466) (Low, pre-existing), a turn that brings its worker down, the app's or its own on the VM.
- **Migration number.** Written as `0099` and renumbered `0101` as `main` was merged, since #1434 took `0099` and #1462 took `0100` first.

### Review round 1 (Codex, `90ae3c208`)

- **Fixed, blocking:** the deployment guide didn't say to refresh the coordinator role's grants for the new column. An installed role without the grant would have every full settlement refused. The guide now says so, as it does for `startup_timeouts`. Development setup refreshes grants itself (`dev/setup.ts`), and the new tests settle through the restricted runner role.
- **Fixed:** the spec, the design and the PR said unread items go to the replacement. A chat message the session was given doesn't. All three now follow the existing requirement.
- **Impact of the fixes:** documentation only. Searched the change and the PR for "unread" and "replacement".

### Review round 2 (Codex, `2e40945ee`)

- **Nothing blocking.**
- **Fixed:** the requirement read as if every CLI crash left the session `interrupted`, and as if a requeue cleared the count. It now covers only crashes that settle `interrupted`, and says a requeue keeps the count, as the design's table does.

### First full CI run (at `b5712281c`)

- **The header's unit test failed.** `active-sessions.service.test.ts` builds `agent_session` rows by hand, without the new column. Only the settlement and failure unit tests had been run locally. It has the column now, and the whole unit suite ran before the next push. Search for others: `grep -rn "startup_timeouts"`.

### Review round 3 (Codex, `053f0ae89`)

- **Fixed, blocking:** a VM turn whose worker was gone with no recorded outcome counted as a crash. A relay that drops and recovers gives the same answer, so three drops in a row would have failed a healthy session. The coordinator now throws `VmWorkerLost` when only a lost connection explains it, and settlement leaves the count.
- **Fixed:** the unit case used an error shape the coordinator never makes. It now uses the coordinator's two shapes, and the turn-end test pins which one a dropped connection gives.
- **Rule for both kinds of worker:** a loss that every session on the worker shares isn't counted. Sites, by `grep -rn "agent_process_failed\|agent_delivery_failed" intake-server/src/agents`: the host adapters and failed deliveries count; the journal probe's removal counts unless the connection was lost; the cancelled probe is stopped already.
- **Impact of the fix:** `VmWorkerLost` is a `NativeSessionError` with the same code, so what is stored and shown doesn't change. `stoppedTurnFailure` replaces `stoppedTurnInterruption`, which had one caller. The sequence test gained the lost worker as an event.

### Review round 4 (Codex, `e9932bd58`)

- **Fixed, blocking, the same class as round 3:** the guest's tool worker can go first, and its supervisor then refuses the turn as `worker_unconfirmed` on an open connection. That still counted.
- **The rule is now the other way round.** Rounds 3 and 4 each found a loss that hadn't been excluded, so nothing is excluded by name any more. A removed worker counts only when a named cause other than a lost connection explains it. A route nobody thought of is not counted.
- **Tested as a rule.** The fault sequence test checks it for every fault it injects through the real guest, with the lost tool worker added, and the unit table for every kind of refusal it lists. The new cases fail on the code of round 4.
- **What that leaves:** a turn that removes its own VM worker without a named cause is resumed without a limit (#1466).

### Review round 5 (Codex, `b20b68d43`)

- **Nothing blocking.**
- **Fixed:** the requirement said losing a VM worker never counts. It now says a named cause makes it count, with a scenario.

### Full CI run (at `2a1c4be81`)

- **One functional test failed, not from this change:** the web process in `access/start.functional.test.ts` exited at startup. It passes locally on the same commit. Filed as [#1491](https://github.com/MitchReyno/InvenTree-Importer/issues/1491) (Low, pre-existing), since the helper drops the reason.

### Impact and adversarial pass

- **Readers of the state.** Searched `'interrupted'` and `'failed'` in the server and the frontend. The three sweep queries, `RESUMABLE` and `WOKEN` leave `failed` out; `BY_STATE` gives it `fresh`; the header, Attention and the Agents list already count it.
- **A startup timeout wrapped in a crash** settles `interrupted` once its retries are spent, which cleared the timeouts and let the loop go on. It counts as a crash.
- **Order.** The count is read under the settlement's session lock and written in the same transaction. A settlement the fence refuses changes nothing before it is replayed. A stale settlement returns before the count.
- **A cancel or a replacement during the third crash** still settles `cancelled`, since `setSessionState` puts it before the state asked for.
- **A withdrawn wake** clears the startup timeouts at the claim but not this count: no turn ran, so nothing shows the crash is over.

## 2026-12-27T19:44+11:00 — Closeout and final open items

- **Delivered:** the five planned PRs, #1467 for #527, and the fixes for #490, #1131 and the interrupted-turn causes. #1180 and #527 are closed.
- **Sync order:** BI-032 synced before BI-034, which hasn't started. BI-034's version of "A turn without a free VM connection goes back to the queue" now builds on this change's text. The other active changes that touch the two capabilities add or change different requirements.
- **Dropped before the sync:** the scenario "No relay for a route without tools or a subscription", since BI-077 retired the synthetic VM route.

**Known issues still open, all pre-existing:**

- \#420: a Codex turn loses its completed output when its CLI refuses a message.
- \#422: a journal outcome line whose `fsync` failed can still be read as complete.
- \#423: `agent_request_refused` reads as a provider failure for local Codex requests.
- \#531: recovering a cause over a real guest's dropped connection is untested.
- \#1466: a session whose turn brings down its worker is resumed without a limit.
- \#1491: a web process that exits at startup fails a functional test without saying why.
