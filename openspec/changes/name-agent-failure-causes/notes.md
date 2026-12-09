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
