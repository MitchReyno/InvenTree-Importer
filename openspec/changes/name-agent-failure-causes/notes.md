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

- Task 1, "the memory test is unchanged": did not hold (finding 4); fixed. PG tiers `pg/startup-timeouts`, `pg/turn-capacity`, `pg/session-failures` and the process `sessions` tests: none asserts a category for the five remapped codes (search: `agent_output_capacity|agent_frame_capacity|agent_process_failed|agent_input_closed|agent_delivery_failed` and `provider_network` under `intake-server/tests` and `frontend/src`); holds. Frontend fixtures use `provider_network` only with `agent_turn_failed`; "frontend tests run unchanged" holds. The RED for the five remaps and the VM causes holds against `failure-model.ts:12–46, 204–215`.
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
| Low | The real-VM lost-report entry (then #420) named `tests/support/fake-vm-guest.ts`, which answers probes with `worker_removed` | The entry and the plan now name the inline peer in `tests/process/shared-vm-terminal.test.ts` |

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
- **One more test than the plan lists.** `pg/session-failures` gains a read of a diagnostic stored before a remap (`agent_frame_capacity` in `provider_network`), through the details endpoint and the session list, for the scenario "A failure stored before the change". The fast test only shows such a record still validates.
- **The admission-timeout guard is host-only in the guard test.** A wrapped `agent_admission_timeout` is covered by the per-cause test, which compares every wrapped cause with the same code on a host; the runner stores the VM case under its own code once retries are spent, which `pg/startup-timeouts` covers.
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
| Low | Tasks 1.4 and 2.4 overstated the verification | Each now says exactly what ran (the wrapped VM admission-timeout retry case, `pg/turn-capacity`'s busy route, only `process/concurrent-relay-turns` from the process tier) and leaves the rest to CI |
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
| Low | `design.md`'s verification said `pg/startup-timeouts` covers the requeue on both routes | Now says it drives the wrapped VM error only, and the host's unwrapped timeout is checked for its text only, as task 1.4 does |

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
  - `rg -n "'(stop-wins|steer-refused-in-teardown|refused-write-then-results|output-after-refused-write|oversize-on-release)'" intake-server` matches the fixture, `session-effort.test.ts` and `tests/process/sessions.test.ts` (stop-wins only).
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
  - `rg -n "'(stop-wins|output-after-refused-write|input-closed|success-then-crash|refused-write-then-oom|steer-refused)'" intake-server` matches only the fixture, `session-effort.test.ts` and `tests/process/sessions.test.ts`.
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

## 2026-12-09T18:36+11:00 — PR-D implementation (task 6)

Built on `fix/name-agent-failure-causes-journal` from `main` at `fc48c0fa`, which has PR-A, PR-B, PR-C and PR-E. BI-029 PR-C has not merged, so the codec has no raw-output trailer and task 6.2.4's trailer cases don't apply yet; BI-029 PR-C adds them with its trailer.

Departures and decisions:

- **The outcome list moved into the codec.** `TURN_OUTCOMES`, `REFUSAL_OUTCOMES`, `refusalOutcome` and `TurnOutcome` moved from `journal.ts` to `turn-end.ts`, since the journal now imports the codec's journal envelope and the codec imported the list from the journal. Nothing outside the two files imported them.
- **`journalTurn` neither writes nor reads a detail record.** The design said it writes none; reading none as well keeps a re-sent command through it from logging a dropped provider error it has no route to check against. Its string result and the journal bytes are unchanged, so the deployment scripts call it as before.
- **A record-level problem is a drop of field `detail`.** `turn_end_field_dropped` keeps its shape: on hop `journal`, field `detail` names the whole record, with reason `oversized`, `malformed`, `other_command` or `unreadable`; a field the record carries but the envelope refuses is logged as on the other hops. `journal_detail_unavailable` names the failed publication step: `oversized`, `create`, `write`, `sync`, `close`, `rename` or `directory_sync`.
- **The guest reads its journal as a receiver.** `recordedEnd` checks a recorded provider error against the turn's own route (`manifest.agent.provider`) and keeps only a registered cause, so a probe answer or replayed final frame never carries a cause the first report sent unregistered. The coordinator would have dropped it either way.
- **The live final frame is unchanged.** `journalTurnEnd` returns the end the turn produced, so the first report keeps its fields even when the record couldn't be published.
- **The PG requeue tests decode with the coordinator's functions.** The probe test passes `{ terminalOutcome, cause }` through `readProbeAnswer` and `turnEndError`, the calls the coordinator's probe branch makes, rather than an already-built error. The replay test does the same with `readFinalFrame`, which task 4 pins, for the frame the fast test shows the guest replays.

RED evidence, at `fc48c0fa` with only the tests changed:

- Journal unit tests and codec tests: fail to load (`journalTurnEnd`, `MAX_JOURNAL_DETAIL_BYTES`, `journalDetail` absent), 1 of 1 each.
- `shared-vm-turn-end`: 5 of 13 fail: the guest's probe answer and replayed frame carry the outcome alone, and the coordinator drops a probe answer's cause.
- `process/shared-vm-terminal` and `pg/startup-timeouts`: 4 of 17 fail: the cause-only, provider-error-only and combined probe answers store a generic failed turn, and the probed admission timeout fails the session instead of requeuing it. The outcome-only probe and the replayed final frame pass, as characterizations.

GREEN: the same files, 42 of 42 fast and 17 of 17 PG and process.

Open items:

- #531 (Medium): journal detail recovery after a dropped connection is tested only against the process tier's inline guest peer, not a real paired guest (task 6.6, the design's deferred limit).

Mutation evidence (each applied to a copy-backed source, the named test run, the source restored from the backup and confirmed with `cmp`):

| Mutation | Fails |
| --- | --- |
| The abort is checked after the detail write | journal tests, 1 of 16 (the abort during the detail write) |
| The detail is published after the outcome line | journal tests, 3 of 16 |
| The record's digest is not checked | journal tests, 1 of 16 (another command's record) |
| The coordinator reads the probe answer without the route's provider | `shared-vm-turn-end`, 1 of 13 |

## 2026-12-10T09:10+11:00 — PR-D: the journal must load without a loader

The first VM run (at `815fd829`) found a regression this PR had introduced: `journal-recovery.sh` failed on the candidate image. The deployment scripts load `journal.ts` with plain Node, whose type stripping refuses TypeScript parameter properties, and `journal.ts` had come to import the codec, whose imports reach `failure-model.ts`'s `NativeSessionError` constructor. The smoke passed, since the guest runs under `tsx`.

- **Fix.** `journal.ts` imports only types from the codec again, and keeps the outcome list as before PR-D. `journalTurnEnd` and `recordedEnd` take the codec's journal rules as an `envelope` option (`journalEnvelope(provider)` in `turn-end.ts`, which the guest passes); without one an entry is written and read with its outcome alone, which is what `journalTurn` uses. The earlier "outcome list moved into the codec" decision is withdrawn.
- **Regression test.** `shared-vm-journal` runs `journalTurn` in a plain `node` child, as the scripts do, against an entry with a detail record. It fails at `815fd829` with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` and passes after the fix.
- **A test support reader.** `tests/support/guest-turn.ts` took every session file starting with the attempt ID as the journal; with a detail record beside it, it found two and returned none, failing `process/shared-vm-synthetic-failure`. It now takes the name without an extension. Search for other readers of the session directory: `git grep -n readdir -- intake-server/src/agents tooling/deployment` finds only `codex-login.ts` (its own directory), and `tool-turn.sh` reads the exact entry name; neither applies.
- **`guest-restart.sh`.** The candidate step needs the codec's envelope, so it registers `tsx` (which the runner image has for its guest) and loads `turn-end.ts` only in the candidate's branch; the previous image's read stays plain `journalTurn`.

VM runs at `7f301757` on `bench-agent-m1-local`, the `controlled-provider` runner built from it, forwarding off, under the shared VM lock:

- `smoke.sh` default mode: exit 0; the sealed Claude and Codex sessions and the synthetic session worker pass; no `turn_end_field_dropped` or `journal_detail_unavailable` event. The output goes on the PR.
- `journal-recovery.sh`, unchanged, inside the VM against the candidate and the previous image (`codec-controlled-fd99270a`, whose `journal.ts` is `main`'s): both pass.
- `guest-restart.sh` stops and starts its VM, which would restart the personal VM's services, so it was not run there. Its three image steps (candidate writes, previous image reads through `journalTurn`, candidate reads back the cause) ran on the VM without the reboot and passed. The full script needs a dedicated qualification VM; task 6.4 stays open until it has run.
- The personal `bench-*` containers' names, states and start times were the same before and after; both test images were removed from the VM.

## 2026-12-10T14:02+11:00 — PR-D review round 1 (at 27c701f0)

The round reviewed `27c701f0` and found five blocking findings and one below the bar.

### Findings and fixes

1. **A replacement probe could miss an outcome the original guest was still committing (High).** Publishing the detail record puts a write, two syncs and a rename between the abort check and the outcome line, so a ready replacement peer could read a digest-only entry and leave the slot for reconciliation moments before the original guest completed it. **Fixed.** The probe now reads through `awaitRecordedEnd` (`journal.ts`), which tells a complete entry, an incomplete one (a proper prefix of this command's complete entry) and another command's entry apart. It refuses a conflict at once and rereads an incomplete entry every 100 ms until it completes, for at most 12 s (`PROBE_ENTRY_WAIT_MS`, `guest-turn.ts`), or until the coordinator closes the connection at its 45 s budget (`JOURNAL_PROBE_MS`). It never writes and never runs the turn, so it can't hold the slot past the existing budget. The design gains a paragraph on the wait (a plan change).
2. **A detail read could lose an already validated outcome (Important).** A rejected `close()` in `finally` replaced both the read and its fallback, so the guest sent no answer. `stat()` then `readFile()` also didn't bound a file that grew. **Fixed.** `boundedRecord` reads at most `MAX_JOURNAL_DETAIL_BYTES + 1` bytes into a buffer, closes the handle with its rejection caught, and treats a failed read or close as `unreadable`: the outcome alone, with the `journal` drop event.
3. **The crash regressions bypassed the detail reader (Important).** **Fixed.** The post-detail stop and partial-outcome tests now recover through the probe's and the replay's own reads with the Claude envelope, and assert that neither opens the published record while the entry is incomplete.
4. **Fixtures that their route can't produce, and no Codex probe through the coordinator (Important).** **Fixed.** The process tier's memory-kill row runs on the tool route (`shared-vm-agent/3`, with the tool supervisor's greeting), since only tool workers read the cgroup count (`native-turn.ts:72–74`). The combined row is labelled injected, with the cause-only and provider-error-only rows as its produced controls. The PG admission-timeout probe and replay rows run on a native `shared-vm-agent/1` Claude subscription session. `coordinatorReadsProbe` takes a provider, and the Codex test drives a Codex probe answer through the coordinator on both routes. Every row of the coordinator's probe table, and each touched process and PG row, now names its sender.
5. **The docs overpromised the fallback and lacked the state table (Important).** **Fixed.** `agents/ARCHITECTURE.md` and the deployment README now say that after a failed directory sync recovery uses whatever is at the final name, so a record the removal couldn't delete gives its cause; that a refused field is dropped on its own; that the probe budget is 45 s, its guest's start included; and that an older coordinator's probe settles from the outcome alone while its replay keeps the detail. `design.md` gains the state table for the temporary record, the published record and the entry.

Below the bar: real-VM qualification stays open, as tasks 6.4 and #531 already track.

### The guest-restart run

Running `tooling/deployment/tests/guest-restart.sh` was held at Mitch's request from round 1 to round 3, since another agent was doing similar work. Mitch lifted the hold after round 3 for the qualification VM `bench-agent-m1`, and ran it there himself; "PR-D review round 3" gives the result.

### Pre-review impact check

- **Readers of the changed state and code.** `git grep -n -E "recordedEnd|recordedOutcome|awaitRecordedEnd|journalTurnEnd|journalTurn\b|boundedRecord|\.detail\b" -- intake-server/src tooling intake-server/tests/support`: the guest's probe (now `awaitRecordedEnd`) and turn (`journalTurnEnd`, whose `EEXIST` path reads through `recordedEnd`), `journalTurn` (through `recordedOutcome`, whose complete-entry rule is unchanged) and `guest-restart.sh`'s candidate step. `journal-recovery.sh` calls `journalTurn`, unchanged.
- **Siblings.** The replay path (`journalEntry`'s `EEXIST` branch) still refuses an incomplete entry at once rather than waiting. It is reached only by a redelivery of the same command; `git grep -n -E "redeliver|resend|re-sent" -- intake-server/src/agents` finds no sender of one, so it is left as it was. The removal probe (`requireReap`) already waits on its own receipt for 12 s and is unchanged.
- **What moved.** The record is still opened only after the entry is complete; `awaitRecordedEnd` reads the entry before the record on every pass, so a published record beside an incomplete entry is never opened.
- **Set and clear across turns.** The probe wait is per connection: it ends with the connection's close, so a coordinator that gave up leaves no guest reading. The record is still set only before the outcome line and removed only inside publication, so once an entry is complete its record no longer changes, apart from a crash bringing back a removed name, which the docs now describe.

### Adversarial pass

The guest's journal calls in a turn: create the entry (`wx`), write and sync the digest, sync the directory, run the turn, check the abort, create, write, sync and close the temporary record, rename it, sync the directory (and on failure remove and sync again), append and sync the outcome line. The reads: the probe (entry, then record once complete) and a replay (entry, then record once complete).

| Gap | Disconnect | Restart | Second peer | Test |
| --- | --- | --- | --- | --- |
| After the create, during the digest | the turn is aborted; the entry stays a prefix | the same | a probe waits, then requires reconciliation | abandoned entry: empty and part of the digest |
| While the turn runs | aborted before the outcome; reconciliation | the same | a probe that sees the turn finish within the wait reads it | the turn completes within the wait |
| After the abort check, during publication | publication continues and completes the entry | a digest-only entry, perhaps with a temporary or published record | a probe waits and reads the completed entry with its detail | hold-and-release (journal and real guest); abandoned entry with a record |
| After the rename, before the outcome | — | a published record beside an incomplete entry | neither read opens the record | the stop after the detail, with the envelope |
| During the outcome append | — | a partial line | the probe waits, then requires reconciliation; the replay refuses | partial outcome, with the envelope |
| After the append, before its sync | — | the line may survive (#422) | both read it with its detail | unsynced outcome |
| During the probe's wait | the coordinator closes the connection; the guest stops waiting | the probe guest is gone; the coordinator gets no answer | — | the abandoned probe through the real guest; the signal test |

No gap needed a code change beyond finding 1's.

### RED and mutation evidence

Each mutation was applied to a copy-backed source, the named tests run, and the source restored from the backup and confirmed with `cmp`.

| Mutation | Fails |
| --- | --- |
| The probe refuses an incomplete entry at once (finding 1) | journal tests: the held-publication probe and the abandoned entry |
| The guest's probe gives up at once (finding 1) | `shared-vm-turn-end`: the probe that waits for its original guest |
| The guest's probe ignores the connection's close | `shared-vm-turn-end`: the abandoned probe (it ran for 12 s) |
| A failed close propagates (finding 2) | journal tests: the close failure |
| The whole record is read (finding 2) | journal tests: the read bound |
| `recordedEnd` reads the record before the entry (finding 3) | journal tests: 4, including the stop after the detail and the partial outcome, which passed this mutation before the fix |
| The probe reads the record before the entry | journal tests: 7 |
| The coordinator reads every probe answer as Claude's (finding 4) | `shared-vm-turn-end`: the Codex test |

### Checks on the fixes

Run on the working tree that became the round's fix commit: the focused fast files (`shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`), 52 of 52; `pnpm test:intake`, 292, 114 and 1269, all passing; `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm format:check`, remark on the changed Markdown and `openspec validate --strict`, all passing. The six PG and process files (`shared-vm-terminal`, `stage-profile-vm`, `shared-vm-policy`, `stale-slots`, `shared-vm-synthetic-failure`, `pg/startup-timeouts`), each under `timeout 900`: 64 of 64.

### VM runs at 8041160e

The probe's read changed, so the smoke and `journal-recovery.sh` ran again on `bench-agent-m1-local`, the `controlled-provider` runner built from `8041160e`, forwarding off, under the shared VM lock. `guest-restart.sh` did not run, in any form, as it is held.

- `smoke.sh` default mode: exit 0, with no `turn_end_field_dropped` or `journal_detail_unavailable` event. The output goes on the PR.
- `journal-recovery.sh`, unchanged, against the candidate and the previous image (`codec-controlled-fd99270a`): both pass.
- The personal `bench-*` services kept their start times. A personal tool worker that had started 12 s before the run ended during it, as a turn's worker does; the run started none of them. Both test images were removed from the VM.

## 2026-12-10T15:10+11:00 — PR-D review round 2 (at 7133eacd)

The round found four blocking findings. Findings 1 and 3 repeat round-1 classes (event ordering around the journal commit, and fixtures a route can't produce), so this round names the rule for each and sweeps for it rather than fixing the reported case alone.

### Finding 1: the relay's teardown killed the journal writer mid-commit (High)

**What happens.** On the tool route the supervisor is the journal writer (`tool-turn.sh`: "Only the paired supervisor owns the journal"). When the relay's connection closes, `stopGuest` (`relay.mjs:533–546`) force-removes the supervisor container at once (`docker rm -f bench-tool-<run>-peer`), and the VM-side launcher's `cleanup` then removes the rest. The round-1 order put the record's write, file sync, rename and directory sync between the abort check and the outcome line. A disconnect in that window killed the writer, left a digest-only entry, and the coordinator fell through to a pending reap. Round 1's probe wait couldn't help, since no writer was left to finish.

**The rule.** Once a turn's outcome is decided and its commit has started, either the commit reaches its outcome line or a later reader can still recover the outcome, whatever the transport does.

**Decision: the outcome line comes first.** The outcome line is submitted straight after the abort check, as before this change, and the record is published only after the line is synced. The design records the reasoning under "The outcome line comes first", with the alternatives:

- **One append carrying both:** impossible without changing the journal's bytes.
- **A relay grace period:** delays every removal, and already-deployed relays would still remove at once.

The journal's bytes, the outcome-only path and the record format are unchanged, so this didn't need the coordinator's sign-off under the round's instruction.

**Cost.** A reader can find a complete entry before its record is published, and answers with the outcome alone. A teardown during publication loses the record, not the outcome. The window in which a teardown leaves a digest-only entry is back to what it was before PR-D: between the abort check and the submitted write. The spec gains a requirement for the order, "The journal keeps a turn's outcome first", with three scenarios:

- interrupted before the outcome;
- torn down while recording the cause;
- a probe while the guest completes the entry.

The state table, the design's publication, fallback, crash-point and read bullets, the compatibility table, `agents/ARCHITECTURE.md` and the deployment README follow the new order.

**Test with real teardown semantics.** `tests/fixtures/journal-writer.ts` runs a guest's commit in its own process, stops at a named step and announces it. The test then kills it with `SIGKILL`, as `docker rm -f` stops the supervisor; the fixture cites `relay.mjs` `stopGuest`.

- Killed while it publishes the record: the entry is complete, and the probe and a replay both recover the outcome alone.
- Killed before the outcome line: reconciliation, as before PR-D.

The real relay needs `limactl` and a VM, so the process tier can't run it; this fixture reproduces the effect the relay has on the writer.

### Finding 2: the outcome-only wrapper moved the abort check

`journalTurn` wrapped `execute` in an async function, which added a continuation between the turn's result and the abort check.

**Fix.** `journalEntry` now takes the caller's own `execute` and awaits it directly, checks the abort straight after, and only then adapts the result through an `endOf` function. `journalTurn` passes `(outcome) => ({ outcome })`.

**Regression.** An abort lands two microtasks after `execute` resolves: after the check that directly follows `await execute()`, and before any extra continuation.

- `main`'s `journalTurn` (`fc48c0fa`) completes the entry.
- Round 1's (`7133eacd`) leaves an `AbortError` and a digest-only entry. This was checked by importing both versions in a standalone script.
- The new code completes the entry.

### Finding 3: fixtures on a route that can't produce them

**The rule.** A memory kill is produced only on the tool route (`native-turn.ts:72–74`). Any row standing for it on the plain or synthetic guest, or the plain-route coordinator, is either moved to the tool route, replaced by a cause the plain route produces (`agent_frame_capacity`, `child-lifecycle.ts:573`), or labelled injected.

**Sweep.** `git grep -n -E "memory|frame_capacity|produced|injected"` over every test file this PR touched: `shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `process/shared-vm-terminal` and `pg/startup-timeouts`. Per match:

- **`shared-vm-turn-end`, `SENT`.** The memory-kill and untyped-error rows are marked `toolRouteOnly`. The plain guest's loop labels them injected there. The synthetic column is labelled injected throughout, since the synthetic runner produces none of them.
- **`shared-vm-turn-end`, new isolated-guest test.** A memory kill crosses the real tool worker, the real isolated supervisor (`isolatedToolTurnAt`), the guest's final frame and its journal, and that isolated guest's probe answer keeps the cause. This is the produced coverage.
- **`shared-vm-turn-end`, plain-route rows switched to `agent_frame_capacity`:**
  - `RECEIVED` "a registered cause", which both the supervisor and the plain coordinator read;
  - the coordinator probe-table cause row;
  - the replay rows, with "both fields" still injected;
  - the drop-event test's final-frame and probe rows;
  - the guest-level probe race test.
- **`shared-vm-turn-end`, supervisor drop-event rows:** kept, and labelled as the tool route.
- **`shared-vm-journal`.** The memory kill is labelled a tool supervisor's entry. The incomplete entry with a published record is labelled injected, since the guest no longer writes a record before the outcome. The new rejected-field record is labelled injected beside a produced provider error.
- **`shared-vm-turn-end-codec`.** The memory row is labelled the tool route.
- **`process/shared-vm-terminal` and `pg/startup-timeouts`.** Already on their producing routes since round 1. The combined row stays injected.

### Finding 4: the spec and design

**Spec splits.** "No detail recorded" is split into separate scenarios:

- **No record:** an older guest's entry, an unpublished record, or a read before publication.
- **A record that can't be used:** malformed, oversized, another command's, or can't be read or closed.
- **A field the reader rejects beside one it accepts:** the provider error is kept and the cause dropped.
- **A record with only a provider error:** kept, nothing logged.

`shared-vm-execution` also gains "A journalled provider error beside a dropped cause", and its requirement now keeps a provider error even when the cause is dropped. A new journal test covers the rejected-field case.

**Shorter requirement.** The requirement text was shortened under `openspec validate --strict`'s length check, and the order and probe-wait rules moved into their own requirement.

**Design.**

- The fallback summary now says a failure in step 1 or 2 leaves no record, and that after step 3 recovery uses what is at the final name.
- Every task-6 design claim and spec scenario was re-read against the code:
  - publication order;
  - each failure step;
  - the read's bound and per-field rule;
  - crash points;
  - the probe's wait and budget;
  - the replay;
  - an older coordinator's probe versus its replay;
  - the compatibility table.
- The test-plan paragraph and tasks 6 and 6.2.1 follow the new order.

### Pre-review impact check

**Readers of the changed state and code.** Search: `git grep -n -E "recordedEnd|recordedOutcome|awaitRecordedEnd|journalTurnEnd|journalTurn\b|journalEntry|publishDetail" -- intake-server/src tooling intake-server/tests/support intake-server/tests/fixtures`.

- The guest's probe and turn (`guest-turn.ts:164,263`).
- `journalTurn` and `journalTurnEnd` (both through `journalEntry`).
- `guest-restart.sh`'s candidate step, which awaits `journalTurnEnd` before reading back, so it still reads the cause.

`journal-recovery.sh` calls `journalTurn`, whose bytes and check order are now those of `main`.

**Siblings of the teardown.** Search: `git grep -n "stopGuest\|docker', 'rm', '-f'\|rm -f.*peer" -- tooling`.

- `relay.mjs:487` (`abandonGuest`, after the 30 s overdue bound) and `relay.mjs:540` (`stopGuest`) remove the supervisor.
- `tool-turn.sh:25` removes all three containers in the launcher's `cleanup`.
- `vm-provision.cjs:1052` removes a retired container, which doesn't apply.

All of the applicable removals now hit a complete entry once the outcome write has been submitted.

**What moved.** The record now runs after the outcome line. It still takes no abort signal, and a failure in it no longer runs before the entry completes. The abort check is again the first thing after `execute`.

**Set and clear.** The record is now set after the entry completes. It is cleared only inside publication (after a failed directory sync), which runs while the entry is already complete, so a reader can see a record appear after the entry but never disappear, apart from that removal and a crash undoing it. The design's state table now says so.

### Adversarial pass, extended

The guest's journal calls, in order:

1. create the entry (`wx`);
2. write and sync the digest, and sync the directory;
3. run the turn;
4. check the abort;
5. submit and sync the outcome line;
6. create, write, sync and close the temporary record;
7. rename it;
8. sync the directory, and on failure remove the record and sync again.

The reads are the probe (`awaitRecordedEnd`) and a replay (`recordedEnd`), each opening the record only once the entry is complete.

"Teardown" is the relay's removal of the supervisor (`stopGuest`, or `abandonGuest` after its bound). "Supervisor removal" is the launcher's `cleanup` after its supervisor goes.

| Gap | Disconnect (abort fires) | Relay teardown or supervisor removal | Restart | Second peer | Test |
| --- | --- | --- | --- | --- | --- |
| After the create, during the digest | the turn hasn't started; the entry stays a prefix | the same | the same | a probe waits, then requires reconciliation | abandoned: empty and part of the digest |
| While the turn runs | the turn is aborted; digest-only | digest-only; the worker is removed and the receipt confirms it | the same | a probe waits; a turn that finishes within the wait is read | the turn completes within the wait |
| Between `execute` resolving and the abort check | an abort before the check leaves digest-only, as on `main`; one after it completes the entry | digest-only | the same | waits, then reconciliation | the microtask-order regression |
| After the check, before the outcome write is submitted | already past the check | digest-only, as on `main` (the residual window) | the same | waits, then reconciliation | killed before the outcome line |
| During the outcome write and sync | the write completes | the line may be partial or complete | the same; an unsynced line can survive (#422) | waits for a complete line; a partial one ends in reconciliation | probe before the outcome line; partial outcome; unsynced outcome |
| After the outcome, before the rename (step 6) | publication continues (no signal) | complete entry; the record is lost or a temporary file is left | the same | answers the outcome alone | killed before the rename; read while publishing |
| After the rename, before or during the directory sync (steps 7–8) | publication continues | complete entry; the synced record is at its final name and is read (round 3 correction) | a crash can lose the unsynced name | reads the record | killed after the rename (round 3) |
| After publication | — | complete, with its record | a crash can undo a failed removal | both read the record | directory-sync cases |
| During the probe's own wait | the coordinator closes; the guest stops | the probe guest is removed; the coordinator gets no answer | the same | — | the abandoned probe through the real guest; the signal test |

**Result.** No gap needs a further code change. The residual digest-only window after the abort check is the one `main` has, and the design records it.

### Mutations

Each mutation was applied to a backup-copied source, the named tests run with a per-test timeout, the source restored from the backup and confirmed with `cmp`.

| Mutation | Fails |
| --- | --- |
| The record before the outcome line (round 1's order) | journal tests, 7 failed or timed out, including the kill while publishing, the probe before the outcome line and the read while publishing |
| A continuation between `execute` and the abort check | journal tests: the microtask-order regression |
| The guest's probe gives up at once | `shared-vm-turn-end`: the probe that waits |
| The guest's probe reads without the codec's envelope | `shared-vm-turn-end`: the isolated memory kill's probe and the second probe in the race test |

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (`shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`) | 58 of 58 |
| `pnpm test:intake` | 292, 114 and 1275, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files (`shared-vm-terminal`, `stage-profile-vm`, `shared-vm-policy`, `stale-slots`, `shared-vm-synthetic-failure`, `pg/startup-timeouts`), each under `timeout 900` | 64 of 64 |

### VM runs at be28a6ed

The journal's write order changed, so the smoke and `journal-recovery.sh` ran again on `bench-agent-m1-local`. The runner was the `controlled-provider` image built from `be28a6ed`, with forwarding off, under the shared VM lock. `guest-restart.sh` stays held and did not run in any form.

- `smoke.sh` default mode: exit 0, with no `turn_end_field_dropped` or `journal_detail_unavailable` event. The output goes on the PR.
- `journal-recovery.sh`, unchanged, against the candidate and the previous image (`codec-controlled-fd99270a`): both pass.
- The personal `bench-*` services had started a few seconds before the lock was taken, so something outside this run had just restarted them. Their start times were the same before and after the run. Both test images were removed from the VM.

## PR-D review round 3

Reviewed `bb1ddbbd`. Three findings, all fixed.

### Findings and fixes

1. **The native guest callback returned its promise.** `execute`'s native branch returned `nativeTurnOutcome(...)` without awaiting it, where `main` awaits it and returns from that continuation. It now uses `return await`, the same shape as `main`. A new regression, "the guest's journal checks the abort in the microtask its native turn's end reaches it", runs the real guest handler with a provider runner that resolves and then aborts the turn through the guest's own request path, a set number of microtasks later. An abort one microtask after the runner lands before the journal's abort check, so the entry stays digest-only. An abort two microtasks after lands after the check, and the outcome is submitted. A continuation added anywhere between the runner and the check moves that boundary, and the test fails.
2. **The teardown spec split at the rename.** Before the rename, a teardown leaves the entry with its outcome alone. After the rename, the record's bytes are already synced, so a reader that finds it at the final name recovers its fields, even before the directory sync. The spec scenario is now two: "Torn down before the record is renamed" and "Torn down after the record is renamed". The design's crash points, the round-2 timing table, the README and ARCHITECTURE say the same. `journal-writer.ts` gains a `renamed` stop, which halts after the rename and before the directory sync. The new journal test, "a guest killed after the rename, before the directory sync, leaves its record readable", kills the writer there, and the probe and a replay both recover the memory cause.
3. **The runbook said "generic failed turn" for every outcome-only recovery.** Without a usable record, an entry settles from its recorded outcome alone. `turnEndError` keeps `resume_unavailable`, `agent_login_required` and the policy refusals as their own results, and only `agent_turn_failed` becomes a generic failed turn. The README's lost-acknowledgement section, the two mixed-version spec scenarios, the design's compatibility rows and ARCHITECTURE's probe sentence now say this. The memory paragraph at README line 188 already names only `agent_turn_failed`'s memory case, so it stays.

### Mutations

| Mutation | Result |
| --- | --- |
| Remove the `await` in the native callback | **not caught**: the regression still passes. On Node 24.22.2, and on 22.17 and 23.11, a standalone check finds that an async function returning a native promise reaches its caller's `await` in the same microtask as `return await`. There is no extra adoption step to land in on these runtimes. The fix keeps `main`'s shape anyway, so the order cannot depend on that engine behaviour. |
| Add a `.then` continuation to the native callback's result | the new regression fails |
| Add a `.then` continuation to `journalEntry`'s `execute()` | the new regression fails |

### Callback search

`git grep -n -E "journalEntry\(|journalTurnEnd\(|journalTurn\(" -- intake-server/src tooling` finds:

- `guest-turn.ts:263`, the only production caller. Its `execute` has two branches: the native branch, now `return await`, and the synthetic branch, which awaits `nativeTurnOutcome` and returns a plain object. Neither adds a step.
- `journal.ts:290` and `journal.ts:310`, the definitions. `journalTurn` adapts the outcome after the outcome line, not before the abort check; the round-2 microtask test covers it.
- `guest-restart.sh:17`, `:26` and `:33`, and `journal-recovery.sh:28`: deployment scripts with no abort signal, so there is no check for a gap to reach.

Test callers pass their own callbacks to exercise the journal, so they are not part of this rule.

### Impact check

- Readers of the changed state: none. The journal bytes, the record's format and the write order are unchanged. Only the callback's continuation shape and the docs changed.
- Siblings: the callback search above.
- Moved code: none.
- Set and cleared: unchanged.

The write order didn't change, so the VM smoke and `journal-recovery.sh` were not repeated.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (`shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`) | 60 of 60 |
| `pnpm test:intake` | 292, 114 and 1277, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files, each under `timeout 900` | 64 of 64 |

### `guest-restart.sh`

Mitch ran `guest-restart.sh` on 2026-12-11 (02:54–02:57 local time) on the qualification VM `bench-agent-m1`, not on `bench-agent-m1-local`, under the shared VM lock, and it passed:

`tests/guest-restart.sh bench-agent-m1 bench-intake-runner:journal-75af242d-controlled bench-intake-runner:codec-controlled-fd99270a`

The candidate is the `controlled-provider` runner built from `75af242d`; the previous image is the one built from `fc48c0fa`, whose `journal.ts` is `main`'s. The script wrote a failed entry with its detail through the candidate, rebooted the VM, read the entry through the previous image's `journalTurn`, and read it again through the candidate. It printed "Verified guest reboot, compatible runner rollback, a recorded cause kept across it and no repeat execution." and exited 0. Both images were then removed and the VM stopped. Task 6.4 is done.
