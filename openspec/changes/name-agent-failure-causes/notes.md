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

**Test-ownership bar (Mitch's decision, 2026-12-11).** From round 25 on, a test-ownership or missing-notification finding that matters only when a test is already failing is below the bar and filed as a Low known issue. Production findings, and test-correctness problems on passing runs, still block. Round 24 fixed its three findings of this class first, and filed #716 and #717 under this bar.

**Shared classes of finding.** Rounds 1 to 9 kept hitting six classes; the design states each once as a rule under [Plan-wide rules](design.md#plan-wide-rules): unchanged-result claims not checked in every ordering (rounds 2, 6, 8); stale samples of a recorded failure (rounds 7, 8); recovery promised from unconfirmed effects (rounds 4, 6, 7); mixed-version claims not split by hop (rounds 7, 8, 9); tests asserting fields or literals the spec or merge order doesn't fix (rounds 6, 8, 9); a contradicted main-spec requirement without a delta (round 6).

**Open items.** Out-of-bar cases the plan leaves open, registered as known issues for defects in today's code: #422, #423 and #424 (renumbered from draft ids 032, 034 and 043), and trunk's #420, which covers the old draft 033 (see the entries below). One limit of this plan is deferred rather than registered: a real paired guest recovering detail after a dropped connection is untested (task 6.6). Overlapping entries: #390 and #391 (intermittent memory-kill test failures in `agent-child.test.ts` and `session-effort.test.ts`, which PR-B's adapter tests extend) and #392 (an intermittent catalogue test, unrelated to this change's code). Two OpenSpec overlap errors block the final sync-and-archive, not this PR: this change's requirement "A turn without a free VM connection goes back to the queue" overlaps `catch-version-skew-early`, and "Memory exhaustion is its own failure" overlaps `explicit-agent-turn-state` (`pnpm openspec:overlap --change name-agent-failure-causes`). The sync-and-archive PR resolves them against whichever of those changes has merged by then.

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

- [#542](https://github.com/MitchReyno/InvenTree-Importer/issues/542) (Medium): a queued group's unread answer note promises Resume reads it, though a Capture edit took its lot out of delivery. `TODO(#542)` marks the generator's exclusion and the peer-turn regression in `src/agents/session-continuation-groups.integration.test.ts`.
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
- `intake-server/tests/system/process/agents/shared-vm-terminal` and `intake-server/tests/integration/pg/agents/startup-timeouts`: 4 of 17 fail: the cause-only, provider-error-only and combined probe answers store a generic failed turn, and the probed admission timeout fails the session instead of requeuing it. The outcome-only probe and the replayed final frame pass, as characterizations.

GREEN: the same files, 42 of 42 fast and 17 of 17 PG and process.

Open items:

- #531 (Medium): journal detail recovery after a dropped connection is tested only against an inline guest peer (`intake-server/tests/integration/pg/agents/shared-vm-lost-report`), not a real paired guest (task 6.6, the design's deferred limit).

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
- **A test support reader.** `tests/support/guest-turn.ts` took every session file starting with the attempt ID as the journal; with a detail record beside it, it found two and returned none, failing `intake-server/tests/system/process/agents/shared-vm-synthetic-failure`. It now takes the name without an extension. Search for other readers of the session directory: `git grep -n readdir -- intake-server/src/agents tooling/deployment` finds only `codex-login.ts` (its own directory), and `tool-turn.sh` reads the exact entry name; neither applies.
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

Run on the working tree that became the round's fix commit: the focused fast files (`shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`), 52 of 52; `pnpm test:intake`, 292, 114 and 1269, all passing; `pnpm typecheck`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm format:check`, remark on the changed Markdown and `openspec validate --strict`, all passing. The six PG and process files (`shared-vm-terminal`, `stage-profile-vm`, `shared-vm-policy`, `stale-slots`, `shared-vm-synthetic-failure`, `intake-server/tests/integration/pg/agents/startup-timeouts`), each under `timeout 900`: 64 of 64.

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

**Cost.** A reader can find a complete entry before its record is published, and answers with the outcome alone. A teardown during publication, before the record's rename, loses the record, not the outcome; after the rename the record survives (round 3 correction). The window in which a teardown leaves a digest-only entry is back to what it was before PR-D: between the abort check and the submitted write. The spec gains a requirement for the order, "The journal keeps a turn's outcome first", with three scenarios:

- interrupted before the outcome;
- torn down while recording the cause (split at the rename in round 3);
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

**Sweep.** `git grep -n -E "memory|frame_capacity|produced|injected"` over every test file this PR touched: `shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `intake-server/tests/system/process/agents/shared-vm-terminal` and `intake-server/tests/integration/pg/agents/startup-timeouts`. Per match:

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
- **`intake-server/tests/system/process/agents/shared-vm-terminal` and `intake-server/tests/integration/pg/agents/startup-timeouts`.** Already on their producing routes since round 1. The combined row stays injected.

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
| The six PG and process files (`shared-vm-terminal`, `stage-profile-vm`, `shared-vm-policy`, `stale-slots`, `shared-vm-synthetic-failure`, `intake-server/tests/integration/pg/agents/startup-timeouts`), each under `timeout 900` | 64 of 64 |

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

## 2026-12-11 — PR-D: merge of `main` after round 3

`main` had moved on by 14 commits, including BI-029 PR-C (#547, the raw-output trailer), prebuilt guest bundles (#549) and the test-helper move into `tests/support/vm-hops.ts`.

- **`guest-turn.ts`.** `main` keeps `ran`, the end of a turn that ran, so a replayed turn sends no trailer. The merge keeps it, and the native branch now reads `ran = await nativeTurnOutcome(...)` and returns `ran`, the same continuation shape as `main`. The final frame is `journalTurnEnd`'s end, so a replay still carries its recorded detail. The microtask-order regression still passes; with a `.then` added to the native branch's result it fails.
- **Tests.** `shared-vm-turn-end` uses `main`'s shared helpers. The abandoned-probe test closes the coordinator's end through the helpers' `close()`, in place of this branch's `coordinatorSocket`. Source line references follow `main`: `child-lifecycle.ts:533` (memory kill) and `:574` (frame capacity), `session-adapters.ts:289–296` and `:279`, and `native-turn.ts:76–77`.
- **Task 6.2.4's trailer case.** With BI-029 PR-C merged, `shared-vm-raw-output` gains "a command replayed to its completed entry runs no turn and sends no trailer". Its tests already covered the live trailer and the probe that sends none.
- **Not repeated on the merged head.** The VM runs (smoke, `journal-recovery.sh`, `guest-restart.sh`) used images built from `75af242d` and earlier. Since #549 the runner starts a bundled guest, not one run through `tsx`. The deployment scripts still load `src/agents/shared-vm/journal.ts`, which the image keeps under `/app`.

Checks on the merged tree:

| Check | Result |
| --- | --- |
| The focused fast files, with `shared-vm-raw-output`, `guest-bundle-imports` and `build-guest` | 90 of 90 |
| `pnpm test:intake` | 292, 114 and 1335, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D review round 4 (at 35127f67)

Four blocking findings, all introduced by this change and all fixed. Mitch's rule from this round: rounds continue until one finds no blocking problem the change introduced, and findings already on `main` become known issues. Both findings the reviewer marked as on `main` as well (the probe test's missing end-of-stream check, the envelope wording in `design.md`) are fixed here, so neither needs an issue.

### Findings and fixes

1. **The record's I/O delayed the first report and its trailer (High).** After the outcome line was synced, the guest waited for the record's write, syncs and rename before sending its final frame or taking the raw-output capture. A failure near the capture cutoff could lose its trailer, and a storage stall past the turn deadline could replace the known failure with the coordinator's cancellation path.
   - **Fix.** `journalEntry` now resolves once the entry is complete and returns the record's publication as a promise that never rejects. The guest calls the new `commitTurnEnd`, sends its final frame and trailer and ends its half of the stream, and only then waits for the publication before it returns. `journalTurnEnd` still waits for the publication, so the deployment scripts and the journal tests see the same results.
   - **Why this order.** The outcome-first rule is unchanged: the abort check, then the submitted outcome line, then publication. Publication starts at the same point as before, so the chance that a record survives a lost report is the same. The probe and replay story is unchanged too: a reader that finds a complete entry before its record gets the outcome alone, as already specified. A bounded publication was rejected: an in-flight `fsync` can't be cancelled, so a deadline would only stop the wait, and the guest needs the cutoff and the turn deadline to compute it.
   - **Moved.** The entry's file handle now closes before publication, where it used to close after it. A failed close still fails the turn before any report, as on `main`.
   - **Regression.** "the guest's report and trailer don't wait for its detail record" (`shared-vm-raw-output`) holds the record's temporary-file `open` after the outcome sync. The final frame, the trailer and the end of the stream all arrive while it is held, the guest hasn't returned, and after release the record is on disk. A new guest option, `journalFiles`, passes the journal's file operations through for the test.
   - **Mutation.** With the old order restored (awaiting the publication before the report), the test fails.
2. **The probe test didn't check for a trailer.** "a probe of a turn asked for its trailer matches the journaled command, and sends none" now runs a failed turn whose probe answer carries its cause, and checks that nothing follows the answer. **Mutation:** a trailer written after the probe answer fails it.
3. **Docs.**
   - The wire shape is now `raw_output: { cutoff_ms }` beside the command, and the greeting's `raw_output: true`, in task 6.2.4 and `design.md`'s two trailer rows.
   - Task 6.2.1, the runbook and the `shared-vm-execution` spec name the three crash points: before the outcome line (reconciliation), after it and before the rename (the outcome alone), and after the rename (the record's fields).
   - The fallback is described per field. A new scenario and journal test, "a record keeps its cause beside a provider error the reader drops", cover the case the reviewer named.
   - `processing-agent-sessions` gains "The report doesn't wait for the record". The design's "When" and crash-point bullets, the state table and ARCHITECTURE describe `commitTurnEnd`.
   - The trailing blank line at the end of `prepared-vm-guests/draft-design.md` is removed.
4. **No bundled-guest smoke.** The VM section below records the bundled runner's smoke.

### Impact check

- **Callers.** `git grep -n -E "journalTurnEnd\(|commitTurnEnd\(|journalEntry\(|journalTurn\(" -- intake-server/src intake-server/tests tooling`:
  - `guest-turn.ts` is the only `commitTurnEnd` caller.
  - Every `journalTurnEnd` caller waits for the publication as before: the journal tests, `tests/fixtures/journal-writer.ts` and `guest-restart.sh`.
  - `journalTurn`'s callers (tests, `intake-server/tests/system/process/agents/shared-vm-terminal`, both deployment scripts) get no record, as before.
- **Between the calls.** A connection that closes after the outcome line makes the frame sends fail. The guest still waits for the publication, then rethrows, as an unsent report did before. An abort after the check doesn't reach publication, which takes no signal. On the tool route the coordinator's close after the report lets the relay remove the supervisor mid-publication. That loses only a record that no one needs once the report has arrived.
- **Readers of the record.** Unchanged. Before this round the record could already appear after a complete entry. It still never sits beside an incomplete one.
- **Round 1–3 tests.** The order tests (outcome first, the microtask boundary at the guest, the kill points, the probe waits) pass unchanged.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (`shared-vm-journal`, `shared-vm-turn-end`, `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `shared-vm-raw-output`, `guest-bundle-imports`, `build-guest`) | 92 of 92 |
| `pnpm test:intake` | 292 and 114 passing; 1336 of 1337 in the third suite. The failure was `synthetic-lead`'s random-sequence test timing out at 60 s, known issue #484, in a file this change doesn't touch; run alone afterwards, it passed twice (46 s and 21 s) |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

### VM runs at e22a03ed (bundled guest)

The runner was the `controlled-provider` target built from `e22a03ed`. Since #549 it starts the bundled guest (`dist/guest/guest-main.mjs`, which contains `commitTurnEnd`) rather than one run through `tsx`. Its personal-tools base, `codec-fd99270a`, is matched: `tooling/deployment/guest` hasn't changed since. The runs used `bench-agent-m1-local` under the shared VM lock, with forwarding off, the smoke's own isolated pairing directory and synthetic credentials.

- `smoke.sh` default mode: exit 0. The sealed Claude and Codex sessions and the synthetic session worker pass, with no `turn_end_field_dropped` or `journal_detail_unavailable` event.
- `journal-recovery.sh`, unchanged, against the candidate and the previous image (`codec-controlled-fd99270a`): both pass. The journal's write order didn't change this round; the script was rerun because the guest now reports before the record finishes publishing.
- The personal `bench-*` containers' names, states and start times were the same before and after. Both test images were removed from the VM.

## 2026-12-11 — PR-D review round 5 (at 324898bc)

Five blocking findings, all introduced by this change. They are the same class as every round so far: optional detail I/O timed against the outcome, the report, the relay's teardown or a recovery read. Mitch approved a design change that closes the class, rather than another fix for one case.

### The rule

Detail I/O is optional and bounded on both sides. Losing the detail is an accepted, documented outcome. It is never a reason to delay, drop or change the outcome, the report or the trailer. `design.md` states it once, under "Detail I/O is optional and bounded".

### Design decision: publish within a budget, then report

Round 4 reported first and published alongside. On the tool route the coordinator closes the connection straight after the final frame, or after the trailer when there is one, and the relay then removes the supervisor. So round 4 lost the record in the normal case whenever removal beat the rename (finding 1). Round 4 had also moved publication behind the entry handle's close, so a probe could beat it.

The new order:

1. Publication starts straight after the outcome line is synced, before the entry handle closes, inside one boundary whose handler is attached when the task is created.
2. The guest takes the raw-output capture.
3. The guest waits for publication for at most `DETAIL_WRITE_BUDGET_MS` (200 ms), and never past the capture cutoff.
4. The guest reports.

In the common case the record is on disk before the report, so it survives the teardown that follows. Slow storage costs the report at most 200 ms. That is under half the 500 ms trailer wait, which starts only when the coordinator reads the final frame, and negligible against the turn and probe budgets.

Publication left running after the budget keeps running while the process lives. Its loss to a removal after the report is accepted, and documented in design.md (crash points, the rule, accepted losses), the spec ("A record that publishes slowly"), ARCHITECTURE and the runbook.

A relay-driven test of both close orders needs `limactl` and a VM, so it can't run in the process tier. Instead, the fast-path test checks the shared trace for the record's directory sync before the first report byte. The teardown either close order triggers can therefore only come after the record is published.

### Fixes

1. **Teardown after the report could kill publication (High).** Fixed by the order above.
2. **Recovery reads could suppress a known answer (High).**
   - Once the entry is validated, the record is read for at most `DETAIL_READ_BUDGET_MS` (200 ms). The probe's signal cuts the read short, and an already-ended signal starts no read.
   - A read that runs out is logged as `turn_end_field_dropped` with field `detail` and the new reason `late`, and the answer is the outcome alone.
   - The I/O (`boundedRecord`) never rejects and still closes its handle. Parsing happens only after it returns in time, so a late read logs nothing more.
3. **Publication could reject before the guest awaited it.** The task's `.catch` is attached at creation and logs `journal_detail_unavailable` with the new step `setup`. The temporary name comes from an injectable `temporaryName` (default: random bytes), so a test can make setup throw.
4. **The held-I/O test passed with the wrong order.** Replaced by tests of the rule that record a shared trace (`shared-vm-detail-budget`):
   - Each write step (create, write, sync, close, rename, directory sync) is held. The report must arrive within the budget plus slack after the outcome sync, the trailer and the end of the stream must arrive, and the outcome must be intact.
   - In the fast path, the trace must read outcome synced, record opened, renamed, directory synced, then the final frame, and a probe recovers the cause.
   - A setup throw leaves the report intact, logs `setup` and rejects nothing unobserved.
   - Each read step (open, read, close) is held. The probe and the replay must answer from the outcome alone within the budget plus slack, log `late`, close the handle once released, and reject nothing.
   - A probe whose signal has already ended must open no record.
   - A record read in time is recovered by both.
5. **The runbook's provider-error example.**
   - The drop examples are now a provider error that isn't an object and any provider error on a route with no provider (a synthetic session).
   - Normalization is described separately: an unlisted kind becomes `unknown`, and an unlisted result type or an out-of-range status becomes null (`failure-model.ts`, `providerError`).

### Mutations

Each mutation was applied to a backed-up source, `shared-vm-detail-budget` run with a 20 s per-test timeout, and the source restored and checked with `cmp`.

| Mutation | Fails |
| --- | --- |
| The guest waits for the whole publication | all six held-write tests (timed out) |
| The guest reports without waiting (round 4's order) | the fast-path order test, and four held-write tests |
| No handler at creation | the setup-throw test (an unhandled rejection) |
| The record read without a budget | all three held-read tests (timed out) |
| The probe's ended signal ignored | the ended-signal test |

### Impact check

- **Callers.**
  - `git grep -n -E "commitTurnEnd\(|journalTurnEnd\(|settledWithin\(|recordedEnd\(|awaitRecordedEnd\(" -- intake-server/src tooling` finds the guest (`commitTurnEnd`, `settledWithin`, the probe's `awaitRecordedEnd`), `journalEntry`'s replay path (`recordedEnd`, now with the turn's signal) and the journal's own definitions.
  - `journalTurnEnd` still waits for the whole publication, for the deployment scripts and the journal tests. `journalTurn` writes and reads no record.
- **Siblings.** The trailer reader (`awaitTrailer`) already bounds its wait and never rejects, which is the same rule. The tool worker's report is unchanged: the supervisor journals.
- **Moved.** Publication now starts before the entry handle's close again, as before round 4. A failed close still fails the turn before any report, with publication running in the background with its handler attached. The capture is now taken before the budget wait, so finalization overlaps it.
- **Between the calls.** An abort after the outcome sync doesn't reach publication, which takes no signal. A connection that closes during the budget wait makes the sends fail afterwards, as an unsent report did before.
- **Readers of the record.** Unchanged, apart from the bound: a read past it answers as a missing record does, and logs `late`.
- **Round 1–4 tests.** The journal's order, kill-point, probe-wait and microtask tests pass unchanged. Round 4's ordering test was replaced by the rule tests.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files, with the new `shared-vm-detail-budget` | 104 of 104 |
| `pnpm test:intake` | 292, 114 and 1349, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

### VM runs at 122cb4eb (bundled guest)

The bundled `controlled-provider` runner was built from `122cb4eb`; its `dist/guest/guest-main.mjs` contains the write budget. The runs used `bench-agent-m1-local` under the shared VM lock, with the same rules as round 4.

- `smoke.sh` default mode: exit 0. The sealed Claude and Codex sessions and the synthetic session worker pass, with no `turn_end_field_dropped` or `journal_detail_unavailable` event.
- `journal-recovery.sh` against the candidate and `codec-controlled-fd99270a`: both pass.
- The personal `bench-*` containers' names, states and start times were unchanged. Both test images were removed.

## 2026-12-11 — PR-D review round 6 (at c4ca7b31)

Five blocking findings, all introduced by this change. Round 5's rule held. The two High findings were the budgets not knowing the host's deadline.

### Fixes

1. **Deadline-aware budgets (findings 1 and 2, High).**
   - **The wire.** A guest offers `deadline_ms: true` in its greeting (`DEADLINE_FIELD`, `journal.ts`). The session runner gives its driver `SessionDriverContext.deadline`, the instant its turn deadline fires. The coordinator sends `deadline_ms`, the milliseconds left, beside the command to a guest that offered it, and beside every probe the milliseconds its 45 s probe has left. The guest strips the field before digesting, like `raw_output`, and counts from its greeting.
   - **Mixed versions.** An older guest is sent no deadline on a turn, since it would digest the field. On a probe it ignores the field, as it ignores any key beside `inspectTerminal`; checked against `fc48c0fa`'s and `main`'s guests, which read only `inspectTerminal` and `requireReap`. An older coordinator sends none, so the guest neither waits for publication nor reads a record. Its probe and replay get the outcome alone, as before this change. The design's "Replay detail is gated by the deadline field" and the compatibility row record this reversal of the earlier ungated replay.
   - **Write side.** The guest waits `detailBudgetMs(now, DETAIL_WRITE_BUDGET_MS, DETAIL_REPORT_RESERVE_MS, deadline, cutoff)`. That is at most 200 ms, and only while the 1000 ms report reserve still fits before both the deadline and the cutoff. The reserve is twice the coordinator's 500 ms trailer wait. A budget of zero arms no timer: `settledWithin` returns at once for `ms <= 0`, and the guest doesn't call it.
   - **Read side.** The guest passes `readBy`, its deadline minus `DETAIL_ANSWER_RESERVE_MS` (250 ms, one reply frame over the relay), or minus infinity when there is no deadline. `endWithDetail` reads for at most `min(200, readBy - now)`. With no time it starts no read and logs nothing.
2. **Budget tests (finding 3).** In `shared-vm-detail-budget`:
   - **Controlled clock.** A pure test of `detailBudgetMs` covers the cap, the reserve, a nearer cutoff, a spent deadline and cutoff, no deadline and a late peer. A mock-timer test of `settledWithin` waits until 199 ms and settles at 200, and a zero budget arms no timer. Each held-write test checks that the guest armed exactly one wait of 200 ms, in place of round 5's 1.5 s of slack. The held-read tests tick to 199 ms with no answer, then answer at 200.
   - **The primary close is traced.** The entry's close waits until publication opens the record, or 2 s. The trace must read outcome synced, record opened, entry close, entry closed, renamed, directory synced, then the final frame.
   - **Abort during the read.** A probe and a replay whose signal is aborted while the record read is held answer at once, under mock timers, so only the abort can end them.
   - **The host's deadline.** Three guests whose deadline is absent, spent or past the cutoff arm no wait and report at once. Two coordinator-driven tests run the real guest through the bridge, with the rename held and the failure 150 ms before the turn deadline. One checks that the coordinator settles the failure with its cause; the other, with capture, checks that the trailer arrives. A late replacement peer, with 100 ms left and the record's `open` held, answers with the outcome alone, never opens the record and arms no timer.
   - **Cleanup.** The held tests wait for publication to finish before their cleanup, fixing a race in which the root was removed under the released publication.
3. **Fixture fidelity (finding 4).** The failure and capture now come from the real `AgentChild` and `RawOutputRecorder`: a line over the frame limit gives `agent_frame_capacity`, and a record whose refused stdout bytes exceed the frame limit (`child-lifecycle.ts:574`, `child.ts:198–200`, `raw-output.ts:264–267`).
4. **Reason codes (finding 5).** The design and the runbook now give `setup` for a temporary name that can't be made, or any other unexpected setup failure, and `create` for a temporary file that can't be opened, including an `open` that throws. That matches `writeSynced` and the fault test.
5. **Stale wording (Low, already on `main`).** `{ command, capture_ms }` is replaced by the flat `raw_output: { cutoff_ms }` field in `design.md` ("Where it's used") and in task 5's scope.

### Wall-clock assertions (CI failure on c4ca7b31)

CI failed `shared-vm-journal`'s "an abandoned entry still requires reconciliation once the probe stops waiting" at "an empty entry: waited for the bound". A wall-clock elapsed check came in under 200 ms. The search was `git diff origin/main -U0 -- intake-server/tests tooling | grep -E "Date\.now\(\)|performance\.now\(\)|elapsed|took|waited"`. The matches:

| Test | Was | Now |
| --- | --- | --- |
| `shared-vm-journal`: an abandoned entry still requires reconciliation | `Date.now()` elapsed at least 200 ms | Mock timers: the probe's signal is aborted by a mocked 200 ms timer, the probe is still pending at 199 ms, and it gives up at 200 ms |
| `shared-vm-journal`: another command's entry requires reconciliation at once | Elapsed under 1 s | Mock timers with no tick: only an answer without waiting can settle it |
| `shared-vm-journal`: a probe stops waiting when its signal ends | Elapsed under 1 s, against a 5 s poll | Mock timers: the signal is aborted directly, so only the signal can end the poll's wait |
| `shared-vm-turn-end`: a probe of an abandoned entry ends with the coordinator's connection | Elapsed under 2 s after a real TLS close | Kept, with a comment. It needs a real socket close. The alternative is the guest's own 12 s wait (`PROBE_ENTRY_WAIT_MS`), six times the bound. |
| `shared-vm-detail-budget`: the two coordinator-driven near-deadline tests | (new) | Real clock, needed for the bridge's TLS and turn deadline. The correct guest sends at once, 150 ms before the deadline, so it has 150 ms to deliver a frame over loopback. The lead must stay under the 200 ms an unaware guest would wait, so that such a guest misses the deadline. |
| `shared-vm-detail-budget`: the real recorder's `finalize` | `performance.now() + 60_000` as a cutoff | Not an assertion |

The other sleeps in these files (`setTimeout(resolve, 300)` and similar) only let a step happen. No assertion depends on their length.

### Mutations

Each mutation was applied to a backed-up source, the named file run with a 15 s per-test timeout, and the source restored and checked with `cmp`.

| Mutation | Fails |
| --- | --- |
| The guest ignores the host's deadline | the turn-deadline coordinator test, and the no-deadline and spent-deadline tests |
| No reserve | the pure budget test, and the spent-deadline and spent-cutoff tests |
| No deadline waits the cap | the pure budget test and the no-deadline test |
| A zero budget arms a timer | the `settledWithin` timer test |
| The read ignores `readBy` | the late replacement peer test |
| The read ignores the signal once started | the abort-during-read test |
| Publication after the entry's close | the trace test (round 5's order check, which now includes the close) |
| The probe gives up on its first incomplete read | the abandoned-entry test, on the controlled clock |

### Impact check

- **Callers of the changed functions.** `git grep -n -E "detailBudgetMs|settledWithin|readBy|DEADLINE_FIELD|context\.deadline|deadline:" -- intake-server/src` finds:
  - the guest (the write wait, the probe's and the turn's `readBy`);
  - `endWithDetail` (the read);
  - the coordinator (greeting, command and probe);
  - the session runner (`deadline`).
  Other drivers (`builtInDriver`'s host adapters) ignore `deadline`, which is optional.
- **Siblings.** `awaitTrailer` already bounds itself by the cutoff. The tool worker's report to its supervisor is unchanged, since the supervisor is the journal writer. A reap probe (`requireReap`) carries no deadline and reads no record.
- **Between the calls.** The guest measures its budget after the outcome sync, and the read's budget at read time, after any entry wait. A deadline that passes during either just shortens the budget.
- **Digests.** The coordinator records the command without `deadline_ms` (`recordChild`). The guest strips the field before digesting, so a probe resent with a different `deadline_ms` still matches. `shared-vm-turn-end`'s replay tests send the field on both deliveries.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine, with `shared-vm-detail-budget`) | 112 of 112 |
| `shared-vm-detail-budget` alone, five runs in a row | 21 of 21 each time |
| `shared-vm-journal` alone, three runs in a row | 31 of 31 each time |
| `pnpm test:intake` | 292, 114 and 1357, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

### VM runs at f9c8d6e4 (bundled guest, with the deadline field)

The bundled `controlled-provider` runner was built from `f9c8d6e4`; its `dist/guest/guest-main.mjs` offers `deadline_ms`. The smoke's coordinator runs from the same checkout, so it sends the field. The runs used `bench-agent-m1-local` under the shared VM lock, with the same rules as before.

- `smoke.sh` default mode: exit 0. The sealed Claude and Codex sessions and the synthetic session worker pass, with no `turn_end_field_dropped` or `journal_detail_unavailable` event.
- `journal-recovery.sh` against the candidate and `codec-controlled-fd99270a`: both pass.
- The personal `bench-*` containers' names, states and start times were unchanged. Both test images were removed.

## 2026-12-11 — PR-D review round 7 (at b1a17edb), and a merge of `main`

### Merge of `main` (at c0bff37b)

#576 had become conflicting with `main`, so CI hadn't run. `main` brought the turn keeper (#571), raw-output display (#572), the known-issue CI rule (#580) and plans.

- **`journal.ts`.** `main` added `writeNewDurably`, which the guest uses for the reap claim, and a path-based `syncDirectory`. The merge keeps this branch's `syncDirectory(files, directory)` and its write path, and adds `writeNewDurably` on top of it (`fileSystem.open`, then `syncDirectory(fileSystem, dirname(path))`): the same bytes, sync and directory sync as `main`'s.
- **`guest-turn.ts`.** The merge takes this branch's journal imports plus `writeNewDurably`. `main`'s change to the reap claim, a durable write, merged on its own.
- **The relay's teardown moved to the turn keeper.**
  - `tool-turn.sh` is gone. When a tool turn's connection closes, `relay.mjs` `stopGuest` now asks the keeper to stop the run (`bench-turn stop`), and `keeper.mjs` `removeContainers` runs `docker rm -f` on the run's containers, the supervisor among them. The journal writer is still removed as soon as the connection closes, so the outcome-first and bounded-detail reasoning is unchanged.
  - The keeper's later `turn_dir` removal deletes the run's `rpc`, `reap`, `egress` and `policy` directories, not the session journal, which lives under `sessions` or `tool-sessions` (`container-specs.mjs`).
  - The current citations in `journal.ts`, `tests/fixtures/journal-writer.ts`, ARCHITECTURE and `design.md` now name the keeper. Earlier rounds' notes keep the citation they had.
- **Re-checked against `main`.**
  - The guest's greeting and packet handling: `main` changed neither.
  - The coordinator's send and probe paths: `main`'s changes don't touch them.
  - The journal: no other change.
  - Main's `smoke.sh` now requires an open turn keeper on the VM. That is noted under the VM runs below.

### Findings and fixes

1. **The probe's deadline (High).** The probe now sends the time left before the earlier of its 45 s deadline and the turn's own deadline (`probeTerminal`'s new `turnDeadline`, passed from the turn path), since the turn's deadline closes the probe too.
   - New bridge regression, "a probe after a late lost report is told the turn's time left, and reads no record". The turn's peer takes the command, and the clock moves to 100 ms before the turn deadline. The report is then lost, and a real replacement guest with its record's `open` held answers the coordinator from the outcome alone without opening the record.
2. **The timing tests flaked under load.**
   - The near-deadline tests now run on a controlled `performance.now()`. Every deadline in the guest, journal and coordinator reads it, and it stands still until the test sets it. The provider runner sets it to the failure's moment as an explicit barrier, and the real bridge framing is kept. They assert the guest armed no detail timer inside the reserve, and exactly the 80 ms the reserve leaves in a new case with time to spare.
   - The trace test asserts only the required partial order: outcome synced before the record opens, the record opens before the entry's close, and a record published within the budget is synced before the report. It no longer orders the entry's close against the rename.
3. **Negotiation blind spots.**
   - New bridge test, "the coordinator sends an opted-in guest its turn's time left, and the record is kept":
     - A fake opted-in guest sees `deadline_ms` equal to the turn's time left.
     - A real opted-in guest's rename is released only once it arms its detail wait, so the record is on disk before the report only if the deadline reached it.
     - The same entry, replayed without the field, gives the outcome alone, and the record is never opened.
   - New held-read test: a 120 ms allowance, under 200, with no answer at 119 ms and an answer at exactly 120 ms.
4. **Old-host replay docs.**
   - The acceptance scenario is split into "A command replayed by a coordinator from before the change" (outcome alone) and "... by a coordinator that sends its time left" (cause kept when the read fits).
   - The design's replay paragraph and compatibility table, ARCHITECTURE and task 6's outcome now say the same.

### Mutations

Each was applied to a backed-up source, `shared-vm-detail-budget` run with a 15 s per-test timeout, and the source restored and checked with `cmp`.

| Mutation | Fails |
| --- | --- |
| The coordinator sends no `deadline_ms` on turns | the opted-in test and the time-to-spare test |
| The probe ignores the turn's deadline | the late lost report test |
| The reader uses the full 200 ms whenever any time is left | the 120 ms allowance test |
| The guest ignores the host's deadline | the reserve test, the time-to-spare test, and the no-deadline and spent-deadline tests |

### Impact check

- **Callers of `probeTerminal`.** `git grep -n "probeTerminal(" -- intake-server/src` finds the reap-proof probes (`requireReap`, no deadline, no record read) and the lost-report probe, which now passes `context.deadline`.
- **What `performance.now()` mocking touches in the tests.** The guest's budget, the journal's read budget, the coordinator's `remainingMs`, the raw-output sink's cutoff and `awaitTrailer`'s limit. All are deadline arithmetic, and none spins on the clock advancing.
- **Siblings.** A reap-proof probe still sends no deadline. Nothing else sends a probe.

### Checks on the fixes

These ran on the merged working tree that became the round's commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 116 of 116 |
| `shared-vm-detail-budget` alone, three runs | 25 of 25 each time |
| `shared-vm-journal` alone, three runs | 31 of 31 each time |
| `pnpm test:intake` | 295, 114 and 1375, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

### VM runs at b405778c (bundled guest, merged with `main`)

The bundled `controlled-provider` runner was built from `b405778c`. `main`'s smoke now launches every turn through the VM's turn keeper, and `bench-agent-m1-local`'s keeper was already installed and open for Mitch's own runner image. The keeper takes each run's image and guest directory from its request, and a qualification run is one it is built to admit, so nothing was installed, reopened or restarted. The run held the shared VM lock and used the smoke's own isolated pairing and synthetic credentials.

- `smoke.sh` default mode: exit 0. The sealed Claude and Codex sessions and the synthetic session worker pass, with no `turn_end_field_dropped` or `journal_detail_unavailable` event.
- `journal-recovery.sh` against the candidate and `codec-controlled-fd99270a`: both pass.
- The personal `bench-*` containers' names, states and start times were unchanged. The keeper reported no runs left afterwards. Both test images were removed.

## 2026-12-11 — PR-D review round 8 (at f2bee992)

Three blocking findings, all introduced by this change. CI at `f2bee992` passed every job.

New rule from Mitch for VM runs: a smoke or `journal-recovery.sh` run goes through his shared turn keeper, so agents don't start one. They ask, with the exact commands, and he runs it when his `pnpm dev` is idle. Nobody installs, opens, closes, drains or restarts the keeper.

### Findings and fixes

1. **A late detail read could still be accepted.** `settledWithin` takes whichever callback runs first, and an I/O completion can run after the deadline yet before the overdue timer.
   - **Fix.** `endWithDetail` now keeps a read only if, when it returns, its deadline (`readEnds`, on the monotonic clock) hasn't passed and the signal hasn't ended. Otherwise it drops the record as `late`. This is the check `awaitTrailer` makes (`raw-output-trailer.ts`).
   - **Regression.** "a read that finishes after its deadline, before the overdue timer runs, is dropped as late". The clock is controlled and the timers are mocked, so they never run. With the read held, the clock moves to 121 ms of a 120 ms allowance, and then the I/O is released. The probe and the replay must give the outcome alone and log `late`. The mutation that drops the recheck fails it, returning the cause.
2. **The publication tests depended on real disk timing.**
   - The trace test and the opted-in bridge test now make the detail wait's own timer controllable (`detailTimers(t, { fire: false })`). Those timers never run, so the wait ends only when publication does. Every other timer, the bridge's included, keeps real time.
   - The rename is held as an explicit barrier until the guest is waiting.
   - Both trace events must exist before their order is compared.
   - Before the old-host replay, the opted-in test now replays the same entry with the field and checks that the cause comes back. Only then does it replay without the field and check the outcome alone, with the record never opened.
   - **Mutations.** If publication never reaches the record, both tests fail. If publication never completes, both fail.
3. **The docs promised more than the code.**
   - **Spec.**
     - The recovery scenarios now require that the coordinator sent its time left and that the record read fits its budget.
     - The unusable-record scenario applies only when the record is read.
     - The teardown scenarios name the keeper's removal after the relay's stop request.
     - The after-rename scenario adds that a VM crash before the directory sync can lose the name.
     - The near-deadline scenario promises only that no wait is added. The requirement says the same.
   - **README.**
     - 45 s is a ceiling that the turn's deadline can shorten, and the 12 s entry wait is bounded by the coordinator's own time left.
     - The relay's stop request, the keeper's confirmed removal (it lets any create in flight finish and records the removal phase before `docker rm -f`) and crash durability are told apart.
     - Late reads, including I/O that returns past its deadline, are logged as `late`. A skipped read logs nothing.
     - Field drops apply only when the record is read.
   - **ARCHITECTURE and `design.md`** say the same. The rule now reads "never drops or changes the outcome, and adds no wait inside the reserve", in place of promising that the host receives both frames.

### Impact check

- **Readers of the changed acceptance check.** `endWithDetail` is the only reader. The probe (`awaitRecordedEnd`) and the replay (`recordedEnd` through `journalEntry`) both go through it.
- **Sibling.** `awaitTrailer` already made the same check. The guest's write-side wait (`settledWithin` on publication) doesn't need it: whichever wins, the report goes out next, and a publication that finishes late is still on disk.
- **Wire.** Unchanged. Only the reader's acceptance of a record it has already read changed, so no VM run is needed this round, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 117 of 117 |
| `shared-vm-detail-budget` alone, three runs | 26 of 26 each time |
| `shared-vm-journal` alone, three runs | 31 of 31 each time |
| `pnpm test:intake` | 295, 114 and 1376, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |
| VM runs | none, as the wire is unchanged (above) |

## 2026-12-11 — PR-D review round 9 (at ef680324)

Four blocking findings, all introduced by this change. Timing tests and doc wording had each recurred for three rounds, so this round closes those classes rather than the individual cases.

### Structural changes

1. **One deadline helper (finding 1).**
   - `journal.ts` now has `detailDeadline(start, cap, ...limits)`, which computes the one absolute monotonic deadline of an optional I/O step, and `settledBy(task, deadline, signal)`, which replaces `settledWithin`. `settledBy` derives its timer's delay from that deadline, arms no timer once it has passed, and keeps a result only if the same deadline hasn't passed and the signal hasn't ended when the result arrives.
   - **Write wait.** The guest takes one reading, then `detailDeadline(now, 200, hostDeadline - 1000, cutoff - 1000)`.
   - **Read.** `endWithDetail` takes one reading, then `detailDeadline(start, 200, readBy)`. A deadline already passed starts no read and logs nothing. A read started in time that doesn't keep its result logs `late`.
   - No code adds an allowance to a second clock reading, which fixes the pause the reviewer reproduced.
   - **Regression.** "a pause between computing the read deadline and arming its timer only shortens the wait": the clock moves 10 ms just after the read takes its deadline, the timer gets 110 ms, and I/O returning at 125 ms of 120 is dropped as `late`, for both the probe and the replay.
2. **One test clock (finding 3).** `tests/support/detail-clock.ts` (`detailClock`) controls `performance.now()` and the timers `settledBy` arms, which run only when the test advances the clock. Every other timer, the bridge's included, keeps real time, and file bytes and framing stay real. Every test in `shared-vm-detail-budget` uses it. `shared-vm-journal` installs it before every test (`beforeEach`), so no record read races a live 200 ms timer. Only the held-I/O expiry tests advance the clock.
3. **The final frame at the guest's socket write (finding 2).** `traceFinalFrame` notes `final_frame` in the shared trace when the guest writes its final frame to its own socket, not when the peer reads it. The trace and opted-in tests assert that the directory sync completed before that write, and that both events exist. **Mutation:** a wait started without being awaited fails both, and all six held-write tests.
4. **Trimmed spec (finding 4).** The `processing-agent-sessions` delta now states observable rules:
   - the outcome is never dropped or changed by detail;
   - detail is recovered only when the coordinator sent its time left and the read fits its budget, and otherwise the outcome alone;
   - a skipped read logs nothing, while one that runs out logs `late`;
   - publication adds no wait inside the time the host needs for the final frame and any available trailer, and none without a deadline;
   - the documented losses (removal after the report, a VM crash before the directory sync).

   The scenarios that restated these as interleavings are collapsed: the two teardown, two publication-timing, late-peer, read-slowly, old-coordinator and old-host-replay scenarios, and the three field-rule scenarios. Crash points and budgets live only in `design.md` and the runbook. The `shared-vm-execution` delta and the runbook's post-rename case gain the read precondition.
5. **Restored** the trailing blank line in `openspec/changes/prepared-vm-guests/draft-design.md`, so the PR's diff no longer touches it.

### How each test controls its clock

`shared-vm-detail-budget` (every test on `detailClock`):

| Test | Clock |
| --- | --- |
| a detail deadline is the cap after its start, never past any limit | pure arithmetic |
| a bounded wait ends at its deadline, keeps only a result that beat it, and arms no timer without time | `detailClock`; advanced to 199 ms, then 200 ms; the clock is set past a second deadline before the task settles |
| a record whose {create, write, sync, close, rename, directory_sync} stalls waits its budget, then the report and trailer go out | `detailClock`; held I/O; advanced to 199 ms (no final frame written), then 200 ms |
| publication starts before the entry is closed, and a record in time precedes the report | `detailClock`, never advanced; the rename is released once the wait is armed |
| a guest whose {an older coordinator sends no deadline, the deadline is spent, the capture cutoff is spent} arms no wait and reports at once | `detailClock`, never advanced |
| a record whose setup throws leaves the report intact and rejects nothing unobserved | `detailClock`, never advanced |
| a failure inside the report reserve before the turn deadline waits for no record; ... before the capture cutoff still delivers its trailer; a failure with time to spare waits only what the reserve leaves | `detailClock`; the runner sets the clock to the failure's moment; a wait that is armed is advanced past by 200 ms; real bridge |
| the coordinator sends an opted-in guest its turn's time left, and the record is kept | `detailClock`, never advanced; the rename is released once the wait is armed; real bridge |
| a probe after a late lost report is told the turn's time left, and reads no record | `detailClock`, set to 100 ms before the turn deadline; real bridge |
| a record whose {open, read, close} stalls gives the outcome alone at the read budget | `detailClock`; held I/O; advanced to 199 ms, then 200 ms |
| a read with less than the budget left before its deadline gives up exactly then | `detailClock`; held I/O; advanced to 119 ms, then 120 ms |
| a read that finishes after its deadline, before the overdue timer runs, is dropped as late | `detailClock`; set past the deadline without running the timer, then the I/O released |
| a pause between computing the read deadline and arming its timer only shortens the wait | `detailClock` with one 10 ms step after the deadline's reading |
| a probe aborted while its record read is held answers at once from the outcome | `detailClock`, never advanced; only the abort ends the read |
| a late replacement peer answers from the outcome without reading the record | `detailClock`, never advanced |
| a record read in time is recovered by the probe and the replay | `detailClock`, never advanced; only the read's I/O ends it |

`shared-vm-journal`: every test runs with `detailClock` installed by `beforeEach`, never advanced, so each record read ends by its own I/O. In addition:

- The three entry-wait tests also enable `t.mock.timers` for the probe's poll and signal: "an abandoned entry still requires reconciliation", "another command's entry requires reconciliation at once" and "a probe stops waiting when its signal ends".
- The three "a guest killed ..." tests run the writer in a child process, which publishes without a read budget (`journalTurnEnd`). The recovery reads afterwards are in this process.
- "the deployment scripts load the journal with Node type stripping" runs `journalTurn` in a child process; it reads no record.
- The other tests use only real file bytes and gates, with no time-based assertion.

### Mutations

Each mutation was applied to a backed-up source, `shared-vm-detail-budget` run with a 15 s per-test timeout, and the source restored and checked with `cmp`.

| Mutation | Fails |
| --- | --- |
| The write wait is started without being awaited | the trace test, the opted-in test and the six held-write tests |
| The read's deadline is re-derived from a second clock reading | the pause test |
| `settledBy` keeps any result that settles | the `settledBy` test, the pause test and the late-I/O test |
| The coordinator sends no `deadline_ms` | the opted-in test and the time-to-spare test |
| The probe ignores the turn's deadline | the late lost report test |
| The reader ignores `readBy` | six tests, including the late peer, the 120 ms allowance and the pause |
| The guest ignores the host's deadline | the reserve test, the time-to-spare test and the spent-deadline test |

### Impact check

- **Callers of the replaced helpers.** `git grep -n -E "settledWithin|detailBudgetMs|settledBy|detailDeadline" -- intake-server` finds only `journal.ts` (the read and the definitions), `guest-turn.ts` (the write wait) and the budget tests.
- **Sibling.** `awaitTrailer` already rechecks one deadline taken once.
- **Wire.** Unchanged: the deadlines are computed from the same fields. No VM run was needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 118 of 118 |
| `shared-vm-detail-budget` alone, three runs | 27 of 27 each time |
| `shared-vm-journal` alone, three runs | 31 of 31 each time |
| `pnpm test:intake` | 295, 114 and 1377, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check` and `openspec validate --strict` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D review round 10 (at 991fcb86)

Five blocking findings, all introduced by this change. CI at `991fcb86` passed. Mitch's decision: fix all five, and keep reviewing until a round finds nothing this PR introduced.

The finding already on `main` is filed as #623 (Medium): the inherited startup-timeout PG tests raise a native admission timeout from a `synthetic-session/1` driver. It is left as is, with `TODO(#623)` at both sites in `tests/integration/pg/agents/startup-timeouts.test.ts`, and it is an open item here.

### Findings and fixes

1. **Detail could be used after its deadline.** `endWithDetail` now checks the deadline and the signal again after `settledBy` returns, then hashes, parses and decodes in the same synchronous run, with no `await` between that check and acceptance. **Regression:** "a pause after the read is checked, before its fields are used, drops it as late". `settledBy` reads the clock a millisecond before the deadline, and the clock then steps 6 ms past it before the fields are used; the probe and the replay must both give the outcome alone with `late`. Dropping the final check fails it.
2. **Positive recovery tests raced publication and live I/O.**
   - The two raw-output tests and the five `shared-vm-turn-end` tests that read a record now run on `detailClock`.
   - In each negotiated original turn, the guest's wait can end only when publication does, which establishes publication before the probe.
   - The raw-output probe test's original turn models a coordinator that sends no time left. It stays unnegotiated, and a new `publicationBarrier` (`tests/support/detail-clock.ts`) holds the probe until the record is at its final name.
3. **Resume fixture.** The `resume_unavailable` probe row now runs a turn that resumes (`resume: 'fixture-session'`), since only a resumed turn produces it (`session-adapters.ts:135–136, 353–354`). `coordinatorReadsProbe` asserts that the probe resends `resume`, and that the other rows have none.
4. **Docs.**
   - The PG replay comment now describes a negotiated replay through the unchanged final-frame decoder, and says an older coordinator's replay gets the outcome alone.
   - Task 6.2.4 matches.
   - A missing record is silent only when its absence is established within the read budget. A look for it that runs out first logs `late`. This is reflected in the spec's "No record" scenario, task 6.2.1, design's Read bullet and ARCHITECTURE.
5. **Test hooks in production code.**
   - `temporaryName` is gone from the journal's options and the guest's. The setup-failure regression now faults `crypto.randomBytes` at the test boundary, only when `publishDetail` calls it, with `syncBuiltinESMExports` so `journal.ts`'s named import sees the mock. Publication runs on its real path.
   - **Other options only tests set.** `git diff origin/main...HEAD -- intake-server/src` for added optional parameters and defaults:
     - `AwaitOptions.pollMs` is removed; the tests use the 100 ms default, on their controlled clocks.
     - `journalEnvelope`'s `report` parameter is removed; nothing set it.
     - **Kept, as boundary seams:**
       - `GuestTurnOptions.journalFiles` (renamed from `journalIo`) and `JournalOptions.files`, the file-system boundary the design's task 6 planned.
       - The codec readers' `report` parameters (`readJournalDetail` and the readers on `main`), the codec's logging sink.
     - **Kept, as production inputs:** `SessionDriverContext.deadline`, `probeTerminal`'s `turnDeadline` and `JournalOptions.readBy`.

### Tests that read a detail record, and their clock

The search covered each test in the PR's changed test files (`git diff --name-only origin/main -- tests`) whose body uses `HOST_BUDGET`, `deadline_ms`, `readBy`, `awaitRecordedEnd`, `recordedEnd`, `journalTurnEnd` or the journal tests' read helpers.

- **`shared-vm-detail-budget`.** All 13 matching tests are on `detailClock` (a `for` loop counts as one).
- **`shared-vm-journal`.** All 27 matching tests are on `detailClock`, through `beforeEach`.
- **`shared-vm-raw-output`.** Both matching tests are on `detailClock`: the probe of a turn asked for its trailer (with `publicationBarrier`), and the replay to a completed entry.
- **`shared-vm-turn-end`.** Five matching tests are on `detailClock`: the isolated memory kill, the guest's final frame and probe answer, the probe that waits for an entry, the resent command, and the replayed admission timeout. Two stay on real time:
  - "the supervisor's reading of each worker frame" matched only because the next test's helper follows it in the file; it reads no record.
  - "a probe of an abandoned entry ends with the coordinator's connection" reads no record (the entry is incomplete), and needs a real TLS close.
- **Process and PG tiers.** `intake-server/tests/system/process/agents/shared-vm-terminal` calls `recordedEnd` without an envelope, which reads no record. `intake-server/tests/integration/pg/agents/startup-timeouts` decodes injected frames.

### Impact check

- **Readers of the acceptance change.** Only `endWithDetail`, which serves the probe and the replay.
- **Siblings.**
  - The write wait is unaffected: it doesn't use the record, only waits for it.
  - `awaitTrailer` reads its frame and returns within one check.
- **Wire.** Unchanged, so no VM run is needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 119 of 119 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 28, 31, 21 and 17 of each, all passing every time |
| `pnpm test:intake` | 295, 114 and 1378, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D review round 11 (at c549b4a0)

Five blocking findings, all introduced by this change. Two items were already on `main`:

- `proposal.md`'s replay sentence, which still described the original plan. It is fixed here.
- #623, which is marked `TODO(#623)`.

### Findings and fixes

1. **Arming the timer could extend the wait (High).** `settledBy` now rechecks the absolute deadline right after arming its timer. If time slipped by a millisecond or more, it clears the timer and arms it again for what is left. If nothing is left, it settles at once as late. A timer's delay therefore never outlives its deadline.
   - **Regression:** "a pause between sampling the clock and arming the timer never carries the wait past its deadline". A slip past the deadline settles at once without the timer. A 30 ms slip re-arms for 70 ms, and the wait ends at the deadline (pending at 99 ms of 100, settled at 100).
   - **Mutation:** without the recheck, it fails.
2. **Acceptance after validation.** `endWithDetail` now takes the digest the entry was validated with (`recordedEnd` and `awaitRecordedEnd` compute it once), so the command isn't serialized and hashed again. The final deadline and signal check now comes after parse and decode, at the point the fields are accepted. Drop events from a record that is read but then rejected as late are still logged, since they describe the record.
   - **Regression:** "a deadline crossed while the record is being decoded drops it as late". The read and the check both meet the deadline at 119 ms, then decoding moves the clock to 121 ms. The probe and the replay must give the outcome alone with `late`.
   - **Mutation:** with the final check before parse and decode, it fails.
3. **The pending-entry tests didn't establish the incomplete read.** A new `watchingEntry` (`tests/support/detail-clock.ts`) goes through the journal's file-operations seam and resolves once a reader has read the entry without its outcome line. The three pending-entry tests now:
   - wait for that read, and check the probe hasn't answered;
   - append the outcome, or let the turn finish;
   - tick the probe's mocked poll clock by `ENTRY_POLL_MS`, now exported, and check that the next read answers.

   The tests are "a probe that arrives before the outcome line waits for it", "a probe that arrives while the turn still runs" and the guest-level "a probe waits for an entry its original guest is still completing". **Mutation:** a guest that refuses incomplete entries fails all three.
4. **The near-cutoff trailer test raced live 500 ms timers.** `detailClock(t, { trailerTimers: true })` also holds the guest's `RawOutputSink.take` and the coordinator's `awaitTrailer` timers to the clock, so real frames decide the trailer. The near-deadline bridge tests use it, and the trailer test asserts those timers were held.
5. **Docs.**
   - Task 6's outcome, task 6.2.1 and design's test plan limit the no-file claim to failures before publication. After the rename, recovery uses whatever valid record remains.
   - `proposal.md` now says an older coordinator's replay gets the outcome alone.

### Live timers the PR's tests still depend on

Search: `git diff origin/main...HEAD -U0 -- intake-server/tests` and the working tree, for added `setTimeout(`, `AbortSignal.timeout(`, `delayMs(` and `delay(`. Real-time timers that remain:

| Where | Timer | Why it is safe |
| --- | --- | --- |
| `shared-vm-journal`, `probed()` | `AbortSignal.timeout(300)` | It is only a ceiling. A complete entry answers on the first read. The tests that probe an entry that never completes (a partial outcome line, another command's entry) must reject, which they do at the timeout or at once; the timer can't change their answer. |
| `shared-vm-journal`, the two pending-entry tests | `AbortSignal.timeout(10_000)` | A ceiling. The order comes from `watchingEntry` and mocked poll ticks. |
| `shared-vm-journal`, the abandoned-entry test | `setTimeout(bound.abort, 200)` | Mocked: it runs under `t.mock.timers`. |
| `shared-vm-detail-budget`, `tracedFiles(…, holdEntryClose)` | `delayMs(2000)` | A fallback only a wrong order reaches: the record opens before the entry's close is even entered. Without it, the mutation would hang rather than fail. |
| `shared-vm-turn-end`, the abandoned-probe test | `setTimeout(300)`, then `Date.now()` under 2 s | It needs a real TLS close. The entry never completes, so the sleep can't change the answer, and the alternative to the close is the guest's 12 s wait. |
| `intake-server/tests/system/process/agents/shared-vm-terminal`, the probe tests | `AbortSignal.timeout(30000)` as the turn's signal | A ceiling for a turn whose peer answers at once. |
| `tests/support/vm-hops.ts`, `pairedGuestSocket` and `connectGuest` | a 10 ms accept poll, and `secureConnect` | Waits for a connection; no assertion depends on their length. |
| The bridge's `TIMING` (peer waits of 1.5–5 s) | coordinator peer waits | Every bridge test provides its peer before or during the wait. |

### Impact check

- **Callers of the changed functions.** `recordedOutcome` (now digest-based) is called by `recordedEnd` and by `journalTurn`'s replay path, which computes the digest itself. `endWithDetail` is called by `recordedEnd` and `awaitRecordedEnd`. `settledBy` is called by the write wait and the read.
- **Sibling.** `awaitTrailer` (`main`'s code, unchanged here) arms once and rechecks its deadline when a frame arrives. A slip before its timer is armed can only delay its giving up. A frame that arrives late is still dropped, and nothing waits on it inside a host deadline, as the detail wait does.
- **Wire.** Unchanged, so no VM run is needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 121 of 121 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 30, 31, 21 and 17 of each, all passing every time |
| `pnpm test:intake` | 295, 114 and 1380, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D review round 12 (at 52005472)

Five blocking findings, all introduced by this change. The reviewer accepted `ENTRY_POLL_MS` as a production constant. No test now imports it, so it is no longer exported.

### Findings and fixes

1. **A spent deadline after arming could leave the timer live.** `settledBy` now checks for a spent deadline first: with `left <= 0` it clears the timer and settles as late. Only then does it apply the timer-granularity tolerance: a slip of a millisecond or more re-arms the timer for what is left, and a smaller slip is left to the live timer. The comment in `journal.ts` documents that the live timer can then fire up to a millisecond past the deadline, below a timer's own granularity, and that a result in that millisecond is still refused by the acceptance check.
   - **Regression:** a fractional case, 0.5 ms left and a 0.75 ms slip, now settles at once.
   - **Mutation:** with the tolerance applied before the spent check, the wait never settles, and the test times out.
2. **The pending-entry tests could pass without a poll waking the reader.** A new `pollClock` (`tests/support/detail-clock.ts`) intercepts `awaitRecordedEnd`'s poll at the `timers/promises` boundary (`syncBuiltinESMExports`). Each poll registers there and resolves only when the test fires it, or rejects when its signal ends.
   - The three pending-entry tests now gate on the poll being armed (`polls.armed(1)`) and check that the reader read the entry once and hasn't answered. They then complete the entry, fire the poll, and require the second read and the answer with the signal never aborted.
   - The cancellation test reuses the gate: abort interrupts an armed poll, and no poll ever fires.
   - The abandoned-entry test fires three polls, each rereading the incomplete entry and arming another, and then ends the signal while a poll is armed.
   - **Mutation:** a poll armed but never woken, so only the abort rereads, fails the three pending-entry tests and the abandoned-entry test. The cancellation test still passes, as it should.
3. **Complete-entry tests raced a live 300 ms abort.**
   - `probed()` now uses a signal that never ends, so a complete entry's answer can't be cut short by a stalled read.
   - The three tests that probe an entry which never completes use `probedUntilAbandoned`: it waits for the probe to arm its poll, then aborts explicitly.
   - The "another command's entry" test uses a signal that never ends, and checks that no poll was armed.
   - **Correction:** the round-11 timer table said `probed()`'s `AbortSignal.timeout(300)` couldn't change a complete entry's answer. That was wrong: a primary read stalled past 300 ms would end the signal, and the record wouldn't be read. That timer is gone.
4. **The trailer-timer proof could count the wrong timers.** `detailClock`'s trailer timers are recorded by origin: the coordinator's `awaitTrailer`, the guest's `take` (called from `serveGuestTurn`), or any other `take`. The near-cutoff test requires an `awaitTrailer` registration and a guest `take`.
   - **Mutation:** when `awaitTrailer` isn't intercepted, the test fails.
5. **Docs.**
   - The design's test plan splits the kill-during-publication case at the rename. Before it, the entry recovers its outcome alone. After it, with the VM up, a reader with time recovers the record.
   - The runbook and the design's crash points say the publication outlasted the wait it had (at most 200 ms, less or none near the host's deadline or without one), not "200 ms".

### Gates and live timers in the PR's tests, after this round

Search: the PR's changed test files and `tests/support/detail-clock.ts`, for `ioSettled()`, `setImmediate` and `AbortSignal.timeout(`.

| Where | What | Status |
| --- | --- | --- |
| `shared-vm-detail-budget`, the `settledBy` tests | `ioSettled()` before "still waiting" | A negative check only. The controlled timer isn't due, so nothing can settle it. Every positive check now awaits the promise itself, under a clock that only the test advances. |
| `shared-vm-detail-budget`, held-write and held-read tests | `ioSettled()` before "no report yet" or "still reading" | A negative check only. The I/O is held and the timer isn't due. The next step is the test advancing the clock, which doesn't depend on the turns. |
| `shared-vm-detail-budget`, the setup-throw test | one `setImmediate` before asserting no unhandled rejection | A negative check, after the turn has finished serving. The publication task rejected during the commit, many turns earlier. |
| `shared-vm-journal`, `shared-vm-turn-end` pending-entry and abandoned tests | were `ioSettled()` gates and mocked `setTimeout` ticks | Replaced by `pollClock` registration gates. |
| `shared-vm-journal`, `probed()` | was `AbortSignal.timeout(300)` | Replaced by a signal that never ends; explicit aborts in `probedUntilAbandoned`. |
| `shared-vm-journal`, the two pending-entry tests | were `AbortSignal.timeout(10_000)` | Replaced by signals that never end. |
| `intake-server/tests/system/process/agents/shared-vm-terminal` probe tests | `AbortSignal.timeout(30000)` as the turn's signal | A ceiling. The peer answers at once, and the abort can only turn a passing test into a timeout, never into a wrong answer. |
| `tests/support/vm-hops.ts`, `coordinatorContext` | `AbortSignal.timeout(10_000)` | The same kind of ceiling, for bridge tests whose peers answer at once. |
| `shared-vm-turn-end`, the abandoned-probe test (updated in round 13) | was `setTimeout(300)`, then `Date.now()` under 2 s | Now gated on `polls.armed(1)`, with the guest's 12 s `AbortSignal.timeout` held to a signal that never ends, so only the real TLS close ends the armed poll; no elapsed check. |
| `shared-vm-detail-budget`, `tracedFiles(…, holdEntryClose)` (updated in round 13) | `setTimeout(2000)` fallback | Reached only by a wrong order, and cleared once the record opens, so it no longer outlives the check. |
| `shared-vm-raw-output` (3) and `shared-vm-turn-end`'s worker helper | `AbortSignal.timeout` | `main`'s tests and helper, unchanged here. They read no detail record. |

### Impact check

- **`settledBy` callers.** The write wait and the read. Both now see a spent deadline settle at once.
- **`awaitRecordedEnd`'s poll.** Unchanged in production; only the tests hold it.
- **Wire.** Unchanged, so no VM run is needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 121 of 121 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 30, 31, 21 and 17 of each, all passing every time |
| `pnpm test:intake` | 295, 114 and 1380, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D review round 13 (at b0379712)

Four blocking findings and one Low, all introduced by this change. All five are fixed.

### Findings and fixes

1. **The TLS-close test could pass without the close ending the probe.**
   - It now gates the close on `polls.armed(1)`. It holds the guest's own 12 s `AbortSignal.timeout` (a call from `serveGuestTurn`) to a signal that never ends, so only the real TLS close can end the armed poll. It checks that no poll fired.
   - The elapsed-time check is gone. The round-12 timer table above is updated.
   - **Mutation:** a guest that rejects the digest-only entry at once never arms the poll, and the test fails.
2. **The trailer fixtures paired a frame-limit failure with a capture it can't produce.** The recorder-backed fixture moved to `tests/support/frame-limit.ts` (`frameLimitFailure`). Both raw-output trailer tests now use its failure and record. The tests that pair a failure with a capture, from the PR's test diff (`leaves(`, `trailerSource(`, `capture()`, records):
   - `shared-vm-detail-budget`'s `failsWithRecord`: the recorder-backed pair.
   - `shared-vm-raw-output`, "a probe of a turn asked for its trailer ..." and "a command replayed to its completed entry ...": the recorder-backed pair, as of this round.

   No other test the PR adds or changes pairs one.
3. **The simulated peers returned detail with a greeting no detail-capable guest sends.**
   - `intake-server/tests/system/process/agents/shared-vm-terminal`'s `settledFrom` and `shared-vm-turn-end`'s `coordinatorReadsProbe` now greet as an upgraded peer (`deadline_ms: true`, as in `guest-turn.ts`'s greeting) by default. A separate legacy peer, with no `deadline_ms`, serves the outcome-only rows.
   - Each checks that an upgraded peer receives the turn's time left beside the command and a legacy one none, and that the probe's `inspectTerminal` names the recorded command without `deadline_ms`. `coordinatorContext` now carries a turn deadline.
   - **Mutation:** a coordinator that records the deadline inside the command fails the probe-answer test and the Codex test.

   Simulated peers the PR adds or changes:

   | Peer | Version | Why |
   | --- | --- | --- |
   | `intake-server/tests/system/process/agents/shared-vm-terminal`, `settledFrom`, the detail rows | upgraded | They return a cause or provider error |
   | `intake-server/tests/system/process/agents/shared-vm-terminal`, `settledFrom`, the outcome-only row | legacy | An older guest's answer |
   | `intake-server/tests/system/process/agents/shared-vm-terminal`, the first test's replay peers | legacy | They journal and answer the outcome alone (`journalTurn`, `recordedEnd` without an envelope) |
   | `shared-vm-turn-end`, `coordinatorReadsProbe` | upgraded, with legacy for the outcome-only row | As above |
   | `shared-vm-turn-end`, `coordinatorReadsFinal` | as on `main` | A first report's detail doesn't depend on the deadline field (PR-C) |
   | `shared-vm-detail-budget`, the opted-in test's peer and the late lost report's turn peer | upgraded | They stand for a guest that journals detail; the late peer journals the command without the deadline |
4. **The reserve was described as guaranteeing delivery.** The `DETAIL_REPORT_RESERVE_MS` comment and design's values bullet now describe it as the time optional publication leaves for the final frame and the trailer. It bounds what publication can take from them; delivery still depends on the transport.
5. **(Low) Stray timer.** The trace test's 2 s fallback is cleared once the record opens.

### Impact check

- **`coordinatorContext`'s new deadline.** It reaches only peers that offer `deadline_ms`; `main`'s bridge tests greet without it, so their commands are unchanged.
- **The frame-limit fixture.** It runs a real child on each call: once in the budget file, and once in each of the two raw-output trailer tests.
- **Wire.** Unchanged, so no VM run is needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 121 of 121 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 30, 31, 21 and 17 of each, all passing every time |
| `pnpm test:intake` | 295, 114 and 1380, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900`, `intake-server/tests/system/process/agents/shared-vm-terminal` included | 65 of 65 |

## 2026-12-11 — PR-D review round 14 (at 6e363f63)

Three blocking findings, all introduced by this change. There were no runtime blockers.

### Findings and fixes

1. **The late-probe test passed if the coordinator omitted the deadline on probes.**
   - The replacement peer is now a fake upgraded probe peer. The test reads the probe it is actually sent and asserts `{ inspectTerminal: command, deadline_ms: 100 }`: the turn's 100 ms left, not the probe's own 45 s. It then hands that packet to a real guest, keeps the no-read assertion, and relays the outcome-only answer back.
   - **Mutation:** a coordinator that omits the field only on probes fails it.
2. **The near-cutoff integration test gave both limits the same value.**
   - The capture cutoff is now set as the session runner sets it, 2 s before the turn deadline (`session-runner.ts:266, 1371`). The failure lands 2500 ms before the deadline: 500 ms before the cutoff, inside the report reserve, and well outside it before the turn deadline. With the rename held, the test requires no publication wait and a delivered trailer.
   - The `nearDeadline` helper now relays the turn through a fake upgraded peer (greeting with `deadline_ms` and `raw_output`). That peer asserts the command's `deadline_ms` and `raw_output.cutoff_ms` on that hop, then hands the command to a real guest and relays its frames back.
   - **Mutations:**
     - a guest that ignores the cutoff fails the trailer test and the spent-cutoff test;
     - a coordinator that sends no turn deadline fails the three near-deadline tests and the opted-in test.
3. **The runbook treated a sent report as a received one.** The runbook's after-report case and the design's crash points now separate the two:
   - **Received.** The normal teardown after the coordinator received the report loses only the record.
   - **Sent, not received.** If the connection dropped after the guest wrote the report but before the coordinator read it, the relay tears the guest down the same way (`relay.mjs` requests the stop on any close; `frames.ts` confirms only the local write). The coordinator probes, and with the record lost it recovers only the outcome.

### Tests that assert a deadline or cutoff effect

Each must use values that tell the limits apart, and assert the field on the hop it names:

| Test | Values | Field on the hop |
| --- | --- | --- |
| a detail deadline is the cap after its start, never past any limit | each limit alone (80, 40, spent) against a 200 cap | pure arithmetic, no hop |
| the `settledBy` tests | deadlines passed directly | no hop |
| a record whose {step} stalls waits its budget | deadline 30 s and cutoff 10 s, both far past cap plus reserve, so only the 200 ms cap applies (one 200 ms wait) | the test sends the command to the guest itself, fields included |
| a guest whose {no deadline, spent deadline, spent cutoff} arms no wait | each case leaves only one limit binding (cutoff 10 s or deadline 30 s for the other) | the test sends the command to the guest |
| a failure inside the report reserve before the turn deadline | 999 ms left, no capture | `deadline_ms` asserted on the command the coordinator sends |
| a failure inside the report reserve before the capture cutoff | 500 ms to the cutoff, 2500 ms to the deadline | `deadline_ms` and `raw_output.cutoff_ms` asserted on the command |
| a failure with time to spare waits only what the reserve leaves | 1080 ms left, so 80 ms against the 200 ms cap | `deadline_ms` asserted on the command |
| the coordinator sends an opted-in guest its turn's time left | 60 s left, the cap applies | `deadline_ms` asserted on the command |
| a probe after a late lost report | turn 100 ms left against the probe's 45 s | `deadline_ms: 100` asserted on the probe |
| a late replacement peer answers from the outcome without reading the record | 100 ms, under the 250 ms answer reserve | the test sends the probe to the guest |
| the read-budget tests (held reads, the 120 ms allowance, a read past its deadline, the two pauses) | 120 ms `readBy` against the 200 ms cap, or the cap alone | journal-level, no hop |
| `shared-vm-turn-end`, `coordinatorReadsProbe` (as of this round) | the context's turn has 10 s, the probe 45 s | the command's `deadline_ms` is at most 10 s; the probe's `deadline_ms` is at most 10 s (the turn's), not 45 s |
| `intake-server/tests/system/process/agents/shared-vm-terminal`, `lostReport` (as of this round) | the runner's turn has 15 min, the probe 45 s | the command's `deadline_ms` is over 45 s and at most 15 min; the probe's is at most 45 s (its own) |

### Impact check

- **The relay in `nearDeadline`.** It passes the real guest's frames through unchanged: the final frame, then the trailer when the turn captures. The coordinator and guest code under test are unchanged.
- **Wire.** Unchanged, so no VM run is needed, and none was started.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 121 of 121 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 30, 31, 21 and 17 of each, all passing every time |
| `pnpm test:intake` | 295, 114 and 1380, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The six PG and process files and `intake-server/tests/system/process/agents/shared-vm-raw-output`, each under `timeout 900` | 65 of 65 |

## 2026-12-11 — PR-D merge of main (#629)

#576 conflicted with `main` again. `main` (`4f8154b9f`) brought #629, "bound raw output work so it can't delay or crowd out a turn", and nine other changes. Two files conflicted.

### Conflict resolutions

| File | What `main` (#629) wanted | What this PR wanted | What was kept |
| --- | --- | --- | --- |
| `shared-vm/guest-turn.ts`, the end of `serveGuestTurn` | Finalize the raw-output record (`rawOutput.take()`) only after the final frame is sent, so nothing the record needs runs ahead of the outcome. Discard the record if the final frame's send fails. | Commit the outcome with `commitTurnEnd`, then wait for the detail record within `detailDeadline` (200 ms at most, ending `DETAIL_REPORT_RESERVE_MS` before both the host's deadline and the capture cutoff) before the final frame. Until now this PR also started `take()` before that wait. | Both rules. `commitTurnEnd`; discard on a replay; the bounded detail wait; the final frame, with `main`'s discard on a failed send; then `take()` and the trailer. The final frame still precedes the trailer. Only the record's finalization moved, from before the detail wait to after the final frame, as #629 requires. |
| `session/session-runner.ts`, the turn's `RawOutputSink` | Decide once whether the turn captures (`capturesRawOutput`, from `rawOutputWriter.running()`). | Compute the turn deadline once (`deadlineAt`), shared by the sink's cutoff and `SessionDriverContext.deadline`. | `main`'s `capturesRawOutput` decision, with the sink's cutoff at `deadlineAt - RAW_OUTPUT_CUTOFF_RESERVE_MS`, the same instant the context's deadline counts from. |

One test helper followed #629's new `trailerSource` signature. The budget test's provider runner now hands its sink a plain source (`{ provider, finalize }`), as `main`'s raw-output tests do.

### How the two bounds compose

The design's "How the detail wait composes with the raw-output bounds (#629)" bullet records this. Review round 15 split the guest's sequence from the host's.

On the guest, in order:

1. The detail wait: at most 200 ms, ending at least 1000 ms before both the cutoff and the deadline.
2. The final frame.
3. The guest's `take`: at most 500 ms, never past the cutoff.
4. The trailer.

On the host, the coordinator's `awaitTrailer` starts once the runner takes the record, after the final frame settles the turn: at most 500 ms, never past the cutoff. It can run alongside the guest's `take`, so the host's timer can expire while the guest is still finalizing. That overlap is #629's, not this PR's.

The detail wait can't reach the last second before the cutoff, and #629's waits all come after the final frame, so neither consumes the other's reserve.

### What the guest sends, and when

- **Unchanged:** the greeting, and the order of frames (final frame, then trailer).
- **Changed:** when the guest's record is finalized. It now starts only after the final frame is sent, so on a capturing turn the trailer follows the final frame by up to the guest's 500 ms `take` wait. Before, finalization overlapped the detail wait.

The change comes from #629's rule. Its composition with the detail wait ran on a VM in round 15, at `3fe7da45` (see that round).

### Checks on the merge

These ran on the merged working tree that became the merge commit:

| Check | Result |
| --- | --- |
| The focused fast files (nine) | 129 of 129 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 30, 31, 29 and 17 of each, all passing every time |
| `pnpm test:intake` | 327 and 114 passing; 1468 of 1469 in the third suite |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 107 of 107 |

The one `pnpm test:intake` failure was `raw-output-capture`'s "a partial line is counted when the turn is cancelled": its record came back empty under the full suite's load. It is `main`'s test, last changed in #362. This PR's tree is identical to `main` for that test and the code it exercises (`raw-output.ts`, `child.ts`). Run alone, it passed three times in a row. No issue covers it yet; it is reported to the coordinator as a possible known issue already on `main`.

A second `pnpm test:intake` on the pushed merge commit (`4a49b72df`) passed in full: 327, 114 and 1469.

## 2026-12-11 — PR-D review round 15 (at 3fe7da45)

The review found the merge resolution sound. It found four blocking findings, all introduced by this change and all in tests and docs. There were no runtime blockers.

### VM run at 3fe7da45

Mitch approved this run. It ran on `bench-agent-m1-local` under the VM lock, using a bundled `controlled-provider` runner built from `3fe7da45` (`bench-intake-runner:journal-3fe7da45-controlled`). The smoke used its own isolated pairing and synthetic credentials, with `INTAKE_VM_STATUS_FORWARDING=0`, and there was no `pnpm dev`.

| Run | Result |
| --- | --- |
| Bundled smoke, default mode | passed: the sealed Claude and Codex sessions, and the synthetic session's answer and resume (the subscription cases skip in this mode) |
| Bundled smoke, `raw-output` mode | passed: the Claude VM tool turn and the Codex subscription tool turn each stored their record |
| `journal-recovery.sh` on the candidate image | passed |
| `journal-recovery.sh` on the previous image (`codec-controlled-fd99270a`) | passed |
| `turn_end_field_dropped`, `journal_detail_unavailable` or `raw_output_dropped` in either smoke log | none |

The default mode runs no capturing turn. The `raw-output` mode does, so it was run too. In that mode both capturing turns delivered their trailer within the guest's 500 ms `take`, after the final frame, and stored the record.

Throughout the run:

- **The keeper** was untouched. `bench-turn status` read the same before and after: open, the same digest, and no runs.
- **The personal `bench-*` services** kept the same start times.
- **The images** were removed from the VM afterwards, and the lock was released.

### Findings and fixes

1. **Nothing pinned when capture finalization starts.**
   - A new guest test, "capture finalization starts only once the final frame is written", spies on `RawOutputSink.take`. It holds publication, then holds the final frame's write callback while the frame is already on the wire. At each point, it asserts that `take` hasn't started.
   - A second test rejects the final write without closing the socket. It asserts the record is discarded and never taken, and that the socket is still open, so the close handler can't stand in for the discard.
   - **Mutations:**
     - starting `take` before the detail wait fails both tests;
     - starting it before the write is confirmed fails both tests;
     - removing the discard on a failed send fails the second test.
2. **Held-publication tests raced a live capture timer.** Every guest test in `shared-vm-detail-budget` and `shared-vm-raw-output` that requires a trailer now runs with `trailerTimers: true` and asserts that it held the guest's `take` timer. The review named three groups: the stalled-step tests, the no-wait tests, and the probe and replay tests in `shared-vm-raw-output`. The same applies to two more found by search: the publication-order test and the setup-throw test. Every remaining `detailClock(t)` test was checked by a search for trailer, `raw_output` or `guestTurn` in its body, and none requires a trailer.
3. **The process tier's combined-field peer sent a pair no guest produces.**
   - Claude's failed result carries a provider error and no cause (`session-adapters.ts:290–297`), and the turn's latch keeps one failure (`turn-error.ts:143–160`). So the pair moved to an injected decoder test in `shared-vm-turn-end-codec`, "a probe answer with both fields settles as a final frame with them would (injected)". It compares the two decoded turn ends and their stored category, code, provider error and causes.
   - The process tier keeps the two produced single-field cases and the neither case.
   - Task 6.2.2 and the design's test section now describe the split.
4. **Docs.**
   - The design's composition bullet and this file's merge section now give the guest's sequence and the host's separately. They say the host's 500 ms trailer wait can start, and expire, while the guest is still in its own `take`.
   - The design and the runbook now say `deadline_ms` goes on terminal-outcome probes only. A removal-proof probe carries `requireReap` instead (`coordinator.ts`, the probe send).

Out of scope and already filed, and left alone: #642 (the inherited guest-finalization test allows 1 s for the final frame) and #641 (the intermittent cancelled-partial-line test).

### Impact check

- **Production code** is unchanged this round, so no new VM run is needed. The VM run above used `3fe7da45`, whose production code is the same.
- **Spying on `RawOutputSink.prototype`** is scoped to the two new tests through `t.mock`, which restores it when each test ends.
- **`heldFinalWrite`** wraps only the first write that holds a final frame. Writes before it (the greeting) and after it (the trailer) pass through.
- **Removing the combined-field process test** also removed its only helper, `finalReport`. Nothing else in the file used it.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 32, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm test:intake` | 327, 114 and 1472, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict` and `pnpm test:known-issues` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 106 of 106 (one fewer than before: the combined-field process test moved to the codec file) |

## 2026-12-11 — PR-D review round 16 (at bf4b343e)

Three blocking findings and two Low items, all in tests and docs. There were no runtime blockers.

### Findings and fixes

1. **The near-cutoff test raced `trailerSource`'s expiry timer.**
   - `detailClock`'s `trailerTimers` mode now also holds the source's cutoff expiry (`raw-output-trailer.ts`, `trailerSource`), with origin `trailerSource`.
   - Held timers now support `unref`, `ref` and `hasRef`, since the source calls `unref`.
   - The near-cutoff trailer test asserts that it held all three: the guest's `take`, the source's expiry, and `awaitTrailer`.
   - **Search:** every `setTimeout` in `raw-output.ts` and `shared-vm/raw-output-trailer.ts`. There are three: `RawOutputSink.take`, `awaitTrailer` and `trailerSource`'s expiry. `nextCaptureUnit` and `nextTask` use `setImmediate`, which isn't a deadline.
   - **This PR's tests that need a trailer:**
     - the guest-only tests in `shared-vm-detail-budget`;
     - the probe and replay tests in `shared-vm-raw-output`;
     - the near-cutoff test.
   - The guest-only tests and the two `shared-vm-raw-output` tests run only the guest's `take`, which is held and asserted. Only the near-cutoff test runs the coordinator side, and it holds and asserts all three. No other test this PR adds or changes reads a trailer (searched for `raw_output`, `rawOutput` and `trailer` in `shared-vm-turn-end`, `shared-vm-journal` and `intake-server/tests/system/process/agents/shared-vm-terminal`). `main`'s own raw-output tests are unchanged here.
   - **Mutation:** a clock that doesn't hold `trailerSource` fails the near-cutoff test.
2. **The crash tests could pass without a kill.**
   - The journal writer fixture now arms a referenced timer at its step, so it stays alive until it is killed.
   - The parent asserts that `kill` reached a running writer and that the exit was by `SIGKILL`. It also reaps the child in `finally`.
   - **Mutation:** the writer exits on its own at its step, and a detached shell announces the step 300 ms later, so the exit always comes first. It fails all three crash tests at the new guard, in three of three runs. Without the delayed announcement, the parent's kill usually won the race.
3. **The spec promised an immediate trailer near the cutoff.** The scenario now says the guest adds no wait for the record and sends its final frame at once, and that any trailer follows under the existing capture bounds.
4. **(Low) The admission-timeout probe scenario** now requires the session to have startup retries left, as the replay scenario does. The design's recovery sentence says the same and names `MAX_STARTUP_RETRIES`.
5. **(Low)** The trailing blank line at the end of this file is gone.

### Impact check

- **Production code** is unchanged.
- **The held `trailerSource` timer** affects only tests that pass `trailerTimers: true`. Without it the source's expiry keeps real time. Clearing the timer still works, since `clearTimeout` matches the same object.
- **The writer's timer** lives only in the fixture's child process, which every test now kills and reaps.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 32, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm test:intake` | 327, 114 and 1472, all passing |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 106 of 106 |

## 2026-12-11 — PR-D review round 17 (at 77db0f22), with a merge of main

Four blocking findings: three in tests and one in a doc. There were no runtime blockers. The PR also conflicted with `main` again, so this round merges it.

### Merge of main (`ba81cbc3`)

`main` brought:

- #601: Bearer redaction through escape layers, in `raw-output.ts` and `raw-output-redaction.ts`;
- #649: effects plan 4;
- #651: guest credential versions, the models-endpoint token check and the turn keeper's mounts.

| File | What `main` wanted | What this PR wanted | What was kept |
| --- | --- | --- | --- |
| `shared-vm/coordinator.ts`, the turn greeting's admission | Stop reading the service flags (`providerStatus`, `modelCatalog`, `credentialCommands`) from a turn greeting, with a comment saying each service's own connection decides its support (#651). | Note a guest that offers `deadline_ms` (`deadlinePeers`). | Both. The `DEADLINE_FIELD` check stays beside the raw-output check, and `main`'s comment follows it. |

**Rechecked against what `main` brought:**

- **The guest's turn path.** `guest-turn.ts`, `journal.ts`, `turn-end.ts` and `frames.ts` are unchanged by `main`.
  - #651 changes where a guest turn reads its Claude token (`native-turn.ts`, now a read-only mount), and drops Codex's `flock` wrapper (`session-adapters.ts`). Neither touches the outcome, the journal entry, the detail record, the final frame or the trailer.
  - The guest's turn greeting is unchanged. It still offers `deadline_ms` and `raw_output`.
- **The coordinator.** #651's changes are to service connections (status, catalogue and command peers), plus the turn greeting's service flags, which it no longer reads. The command, probe, `deadline_ms` and trailer paths are unchanged.
- **Raw output.** #601 changes only how stderr is decoded and redacted in `RawOutputRecorder`. `RawOutputSink.take`, `awaitTrailer` and `trailerSource`, and their timers, are unchanged.
- **The session runner** is unchanged by `main`. `session-raw-output.ts` only renames the Claude token reader.

So the merge changes neither what the guest sends nor when. `main` added no PG or process test files on the turn, journal or raw-output paths; its new ones cover credentials, the model catalogue, provider status and effects.

### Findings and fixes

1. **The wire tests didn't catch a deadline restarted on receipt.** Two new tests, "a turn whose time left ran out in transit…" and "a probe whose time left ran out in transit…", deliver a packet late: the coordinator reads the greeting, the clock moves 600 ms, and only then is the packet delivered.
   - **The turn** is sent with 1500 ms, 500 ms more than the report reserve at sending, and arrives with 900 ms, 100 ms less. The guest must wait for no record, and still send its final frame. (Corrected in round 18.)
   - **The probe** is sent with 750 ms, 500 ms more than the answer reserve at sending. The guest must not open the record, and must answer from the outcome.
   - **Mutation:** a guest that counts from receipt (`receivedDeadline(deadlineField, performance.now())`) fails both tests.
2. **The final-write test could release a callback that hadn't arrived.** `heldFinalWrite` now has a `captured` promise that resolves when the socket confirms the write and the callback is stored. The test awaits it before asserting that `take` hasn't started, and before releasing.
3. **A budget fixture sent a packet the coordinator can't produce.** The runner sets the capture cutoff 2 s before the turn deadline (`session-runner.ts`, `RAW_OUTPUT_CUTOFF_RESERVE_MS`), so a packet with both fields has `cutoff_ms` = `deadline_ms` − 2000. `vm-hops.ts` now exports `RUNNER_CUTOFF_RESERVE_MS` and `HOST_CAPTURE`, the cutoff that goes with `HOST_BUDGET`.
   - **The deadline-spent row** is now an uncaptured turn: no cutoff, and no trailer expected. The trailer near a limit is left to the near-cutoff case.
   - **The cutoff-spent row** now sends a deadline of 2999 ms beside its cutoff of 999 ms.
   - **Every packet fixture** this PR adds or changes was checked by searching its tests for `cutoff_ms`, `cutoffMs` and `deadline_ms`:
     - `guestTurn`'s default, the stalled-step tests, and the two finalization tests used a cutoff of 10 s beside a 30 s deadline. They now use `HOST_CAPTURE` (28 s).
     - The replay test in `shared-vm-raw-output` was the same, and is fixed the same way.
     - The older-coordinator packets (a cutoff and no deadline) are what a pre-PR coordinator sends, so they stay.
     - The `nearDeadline` packets are made by the real coordinator, and the test asserts both fields.
     - Probe packets carry no cutoff.
4. **The architecture promised an unconditional requeue.** `ARCHITECTURE.md` now says a recovered admission timeout goes back to the queue while startup retries remain. Once they are spent, the turn fails with `agent_admission_timeout`. Searching the design, proposal, spec deltas and runbook found no other unqualified mention.

### Impact check

- **Production code** is unchanged by the fixes. The merge's only resolution is the greeting check above.
- **`guestTurn`** now takes `null` for an uncaptured turn. `undefined` would trigger the parameter's default, which the first run of the new row showed. It reads no trailer for an uncaptured turn.
- **`HOST_CAPTURE`** is used only by tests that send a deadline beside a cutoff.

### Checks on the fixes

These ran on the working tree that became the round's fix commit, which includes the merge:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 34, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm test:intake`, two runs | 327 and 114 both times; 1669 of 1670 in the third suite each time (see below) |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 106 of 106 |

Each `pnpm test:intake` run had one failure, in a different case each time, but both in `raw-output-capture`'s "a {finished, failed} Claude VM turn with a stalled final store read" tests, which #651 brought from `main`. The first run failed the finished/timeout case, the second the failed/shutdown case. The finished/timeout case passed alone three times in a row.

These tests reach none of this PR's code. The tree differs from `main` only in `session-runner.ts`, `coordinator.ts`, `guest-turn.ts`, `journal.ts`, `turn-end.ts` and the docs, and the test imports none of them. No open issue covers the failures, so they are reported to the coordinator as a possible known issue already on `main`.

## 2026-12-11 — PR-D review round 18 (at 0f23dd1b)

Three blocking findings: two in tests and one in docs. The review confirmed the merge resolution and found no runtime defect. It also found a trailing blank line in `write-to-real-inventree`'s notes, which is already on `main`; the coordinator filed that separately, and it is left alone here.

### Findings and fixes

1. **The coordinator test didn't prove the budget is sampled at dispatch.**
   - "the coordinator sends an opted-in guest its turn's time left…" now holds `recordChild` and then the send gate on explicit barriers. The clock moves 1000 ms while the child write is held, and 2000 ms while the gate is held.
   - The test asserts `deadline_ms` = 60 s − 3 s on the wire.
   - **Mutation:** a coordinator that samples the time left in `driver`, before acquiring a peer, sends 60000 and fails the test.
2. **The captured replay test could pass after a second provider run.**
   - The guest turns a provider's error into an ordinary failure (`native-outcome.ts`), so a throwing runner proved nothing.
   - The replay's runner now counts its invocations in a variable outside the provider, and runs the same record-leaving provider as the first delivery. The test asserts zero invocations.
   - **Mutation:** a guest that runs the provider again on a replay, but still reports the recorded end and takes no record, passes every frame assertion and fails the count.
3. **Docs.**
   - The runbook (`tooling/deployment/README.md`), `ARCHITECTURE.md` and the design now say:
     - the record is usually on disk before the report when the guest has headroom to wait;
     - with an older coordinator, or a failure inside the reserve, the guest can report while publication is still in flight, even on healthy storage;
     - the record can then be lost in the background.
   - Round 17's note on the turn-in-transit test is corrected to the test's values: sent with 1500 ms, 500 ms above the report reserve, and arriving with 900 ms.

### Impact check

- **Production code** is unchanged.
- **The held `recordChild` and send gate** apply only to the first coordinator turn in that test. The second turn reuses the context after both barriers have resolved, so it passes through them at once.
- **The replay's provider** runs only if the guest invokes it, which the count now rules out.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 34, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm test:intake`, two runs | 327 and 114 both times; 1667 of 1670 in the third suite each time (see below) |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check origin/main...HEAD` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 106 of 106 |

Both `pnpm test:intake` runs ran while other worktrees loaded the machine, at load averages of 26 to 55. Each failed three tests, all different and none in this PR's files:

- **The first run:** `child-differential`'s two lifecycle-machine traces and its scripted-process test, each timing out at 60 s.
- **The second run:** `model-catalog-cli`'s "a CLI that exits after its last frame…", `agent-child-lifecycle`'s "a CLI that never answers…", and `raw-output`'s Bearer-reach test.

Run alone, `child-differential` and `child-script` passed 6 of 6, and the second run's three files passed 144 of 144. None of these files differs from `main`. They are reported to the coordinator, beside #513 (a known `child-differential` ordering under heavy load).

## 2026-12-11 — PR-D review round 19 (at 19cdf6c3)

Three blocking findings: two in tests and one in the design. There was no runtime defect.

### Findings and fixes

1. **The uncaptured legacy replay test could pass after a second provider run.** The guest turns a provider's error into an ordinary failure (`native-outcome.ts`), so a provider that throws or calls `assert.fail` proves nothing.
   - Both replays in "the coordinator sends an opted-in guest its turn's time left…" now run a provider that counts its calls in a variable outside it. The test asserts zero calls: one replay sends `deadline_ms` and one sends nothing.
   - **Search:** `runNative: async () =>`, `assert.fail('executed twice')` and `attempt to replay` in this PR's tests. For each match:

     | Test | Match | Action |
     | --- | --- | --- |
     | the two replays above (`shared-vm-detail-budget`) | throwing `runNative` | converted |
     | "a replayed admission timeout carries its cause in the final frame" (`shared-vm-turn-end`) | throwing `runNative` | converted: it already threw the recorded error, so a second run gave the same frame; it now counts and asserts one run across the two deliveries |
     | the replayed-fields test in `shared-vm-turn-end` | `runNative` | already counted its runs |
     | the captured replay in `shared-vm-raw-output` | `runNative` | already counted, since round 18 |
     | the `journalTurn` and `journalTurnEnd` callbacks with `assert.fail` (`shared-vm-detail-budget`, `shared-vm-journal`) | `assert.fail` | kept: `journalTurnEnd` lets the callback's error propagate (`journal.ts`, `await execute()`), so a run fails the test |
     | the plain-Node script in `shared-vm-journal` | `attempt to replay` | kept: the error propagates and fails the script |

   - **Mutations:**
     - a guest that runs the provider again on any replay fails both counts (two runs on the coordinator test, two in all on the admission-timeout test);
     - one that does so only on the uncaptured replay with no deadline fails the coordinator test with one run.
2. **The dispatch-budget test used a greeting no guest sends.** `vm-hops.ts` now has `guestGreeting(provider?, { legacy })`, the real plain guest's greeting (`guest-turn.ts`, `serveGuestTurn`):
   - `terminalProbe: true`, `raw_output`, `deadline_ms`, and the service and route fields;
   - a legacy guest's has no `deadline_ms`.

   A new test, "the fixture greeting is the real guest's", compares it with the greeting a real guest sends with no provider, and as Claude and as Codex. The two dispatch barriers stay.

   **Every fixture greeting in this PR:**

   | Fixture | Before | Now |
   | --- | --- | --- |
   | `shared-vm-detail-budget`, `nearDeadline`'s relay peer | `terminalProbe: false`, `deadline_ms`, `raw_output` | `guestGreeting()` |
   | `shared-vm-detail-budget`, the dispatch-budget peer | `terminalProbe: false`, `deadline_ms`, no `raw_output` | `guestGreeting()` |
   | `shared-vm-detail-budget`, the late lost report's turn peer | `terminalProbe: true`, `deadline_ms`, no `raw_output` | `guestGreeting()` |
   | `shared-vm-detail-budget`, its replacement prober | `terminalProbe: true`, `deadline_ms`, no `raw_output` | `guestGreeting()` |
   | `shared-vm-turn-end`, `coordinatorReadsProbe`'s peer and prober | subscription, `terminalProbe: true`, `deadline_ms` only when upgraded | `guestGreeting(provider, { legacy })` |
   | `intake-server/tests/system/process/agents/shared-vm-terminal`, the inline peer | Claude subscription, `terminalProbe: true`, the route's tool fields, `deadline_ms` when upgraded | `guestGreeting('claude', { legacy })` plus the tool route's fields (`builtinTools`, `turnPolicy`, `evidenceRelease`, `evidenceFiles`, `reapProof`), as the isolated supervisor adds them |
   | real guests (`serveGuestTurn` via `pairedGuestSocket` or `connectGuest`) | the guest's own | unchanged |

   Greetings this PR doesn't change are left as they are: the peers in `main`'s raw-output tests, and `intake-server/tests/system/process/agents/shared-vm-terminal`'s first two peers, which are `main`'s.
3. **The design promised a trailer whether or not publication finished.** It now says publication can't hold the final frame beyond its budget, and that any available trailer follows under the existing capture bounds. An uncaptured turn, or one whose capture yields no usable bytes, sends only the final frame. The runbook's "final report and raw-output trailer" now reads "final report and any raw-output trailer it has".

### Impact check

- **Production code** is unchanged.
- **The upgraded greetings now offer `raw_output`**, so the coordinator would ask these peers for a trailer only on a turn whose context has a capture sink. Only `nearDeadline` with `capture` has one, and its peer relays the real guest's trailer.
- **The process tier's peers now offer `raw_output` too.** Their runner captures only when its raw-output writer runs, and the PG and process files below pass with the new greeting.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 35, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `shared-vm-synthetic-failure`, `session-failures` and `raw-output-capture` | 68 of 68 on a rerun; the first run, at a load average near 20, failed `raw-output-capture`'s long-turn test once |
| `pnpm test:intake` | 327 and 114; five failures in the third suite (see below) |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check origin/main...HEAD` | all passing |
| The seven PG and process files, plus #629's `intake-server/tests/integration/pg/db/db-relax`, `intake-server/tests/integration/pg/agents/raw-output-connection` and `intake-server/tests/integration/pg/agents/raw-output-storage`, each under `timeout 900` | 106 of 106 |

`pnpm test:intake` started when the load average had fallen to 9.8, but other worktrees raised it to 47 during the run. Five tests failed:

- `raw-output`'s JSON-framing, early-output-cut and partial-ending tests;
- `agents`' Codex structured-evidence test;
- `synthetic-lead`'s random-sequence test, at its 60 s limit.

This PR changes none of those files (`git diff origin/main...HEAD`). Run alone, `agent-child-lifecycle`, `raw-output` and `synthetic-lead` passed 274 of 274, and `agents` passed 17 of 17.

## 2026-12-11 — PR-D merge of main (#652)

`main` brought #652, which moves the intake tests by kind into `tests/<kind>/<tier>/<area>/`, plus planning docs (#650, #660, #661, #662, #663, #668). Git followed #652's renames for every test file this PR changes. This PR adds one test file, which needed moving by hand.

### Moves

| Before | After | Why this kind and tier |
| --- | --- | --- |
| `tests/shared-vm-detail-budget.test.ts` (added by this PR) | `tests/integration/local/agents/shared-vm-detail-budget.test.ts` | It drives the real guest and coordinator over paired TLS sockets and real files, with no database and no worker process: integration, fast tier, as `shared-vm-journal` is |
| `tests/shared-vm-journal.test.ts` | `tests/integration/local/agents/shared-vm-journal.test.ts` | moved by #652 |
| `tests/shared-vm-raw-output.test.ts` | `tests/integration/local/agents/shared-vm-raw-output.test.ts` | moved by #652 |
| `tests/shared-vm-turn-end.test.ts` | `tests/integration/local/agents/shared-vm-turn-end.test.ts` | moved by #652 |
| `tests/shared-vm-turn-end-codec.test.ts` | `tests/unit/local/agents/shared-vm-turn-end-codec.test.ts` | moved by #652; the injected combined-field test this PR added is pure decoding, so it stays a unit test |
| `tests/pg/startup-timeouts.test.ts` | `tests/integration/pg/agents/startup-timeouts.test.ts` | moved by #652 |
| `tests/process/shared-vm-terminal.test.ts` | `tests/system/process/agents/shared-vm-terminal.test.ts` | moved by #652 |
| `tests/support/detail-clock.ts`, `tests/support/frame-limit.ts`, `tests/support/vm-hops.ts`, `tests/support/guest-turn.ts`, `tests/fixtures/journal-writer.ts` | unchanged | `support/` and `fixtures/` keep their places |

### Conflict resolutions

| File | What `main` wanted | What this PR wanted | What was kept |
| --- | --- | --- | --- |
| `integration/local/agents/shared-vm-raw-output.test.ts`, `integration/local/agents/shared-vm-turn-end.test.ts`, `integration/pg/agents/startup-timeouts.test.ts`, `system/process/agents/shared-vm-terminal.test.ts`, the imports | The support imports at the new depth (`../../../support/…`), and `free-port.ts` for `freePort` | Its added imports: `detail-clock`, `frame-limit`, `guestGreeting`, `HOST_CAPTURE`, the turn-end decoders, and `TLSSocket` | This PR's imports, at `main`'s depth, with `free-port.ts` |
| `design.md` (verification) and `tasks.md` (task 6) | Short paths such as `pg/startup-timeouts` rewritten as full paths, on `main`'s older copy of these lines | Their current text | This PR's text, then the same rewrite applied across this change's docs (below) |

### Paths that changed beyond the conflicts

- **`shared-vm-journal.test.ts`** found its crash fixture and package directory relative to its own file. It now uses `FIXTURES` and `PACKAGE_ROOT` from `tests/support/paths.ts`, as #652 has tests do.
- **`shared-vm-detail-budget.test.ts`** imports its support modules from `../../../support/`.
- **The docs.** In `design.md`, `tasks.md`, `notes.md`, `proposal.md`, both spec deltas, `agents/ARCHITECTURE.md`, the deployment README and the PR body, a script rewrote each path or `pg/…` and `process/…` name, using #652's rename list, to its new full path, as `main` did for its docs. Bare file names, such as `shared-vm-journal`, are left as `main` leaves them. A search for any remaining `pg/` or `process/` path outside the new layout finds only `main`'s own line in this file.

### Rechecked against what `main` brought

- **No production code changed.** In `src`, `main` changed only `agents/ARCHITECTURE.md`, where #652 updated test paths. `tooling/deployment/tests/dispatch/smoke.sh` and `live-tools.sh` changed only to name the moved test files.
- **The guest, coordinator, journal and raw-output code are unchanged.** So is what the guest sends, and when.

### Checks on the merge

These ran on the merged working tree:

| Check | Result |
| --- | --- |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end`, at their new paths | 35, 31, 29 and 17 of each, all passing every time |
| `unit/local/agents/shared-vm-turn-end-codec`, `integration/local/agents/shared-vm-guest-claim`, `policy/local/agents/session-failures` and `integration/local/agents/raw-output-capture` | 68 of 68 |
| `pnpm lint:tests` (placement check) and `intake-server`'s `test:unit` (with the placement guard) | passing; 613 of 613 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| The seven PG and process files, plus #629's `db-relax`, `raw-output-connection` and `raw-output-storage`, at their new paths, each under `timeout 900` | 106 of 106 |
| `pnpm test:intake` | left to CI: the load average stayed between 16 and 51 from other worktrees |

## 2026-12-11 — PR-D review round 20 (at b0fafccb)

Two blocking test-placement findings, plus this change's own wording from the review's Low list. There was no runtime problem. `shared-vm-terminal`'s older cases, which also start no worker, are already on `main`; the coordinator filed them separately, and they are left alone.

### Findings and fixes

1. **The lost-report regressions were in the process tier but start no worker.**
   - The three cases and their helpers (`ROUTES`, `settledFrom`, `lostReport`, `retained`, `rateLimit`) moved to `intake-server/tests/integration/pg/agents/shared-vm-lost-report.test.ts`. They run the runner and bridge in the test process against real PostgreSQL, with inline TLS peers.
   - `system/process/agents/shared-vm-terminal.test.ts` keeps `main`'s cases. This PR's only change there is the lost-ACK test reading the probe's `deadline_ms` and answering with `probeAnswer`. Its imports are back to `main`'s, apart from `recordedEnd` and `probeAnswer`.
   - Tasks 6 and 6.2.2, the verification line, the design's test and deferred-limit text, the open item above and issue #531's area now name the new file.
2. **The deadline unit cases were collected only as integration tests.**
   - The three `detailDeadline` and `settledBy` cases moved to `intake-server/tests/unit/local/agents/shared-vm-detail-deadline.test.ts`.
   - The held clock (`detailClock`, `ioSettled`) moved from `tests/support/detail-clock.ts` into `tests/support/held-clock.ts`, which imports no filesystem module, so a unit file can use it. `detail-clock.ts` re-exports both for the integration files.
   - The unit file passes under the placement guard, and `pnpm lint:tests` reports placement ok.
3. **Wording.**
   - The design's and task 6's journal tests are now called integration tests: they use a temporary directory.
   - Task 6's README reference now links the "Lost turn acknowledgement" heading, not line numbers.

### Every test this PR adds, by kind

By `TESTING.md`'s rule, each test sits at the lowest kind that can observe its rule.

| File | Tests this PR adds | Kind and tier | Why |
| --- | --- | --- | --- |
| `unit/local/agents/shared-vm-detail-deadline` | the three deadline and `settledBy` cases | unit, local | values, promises and a held clock only |
| `unit/local/agents/shared-vm-turn-end-codec` | envelope fields, an outcome-only probe answer, the injected combined-field answer | unit, local | pure decoding |
| `integration/local/agents/shared-vm-detail-budget` | 32 cases once its loops expand (corrected in round 21): 22 wire cases (publication stalls, no-wait cases, transit, finalization order, setup failure, near-deadline turns, the greeting check, the coordinator's budgets, the late lost report and the late replacement peer) and 10 read-side cases that call the journal (`awaitRecordedEnd`, `recordedEnd`) directly against real files (the held reads, the read budget, late reads, the two pauses, decoding past the deadline, the aborted probe, and a read in time) | integration, local | Every wire case runs the real guest over paired TLS. Of the 22, 17 talk to it through a test TLS endpoint in the coordinator's place: the stalled steps, publication order, no-wait cases, transit, finalization, setup failure, the greeting check and the late replacement peer. 5 go through the real coordinator (`startSessionBridge`): the three near-deadline turns, the dispatch-budget test and the late lost report, whose fake peers relay to a real guest (corrected in round 22). The read-side cases need real files in a temporary directory. |
| `integration/local/agents/shared-vm-journal` | 27 cases on the entry and record, the probe wait, and the crash tests | integration, local | real files in a temporary directory; the crash tests and the Node type-stripping test start a short-lived Node child, not a worker |
| `integration/local/agents/shared-vm-raw-output` | the probe and replay of a capturing turn | integration, local | the real guest over TLS |
| `integration/local/agents/shared-vm-turn-end` | six cases on the memory kill across worker and guest, the probe wait, the abandoned probe, the resent command, the replayed admission timeout, and the abort's microtask | integration, local | the real guest, tool worker and coordinator in process |
| `integration/pg/agents/startup-timeouts` | the recovered and the replayed admission timeout | integration, PG | the runner's settlement and requeue in real PostgreSQL |
| `integration/pg/agents/shared-vm-lost-report` | the three lost-report probe answers | integration, PG | the runner and bridge in process, with the stored failure in PostgreSQL; no worker |
| `system/process/agents/shared-vm-terminal` | none added; the lost-ACK test changed | system, process (`main`'s placement) | unchanged placement, filed separately |

### Impact check

- **Production code** is unchanged.
- **`detailClock` and `ioSettled`** have the same behaviour. Every importer of `detail-clock.ts` gets them through the re-export.
- **No test was lost in the moves.** `shared-vm-detail-budget` had 35 cases and now has 32, with the other three in `shared-vm-detail-deadline`. The process file lost three cases, which are now in `shared-vm-lost-report`.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| `unit/local/agents/shared-vm-detail-deadline`, under the placement guard | 3 of 3 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` (`integration/local/agents/`) | 32, 31, 29 and 17 of each, all passing every time |
| `unit/local/agents/shared-vm-turn-end-codec`, `integration/local/agents/shared-vm-guest-claim`, `policy/local/agents/session-failures` and `integration/local/agents/raw-output-capture` | 66 of 68, then 67 of 68, at load averages of about 20 to 30. All three failures were in `raw-output-capture`, twice the cancelled-partial-line case (#641) and once the queued-byte limit case; that file is unchanged by this PR, and the #641 case passed alone three times |
| `pnpm lint:tests` (placement check) and `intake-server`'s `test:unit` | placement ok; 616 of 616 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `integration/pg/agents/shared-vm-lost-report`, the seven PG and process files, and #629's three, each under `timeout 900` | 106 of 106 (the three lost-report cases now count in their new file) |
| `pnpm test:intake` | left to CI: the load average stayed between 18 and 39 |

## 2026-12-11 — PR-D review round 21 (at d53945fc)

Three blocking findings: two on test cleanup and one in the docs. There was no runtime problem.

### Findings and fixes

1. **`shared-vm-lost-report` left its runner unobserved.**
   - `settledFrom` now owns everything through `ownedResources`, released in reverse on every path:
     - the peers' sockets;
     - the runner: aborted through its own signal, with the bridge closed, and awaited until it settles;
     - the bridge;
     - PostgreSQL;
     - the directory.
   - A rejection observer is attached as soon as `runSessionTurn` starts.
   - **New test:** "a lost-report case that fails before the probe answer still tears down without an unhandled rejection". A subtest throws after the probe is read and before any peer replies, then the test checks that no rejection went unhandled.
   - **Mutation:** removing the observer and the runner's release fails the file. Node reports an unhandled `research_reap_unconfirmed` from the runner's reap-pending path after the subtest ended.
2. **Held file handles in `shared-vm-detail-budget`.**
   - `tracedFiles` and `heldRead` now take the test's `own` and track every file operation they wrap (`inFlight`). On every path, cleanup lets the held step go and waits until no operation is running.
   - Each test creates `own` first, so its cleanup runs before `guestRoot`'s directory removal (`t.after` runs in registration order).
   - The explicit `t.after(held.release)` lines are gone, since the helper does this now.
   - **Injected check:** with an `assert.fail` added while each read step is held, the three held-read cases fail only on that assertion. Node reports no activity after the tests end, and the run finishes.
3. **Docs.**
   - The round-20 kind audit now counts `shared-vm-detail-budget`'s 32 cases after its loops expand: 22 wire cases and 10 read-side cases that call the journal directly against real files.
   - Task 6's verification line and the design now say the inline peer covers the coordinator's settlement of a lost report, while recovery on a real paired VM remains unverified (#531). The PR body says the same.

### Every test in this PR that holds a gate, a callback or a file handle

Round 22 replaced this round's per-test cleanup with one pattern, `testScope`; see "PR-D review round 22". The search and the tests it found are listed there.

### Impact check

- **Production code** is unchanged.
- **Cleanup order.** `ownedResources` releases in reverse. In the journal probe tests, the probe's release aborts it before the write's release, so no wait depends on a later release.
- **The final-write callback** can now be released twice (by the test, then by cleanup) and runs once.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| `unit/local/agents/shared-vm-detail-deadline`, under the placement guard | 3 of 3 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 32, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `policy/local/agents/session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm lint:tests` and `intake-server`'s `test:unit` | placement ok; 616 of 616 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `integration/pg/agents/shared-vm-lost-report`, the seven PG and process files, and #629's three, each under `timeout 900` | 108 of 108 (the new teardown test and its subtest count two) |
| `pnpm test:intake` | left to CI, as the machine stays loaded |

## 2026-12-11 — PR-D review round 22 (at 9af83b8a)

Three blocking findings, all introduced, and no runtime problem; CI passed at `9af83b8a`. Failure-path ownership came up in both rounds 21 and 22, so this round closes the class with one pattern rather than another per-test fix.

### The rule, and where it lives

`tests/support/test-scope.ts` (`testScope(t)`), created as each test's first line, so its teardown runs before any `t.after` registered later (a temporary directory's removal). It provides:

- **`start(work)`**: observes the operation the moment it is created, so a rejection is never unhandled, keeps the original promise for assertions, and joins it in teardown;
- **`gate()`**: a sticky gate that opens once, whether released before or after the wait reaches it;
- **`onRelease(fn)` and `onAbort(controller)`**: a held callback or a probe's signal, released with the gates;
- **`socket(s)`**: a connection, closed after the first join;
- **`resource(fn)`**: a database, a bridge or a directory, disposed last, newest first.

Teardown runs in one fixed order:

1. release every gate, held callback and signal;
2. join every started operation, including any started meanwhile, for up to 2 s;
3. close every socket;
4. join again, for up to 10 s;
5. dispose every resource;
6. fail with `test_scope_unjoined` if any operation is still running.

Its unit test (`tests/unit/local/support/test-scope.test.ts`) checks the order, the sticky gate, and that work outliving its gates fails teardown after disposal.

### Findings and fixes

1. **Final-frame cleanup could deadlock before releasing publication, and a callback released early stayed parked.** Teardown now releases every gate before it joins anything, so publication is let go before the guest is joined.

   `heldFinalWrite` is sticky:
   - a release before the callback arrives runs it as soon as it arrives;
   - a release after runs it at once;
   - either way the callback runs once.
2. **Rejection observers were missing in sibling tests.** Every operation these tests start in their own bodies and helpers is passed to `scope.start` at creation. Round 23 found this left out what the shared fixtures start, open and hold. Those were owned by the fixtures' own `t.after` hooks, or not at all, until round 23 made each fixture take the scope:
   - every `serveGuestTurn`;
   - every `bridge.driver` call;
   - the direct journal reads;
   - the gated journal writers and probes;
   - the PG runner.

   Every gate and barrier comes from `scope.gate()`:
   - `tracedFiles`' and `heldRead`'s holds (their file operations are started through the scope too);
   - the dispatch test's `recorded` and `gateOpen`;
   - the journal tests' outcome, record and turn gates.

   Probes' signals are registered with `scope.onAbort`. The returned client socket of each paired guest and fake peer is registered with `scope.socket` once the fixture returns it; the fixtures registered nothing with the scope. The round-21 helpers (`inFlight`, `released`, the journal `gate`) are gone.
3. **Docs.**
   - The kind audit now says which wire cases use a test TLS endpoint and which go through the real coordinator.
   - Task 6 (6.2.3 and the verification line) and the design now say the admission-timeout PG check drives the shared decoder from an injected driver into the runner's settlement, not through the coordinator's live probe branch. That branch is covered with other answers, by `coordinatorReadsProbe` and `shared-vm-lost-report`, not with this cause. No new live-coordinator coverage was added.

### Where the pattern applies

These are the tests in this PR's files that start or hold anything. The search covered `serveGuestTurn(`, `bridge.driver(`, `pairedGuestSocket(`, `fixture.guest(`, `connectGuest(`, `journalTurnEnd(` and `awaitRecordedEnd(` where not awaited at once, `deferred()`, `gate()` and `new AbortController()`.

| File | Tests | What the scope owns |
| --- | --- | --- |
| `shared-vm-detail-budget` | all 32 | every guest and coordinator call, socket, publication and read gate, file operation, the final-write callback and the dispatch barriers |
| `shared-vm-journal` | the four gated tests, the abandoned-entry test and the signal-ends test | the writers, the probes, their gates and their signals |
| `shared-vm-raw-output` | the probe and replay of a capturing turn | the guests and their client sockets; not the no-deadline record's publication, which outlived the guest (round 23) |
| `shared-vm-turn-end` | the memory kill across worker and guest, the probe wait, the abandoned probe, the resent command, the replayed admission timeout, the microtask test (through `guestTurnAbortedAfter`), and the three tests that use `coordinatorReadsProbe` | the guests, the coordinator turns and their client sockets; not the memory kill's tool worker, its accept or its accepted socket (round 23) |
| `shared-vm-lost-report` | all four | the runner (its signal aborted, then joined), the peers and the bridge, then PostgreSQL and the directory |

**Not covered:**

- signals the code under test resolves, such as `reached`, `published`, `recordOpened`, `seen` and `captured`; they hold nothing;
- journal calls a test awaits at once;
- `probedUntilAbandoned`, which aborts its own probe;
- the crash tests' children, which `killedAt` reaps in `finally`;
- `main`'s own tests in these files.

### Injected failures

Each injection was run once against the fixed code. The source was restored from a backup and checked with `cmp`.

| Hold point | Injection | Result |
| --- | --- | --- |
| Publication held (the stalled create, with the guest in its detail wait) | `assert.fail` once the step is reached | only the injected assertion fails; no hang (2 s); no unhandled rejection; no `test_scope_unjoined` |
| Final-write callback not yet arrived | `assert.fail` straight after the frame is seen, before the callback is captured | the same (2 s) |
| Journal barrier held (the outcome line, with a probe waiting) | `assert.fail` once the outcome is reached | the same (1 s) |
| A lost-report case failing before the probe answer | the permanent PG test from round 21 | passes; no unhandled rejection |

### Impact check

- **Production code** is unchanged.
- **The pattern's cost is on failure paths only.** On a passing run every started operation has settled, so the joins return at once.
- **`ownedResources`** is no longer used by this PR's tests. `main`'s tests keep it.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| `unit/local/support/test-scope` and `unit/local/agents/shared-vm-detail-deadline`, under the placement guard | 6 of 6 |
| Three runs each of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end` | 32, 31, 29 and 17 of each, all passing every time |
| `shared-vm-turn-end-codec`, `shared-vm-guest-claim`, `policy/local/agents/session-failures` and `raw-output-capture` | 68 of 68 |
| `pnpm lint:tests` and `intake-server`'s `test:unit` | placement ok; 619 of 619 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `integration/pg/agents/shared-vm-lost-report`, the seven PG and process files, and #629's three, each under `timeout 900` | 108 of 108 |
| `pnpm test:intake` | left to CI, which passed at `9af83b8a` |

## 2026-12-11 — PR-D review round 23 (at 6e92cf1c)

Round 23 found two more tests holding work outside `testScope`. This is the third round in the failure-path ownership class. The shared cause: each test registered what it started itself, while the shared fixtures opened sockets, started workers and ran journal I/O with their own `t.after` hooks, or with nothing. Mitch chose to close the class by construction: every shared fixture the PR's tests use now requires the `TestScope` and registers what it creates when it creates it, so a test can't call a shared fixture without a scope. That doesn't cover work a test starts itself with a fixture's results: a guest turn started outside `scope.start` is still the test's to register (round 24, #717), and `pairedGuestSocket`'s accept wait and timer aren't owned (#716).

### Findings and fixes

1. **The memory-kill test started the real tool worker outside the scope.** `toolWorkerListening` now takes the scope.
   - Its run goes through `scope.start` at creation, so a rejection is observed even while the test waits for a frame.
   - The worker's wait for its one connection is cancellable. On release, if nothing has connected, the fixture emits an error on the listener, which is the only thing that ends `runToolWorker`'s `once(server, 'connection')`.
   - The accepted socket is registered with `scope.socket` in the listener's `connection` handler, before the worker sees it.
2. **The no-deadline raw-output test didn't own the record's publication.**
   - `publicationBarrier(scope)` starts every journal file operation through the scope: opens, writes, syncs, reads, closes, renames and removals, including the directory's sync and close. This uses the new `scopedFiles(scope)`.
   - `published(ms)` fails with `detail_record_not_published` after 5 s by default, instead of waiting for the 60 s test timeout.
   - `guestOptions(scope, root)` now gives every real guest the scope's journal files. A record still publishing after a turn reports is therefore joined before its directory goes, in every test, not only behind a barrier.
3. **The fixtures now take the scope.** The audit is narrowed (round 22's finding 2 and its table), and `shared-vm-terminal`'s inherited lifecycle is filed as [#711](https://github.com/MitchReyno/InvenTree-Importer/issues/711) (Low), with `TODO(#711)` at its runner.

| Fixture | What it registers, at creation |
| --- | --- |
| `toolWorkerListening` and `toolWorker` (`vm-hops.ts`) | the run (`start`), the accept's cancellation (`onRelease`), the accepted socket, the upstream's accepted sockets, the supervisor socket, the listener, upstream and proxy, and the directory |
| `pairedGuestSocket` | the client socket as it is created, the accepted socket in `secureConnection`, and the server as a resource. The accept wait is bounded at 5 s (not an unbounded 10 ms poll) and observed, but neither the wait nor its timer is the scope's (#716) |
| `bridgeFixture` | the bridge, the directory, and each `guest` and `connectGuest` socket as it is created |
| `guestRoot` | its directory |
| `viaProxy` | its socket. A connection closed without a reply fails the request, rather than waiting |
| `guestOptions` | the guest's journal I/O (`scopedFiles`) |
| `publicationBarrier`, `scopedFiles` (`detail-clock.ts`) | every file operation |
| `detailClock` (`held-clock.ts`), `pollClock` | a release that runs every held timer or poll, after which new ones keep real time |

The touched tests' own helpers that open servers now take the scope too: `supervisorReads`, `guestEnds` and `guestTurnAbortedAfter` in `shared-vm-turn-end`, and the direct supervisor connections in two `shared-vm-raw-output` tests. No unscoped variant remains, and no untouched file needed an adapter: `shared-vm-turn-capacity`'s `bridgeFixture` is its own, and the process tests use `support/guest-turn.ts`, which none of these files use.

### Pre-review impact check

- **Readers of the changed fixtures.** I searched `tests/` for `guestRoot(`, `pairedGuestSocket(`, `bridgeFixture(`, `toolWorkerListening(`, `toolWorker(`, `viaProxy(`, `guestOptions(`, `publicationBarrier(`, `detailClock(` and `pollClock(`. They are used only in:
  - `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output` and `shared-vm-turn-end`;
  - `unit/local/agents/shared-vm-detail-deadline`;
  - the new support test.

  `shared-vm-lost-report` imports only `guestGreeting`. All of them now pass a scope, and the type checker confirms none is missed.
- **Siblings.** I searched the support modules these files import for `createConnection`, `connect(`, `createServer`, `listen(`, `spawn(`, `execFile`, `mkdtemp` and `t.after`. The results:

  | Match | Status |
  | --- | --- |
  | `vm-hops.ts` | every site is now scoped |
  | `free-port.ts` | opens and closes its own server before returning |
  | `vm-pairing.ts` | runs `openssl` synchronously |
  | `processing.ts` | its fixture is registered by `shared-vm-lost-report`'s scope |
  | `frame-limit.ts` | awaited at once, and closes its child in `finally` |
  | `detail-clock.ts`'s `t.after` | restores the poll mock |

  The tests' own unscoped sockets and directories are left as they were:
  - `shared-vm-raw-output`'s trailer helper (line 121) and `shared-vm-turn-end`'s refused second connection (line 586), both from `main`;
  - `shared-vm-journal`'s `mkdtemp` directories, whose journal calls are awaited at once.
- **What moved.**
  - Fixture cleanup used to run in the fixtures' own `t.after` hooks, after the scope's teardown. It now runs as scope resources, after the sockets close and the joins, newest first. The bridge and paired servers now close after their connections, not before.
  - Journal I/O now goes through the scoped wrappers. `open` gains one `.then`, but every operation before the runner's return is unchanged in order. The microtask-boundary test still sees its boundary at 1 and 2 ticks.
- **Set and cleared.**
  - The worker's `accepted` flag is set by its first connection, or by the cancellation, and nothing clears it.
  - The clocks' `released` flags are set only in teardown's first step.

### Adversarial pass

I made this pass myself on the working tree before the checks. I tried to break each change:

- **A worker that connects and fails, or never connects.** The run is observed either way, and cancellation is skipped once the worker has accepted.
- **An error event with no other listener on the worker's server.** It is only emitted while `once` holds its own error listener.
- **The paired accept arriving before or after the client's `secureConnect`.** The accept is awaited after the connect, with a 5 s bound and an observed rejection.
- **`viaProxy` against a closed proxy.** It still rejects with `ECONNREFUSED`, and the main test asserts that.
- **A barrier wait after the record already appeared.** It resolves at once.
- **Teardown flushing a detail timer whose test already advanced past it.** Timers already run are removed, so none runs twice.

The pass found no new defect. It led to `guestOptions` owning journal I/O in every guest, rather than only behind the barrier.

### Injected failures and the mutation

Each injection and mutation was applied to a copy-backed file, the named test run, then the file restored from the backup and checked with `cmp`.

| Injection | Result |
| --- | --- |
| The memory-kill test fails at its greeting, before the command is sent | only the injected assertion fails, in 2.3 s; no unhandled rejection; the worker is cancelled |
| The same, with the fixture's accept cancellation removed | still fails, but teardown waits out both joins (12.5 s) with the worker left waiting |
| The no-deadline raw-output test fails just after the final frame, while its record may be publishing | only the injected assertion fails, in 0.8 s |
| Production mutation: `guest-turn.ts` publishes no record when the host sent no deadline | the raw-output test fails in 5.7 s at `detail_record_not_published: no record at its final name in 5000 ms`, not at the 60 s timeout |

A new permanent test, `tests/integration/local/support/scoped-fixtures.test.ts`, covers two cases:

- A tool worker that is never connected: teardown cancels it, and its directory is removed after it ends. With the cancellation removed, this test fails.
- A record that never appears: its wait fails with its own error. A control case shows a renamed record ends the wait.

### Open items

- [#711](https://github.com/MitchReyno/InvenTree-Importer/issues/711) (Low, Testing): `shared-vm-terminal`'s lost-ACK case starts its runner and opens its peers outside any owner. This predates the PR and is in the process tier (see #674). The issue is related to #674 and #425, and `TODO(#711)` marks the runner.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output`, `shared-vm-turn-end`, the new `scoped-fixtures` test and the `shared-vm-detail-deadline` and `test-scope` unit tests | 117 of 117 each time (32, 31, 29, 17, 2, 3 and 3) |
| `intake-server`'s `test:unit` (with the placement guard) | 619 of 619 |
| `integration/pg/agents/shared-vm-lost-report` under `timeout 900` (it imports `vm-hops.ts`) | 5 of 5 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| The other PG and process files from round 22 | not rerun: none imports a changed module |
| `pnpm test:intake` | left to CI |

## 2026-12-11 — PR-D review round 24 (at dd4250bc)

Round 24 found three test-only findings, no production defect. All three are the failure-path ownership class again (the fourth round in it): a join that could miss work started as other work settled, a test whose own cleanup ran only on success, and a notification wait with no bound. Mitch decided to fix these three, then lower the bar for the class: see the test-ownership bar in "Review scope and bar" above. Two further findings of the class, below the review's blocking bar, are filed as #716 and #717, and a sibling the impact check found as #718.

### Findings and fixes

1. **The scope could dispose a directory while a registered journal close was pending.** After a late detail read settled in teardown, `boundedRecord`'s `catch` and `close` (`journal.ts:329–334`) registered the close a few microtasks later, after the join had already seen nothing pending. Two changes, each enough on its own:
   - `testScope`'s join keeps a set of pending operations. After they settle it waits one event-loop turn (`setImmediate`, taken at module load) and checks again, until the set stays empty or the phase's bound passes. The join after closing sockets now always runs, not only when the first one timed out. A join that loses its bound stops at its next check.
   - `scopedFiles` registers each opened file from its open until its close settles, so a read or a publication is owned whole from the moment it opens its first file.
   - A new unit case in `test-scope.test.ts` starts work several continuations after the first settles; with the old join it fails with the disposal first. A new case in `scoped-fixtures.test.ts` holds the close after a late read, following `readUpTo`'s loop and `boundedRecord`'s steps; with both old files it fails with `['close started', 'disposed']`, and with either fix alone it passes.
2. **`scoped-fixtures`' worker test had no cleanup if its setup assertion failed.** Each case now uses a real scope: the worker case runs its setup in a subtest whose own scope tears down automatically, then asserts the worker's rejection and the directory's removal from the parent. The publication case uses `testScope(t)` directly.
3. **The wire probe test waited for a poll that might never be armed.** `pollClock` gains `armedBefore(count, reader, ms = 5000)`. It races the poll notification against the reader's settlement and a real-timer bound, and rejects on scope release. A reader that answers or fails without polling fails the wait with `poll_not_armed`, carrying the reader's error as its cause, so a test matching that error can't pass by accident. Every journal poll wait uses it: both in `shared-vm-turn-end`, the five in `shared-vm-journal`, and `probedUntilAbandoned`, which no longer accepts a probe that settles before polling.

The round-23 notes said a test that bypasses the scope no longer compiles, and that `pairedGuestSocket`'s accept wait was registered. Both are corrected above: a fixture can't be called without a scope, but work a test starts with its results isn't covered (#717), and the accept wait and its timer aren't the scope's (#716).

### Pre-review impact check

- **Readers of the changed code.** I searched `intake-server/tests` and `src` for `testScope`, `test-scope`, `detail-clock`, `held-clock` and `vm-hops`. They are used in `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output`, `shared-vm-turn-end`, `scoped-fixtures`, `pg/agents/shared-vm-lost-report`, `unit/.../shared-vm-detail-deadline` and `unit/.../test-scope`. All were run.
- **Siblings of the open-to-close registration.** I searched for `scopedFiles(`, `publicationBarrier(` and `journalFiles:`. `scopedFiles` is composed only by `guestOptions`, `publicationBarrier` and the new test; `faulty` and the detail-budget wrappers wrap `fs` directly. Every handle the journal opens is closed on every path: `readText`, `syncDirectory`, `boundedRecord`, `journalEntry` and `writeSynced` (`journal.ts`). A handle never closed would now fail teardown with `test_scope_unjoined`, which is the intended outcome.
- **Siblings of the bounded wait.** I searched `tests/` for `.armed(`.
  - `pollClock.armed` is now called only by `armedBefore`.
  - `detailClock.armed` in `shared-vm-detail-budget` (eight calls) waits for detail-read and publication timers, not journal polls. It is unbounded too, and filed as #718 (Low) under the new bar, with `TODO(#718)` at `held-clock.ts`.
- **What moved.** Teardown runs its second join every time, which costs one event-loop turn when nothing is pending. Opens through `scopedFiles` gain one registered promise; the operations' order is unchanged.
- **Set and cleared.** A pending operation leaves the set when it settles. A file's lifetime ends when its close settles, whether the close succeeds or fails. `armedBefore` clears its timer and its release hook in `finally`.

### Adversarial pass

I made this pass myself on the working tree before the checks:

- **A reader that settles in the same turn the poll arms.** The poll resolves first, and the later rejection is handled by the race.
- **A probe that answers without polling, and one that fails without polling.** Both fail the wait. The first message version embedded the reader's error, so `probedUntilAbandoned`'s callers matching `/turn_requires_reconciliation/` still passed under the mutation. The error is now the cause instead, and the mutation fails all nine poll sites.
- **A failed open, or a failed close.** A failed open has no lifetime to end; its rejection is observed. A failed close still ends the lifetime.
- **Work that keeps starting more work forever.** The join stops at its bound's next check instead of polling on.
- **Each half of finding 1 on its own.** Either makes the held-close case pass; both are kept, since the join catches work outside the journal files too.

### Injected failures and the mutation

Each was applied to a copy-backed file, the named tests run, then the file restored from the backup and checked with `cmp`.

| Change | Result |
| --- | --- |
| `test-scope.ts` at `dd4250bc` | the new mid-join unit case fails: `['second started', 'disposed']` |
| `test-scope.ts` and `detail-clock.ts` both at `dd4250bc` | the held-close case fails: `['close started', 'disposed']` |
| Either file alone at `dd4250bc` | the held-close case passes |
| Production mutation: `awaitRecordedEnd` rejects every incomplete entry at once, instead of polling | `shared-vm-turn-end` and `shared-vm-journal` fail in 12 s in all, 9 tests, each at its poll wait with `poll_not_armed` in under 0.3 s |

### Open items

- [#716](https://github.com/MitchReyno/InvenTree-Importer/issues/716) (Low, Testing): `pairedGuestSocket`'s accept wait and timer aren't owned by the scope. `TODO(#716)` in `vm-hops.ts`.
- [#717](https://github.com/MitchReyno/InvenTree-Importer/issues/717) (Low, Testing): guest turns started outside the scope in `guestEnds`, another `shared-vm-turn-end` case, and four `shared-vm-raw-output` cases. `TODO(#717)` at each start.
- [#718](https://github.com/MitchReyno/InvenTree-Importer/issues/718) (Low, Testing): `detailClock`'s `armed()` wait is unbounded. `TODO(#718)` in `held-clock.ts`.

All three are related to #711.

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output`, `shared-vm-turn-end`, `scoped-fixtures`, and the `shared-vm-detail-deadline` and `test-scope` unit tests | 121 of 121 each time |
| `intake-server`'s `test:unit` | 620 of 620 |
| `integration/pg/agents/shared-vm-lost-report` under `timeout 900` | 5 of 5 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `pnpm test:intake` | left to CI: the machine's load was about 14 |

## 2026-12-11 — PR-D review round 25 (at 3e9b68b6)

Round 25 found one production defect, one test that could not tell a mutant from the fix, and one comment below the bar, fixed anyway. The production finding is the deadline-at-acceptance class already fixed for detail reads (plan-wide rule: one deadline, checked where the result is accepted), now applied to the probe's entry wait. The fix reuses that rule's check rather than adding a second one.

### Findings and fixes

1. **The probe's entry wait could answer an entry completed after it ended.** `awaitRecordedEnd` (`journal.ts`) swallowed the aborted poll, started another read, and tested for a complete entry before the signal. `origin/main` has no such loop: its probe reads the entry once (`recordedOutcome`), so PR-D (review round 1) introduced it.
   - The loop now checks that the wait hasn't ended before it starts a read, and again after the read returns, in the same synchronous run as the acceptance. Either way, an ended wait requires reconciliation.
   - The wait's end is `signal`, or the new `waitBy` deadline on the `performance.now()` clock. The guest sets it once from `PROBE_ENTRY_WAIT_MS`, so a read that returns after 12 s is refused even before the timeout signal's timer runs.
   - Both checks use a new `overdue(deadline, signal)` helper, which the detail read's acceptance (`endWithDetail`) and `settledBy` now share, so the rule is in one place.
   - The ended-wait case "reads the entry once more before giving up" is gone; the design, the spec (new scenario "The entry completes after the probe's wait"), `src/agents/ARCHITECTURE.md` and `tooling/deployment/README.md` now say so.
   - **Tests.** Two guest tests in `shared-vm-turn-end` end the guest's own wait with the connection open:
     - In the first, the wait ends while a poll is armed. No further read may start; the entry then completes and the probe must end with `turn_requires_reconciliation`, with one read.
     - In the second, a read starts within the wait and is held across its end while the entry completes. It must be refused.

     A `shared-vm-journal` case covers `waitBy` alone, with a signal that never ends: a read that returns after the deadline is refused, a deadline already passed starts no read, and one still ahead answers.
2. **The scope's second join was untested after a clean first join.** A new `test-scope` unit case has nothing pending when the sockets close, and a socket whose `destroy()` starts work. That work must end before disposal. With the old conditional second join (`joinedOpen || …`) it fails.
3. **The dispatch comment** in `coordinator.ts` now states the two gates separately: the capture cutoff goes to a guest that offered `raw_output`, and the deadline to one that offered `deadline_ms`, so an older guest can get the first alone.

### Pre-review impact check

- **Readers of the changed code.**
  - **`awaitRecordedEnd`.** I searched `src` and `tests` for `awaitRecordedEnd(`. It is called by the guest (`guest-turn.ts`), `shared-vm-journal` and `shared-vm-detail-budget`. All were run, and so were the process files that run a real guest: `shared-vm-terminal`, `shared-vm-policy` and `stage-profile-vm`.
  - **`settledBy` and `endWithDetail`.** Their accept checks change only in form; the same files cover them.
- **Siblings: other poll and read loops under a bound.** I searched `src/agents` for `for (;;)`, `while (` and `delay(`. Those that read state again under a deadline:

  | Match | Status |
  | --- | --- |
  | `journal.ts` `awaitRecordedEnd` | fixed |
  | `journal.ts` `readUpTo` | bounded by `settledBy`, whose acceptance checks the deadline |
  | `guest-turn.ts`'s removal-receipt loop | from `main`. It checks its deadline before each pause, and can accept a receipt read that returns just after it. A receipt is a fact that stays true (the worker was removed), so a late one confirms nothing false; not the same rule |
  | `coordinator.ts` probe loop (`JOURNAL_PROBE_MS`) | from `main`. Its abort destroys the claimed socket, so no answer is read after it |
  | `coordinator.ts` connection wait (`delay(100)`) | from `main`. It checks its deadline before each pause and accepts no data |
  | `raw-output-trailer.ts` `awaitTrailer` | checks its cutoff at acceptance, per round 8 |
  | the `delay(25)` loops in `coordinator.ts` | from `main`, and they wait for connection state, not recorded data |

  The other loops in `src/agents` are parsers, process supervision or long-lived channels, with no deadline on what they accept.
- **What moved.** The probe's first read now follows a check of the wait. A probe whose connection already closed reads nothing; it couldn't have sent an answer anyway.
- **Set and cleared.** `waitBy` is set once per probe and never changed; nothing else stores state.

### Adversarial pass

I made this pass myself on the working tree before the checks:

- **A wait that ends during the poll, during a read, and before the first read.** Each is refused. The first two are the new guest tests; the third is the journal case's passed deadline.
- **A complete entry read in time, whose detail read then outlives the wait.** The entry was accepted in time. The detail read keeps its own rule and gives the outcome alone, as before.
- **The timeout signal's timer firing after `waitBy`.** The clock check refuses a read in that gap; the journal case uses a signal that never ends to prove it.
- **The probe socket closing while a read is in flight.** The signal ends, and the read is refused when it returns.
- **The second join after a clean first one.** It costs one event-loop turn when nothing is pending.

The pass found nothing beyond the review's findings.

### Mutations

Each was applied to a copy-backed file, the named tests run, then the file restored from the backup and checked with `cmp`.

| Mutation | Result |
| --- | --- |
| The old probe loop (`journal.ts` at `3e9b68b6`) | both guest tests fail (a read started after the wait; the probe answered), and the journal case fails |
| Only the check before a read removed | the first guest test fails (`'read'`), and the journal case fails (one read with the deadline passed) |
| Only the check after a read removed | the second guest test fails (`'answered'`), and the journal case fails |
| `overdue` checking the signal alone | the journal case fails |
| `testScope`'s second join made conditional again | the new close-starts-work unit case fails |

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output`, `shared-vm-turn-end`, `shared-vm-guest-claim`, `scoped-fixtures`, and the `shared-vm-detail-deadline`, `shared-vm-turn-end-codec` and `test-scope` unit tests | 139 of 139 each time |
| `integration/pg/agents/shared-vm-lost-report` and the process files `shared-vm-terminal`, `shared-vm-policy` and `stage-profile-vm`, each under `timeout 900` | 5, 3, 31 and 8, all passing |
| `intake-server`'s `test:unit` | 621 of 621 |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `pnpm test:intake` | left to CI |

## 2026-12-11 — PR-D review round 26 (at a5d9b867)

Round 26 found three blocking findings in the probe's entry wait. This was the second round in a row on that wait's deadline, after round 25's per-step checks, so Mitch chose a structural fix: the wait follows the detail read's rule, one task raced against one deadline, rather than gaining another check.

### Findings and fixes

1. **A stalled entry read could hold the probe past its 12 s wait.** Round 25 checked the deadline only before and after each read, so a read that never returned kept the probe open until the coordinator's 45 s.
   - `awaitRecordedEnd` now runs the whole wait as one task, `entryWait`: every poll, and every open, read and close of the entry. The task is raced through `settledBy` against `waitBy` and the signal, so the probe settles at its deadline whatever step stalls.
   - `entryWait` never rejects: a failed read is returned, and `awaitRecordedEnd` rethrows it, so a missing entry still fails the probe as before. A read still in flight when the race is lost finishes unobserved, and `readText`'s `finally` closes its handle.
   - `settledBy`'s synchronous check at acceptance is unchanged. Round 25's check after each read is gone, since that acceptance check covers it. The loop's own check now only stops polling once the wait has ended.
   - `settledBy` now takes an unbounded deadline (`Infinity`, when a caller sends no `waitBy`) and arms no timer for it, rather than an overflowing one. A new unit case covers that.
2. **The spec promised an answer when the writer completed in time.**
   - The requirement and the positive scenario now say the probe answers only an entry it validated as complete within its wait.
   - A new scenario, "The entry completes in time but is read too late", pins the hard cutoff: the entry completes before the deadline, but is read only after it, so the turn awaits reconciliation.
   - The design, `src/agents/ARCHITECTURE.md` and `tooling/deployment/README.md` say the same.
3. **The guest tests couldn't tell whether the guest passed `waitBy`.** The probe tests in `shared-vm-turn-end` now run on the shared monotonic clock (`detailClock`). Two new guest tests advance it past 12 s while the timeout signal and the connection stay live:
   - In the first, the entry completes within the wait, between polls. After the clock passes the deadline, the next poll would read it complete, and the probe must require reconciliation. This is the new scenario.
   - In the second, a read is held across the deadline. The probe must settle before the read is released, and the read must close its handle once released.

   The round-25 test that holds a read across an aborted wait now also requires the probe to settle before release, and checks the handle closes.
4. **Below bar, fixed.** The held-read notification is now `startedBefore(probe)`. It is raced against the probe's settlement and a 5 s bound. Each probe wait in these tests is bounded too (`settledWithin`), so a regression fails in seconds, not at the 60 s timeout.

**Test clocks.** `detailClock` keeps the entry wait's timer apart from the detail timers (`clock.entryWaits`), so the detail-budget tests' timer lists are unchanged. `pollClock` holds polls from both `entryWait` and `awaitRecordedEnd`.

### Pre-review impact check

- **Readers of the changed code.**
  - **`awaitRecordedEnd`:** called by the guest, `shared-vm-journal` and `shared-vm-detail-budget`. All of them were run, along with the process files that run a real guest.
  - **`settledBy`:** I searched `src` and `tests` for `settledBy(`. It is used by the guest's publication wait (`guest-turn.ts`), `endWithDetail` and the unit tests. Their deadlines are finite (`detailDeadline` caps them), so the `Infinity` branch is new to the probe alone. The abort listener is now added before the timer is armed; the early return for an already ended signal is unchanged.
- **Siblings: per-step deadline logic made redundant.** I searched `journal.ts` for `overdue(`:
  - the check before each poll read is kept, to stop the task;
  - the check after each read is removed;
  - `endWithDetail`'s check after decoding the fields is kept, as it guards a synchronous decode, not I/O;
  - `settledBy`'s acceptance check is the one rule.
- **What moved.** The probe's first read now runs inside the race. The detail read starts only after the race is won, as before.
- **Set and cleared.** `waitBy` is set once by the guest. The race's timer and abort listener are cleared in `settledBy`'s `finally`.

### Adversarial pass

I made this pass myself on the working tree before the checks:

| Case | Result |
| --- | --- |
| The deadline passing while the probe is in an open, a read, a close or a poll | The race settles the probe in every case. The tests hold the read; an open or close sits inside the same task. |
| A deadline already spent when the probe starts | `settledBy` returns at once, and the task's first check starts no read (the journal case asserts no file is opened). |
| A missing entry | The error comes back through the task and is rethrown. If the deadline passes first, the turn requires reconciliation. |
| A task left running after losing | It stops at its next check, and never rejects. |
| No `waitBy` | Only the signal ends the wait, with no timer. The 12 s timeout signal still bounds the guest. |
| Teardown | A held read's handle is joined from open to close by `scopedFiles`. |

### Mutations

Each was applied to a copy-backed file, the named tests run, then the file restored from the backup and checked with `cmp`.

| Mutation | Result |
| --- | --- |
| `serveGuestTurn` doesn't pass `waitBy` | both clock-driven guest tests fail: `the probe hadn't settled in 5000 ms` |
| `journal.ts` at `a5d9b867` (round 25's per-step checks) | both held-read guest tests fail: the probe stays pending until the read is released |
| The task's stop check removed | the "starts no further read" guest test fails |
| `settledBy`'s acceptance check removed | two existing tests fail: the detail-deadline unit test, and the detail-budget pause test |
| `settledBy` arming a timer for `Infinity` | the new unbounded-wait unit case fails |

### Checks on the fixes

These ran on the working tree that became the round's fix commit:

| Check | Result |
| --- | --- |
| Three runs of `shared-vm-detail-budget`, `shared-vm-journal`, `shared-vm-raw-output`, `shared-vm-turn-end`, `shared-vm-guest-claim`, `scoped-fixtures`, and the `shared-vm-detail-deadline`, `shared-vm-turn-end-codec` and `test-scope` unit tests | 142 of 142 each time |
| `integration/pg/agents/shared-vm-lost-report` and the process files `shared-vm-terminal`, `shared-vm-policy` and `stage-profile-vm`, each under `timeout 900` | 5, 3, 31 and 8, all passing. These ran before the last edit, a type-driven guard that refuses an `ended` result; settledBy's acceptance check already refuses that result, since the wait has ended |
| `intake-server`'s `test:unit` | 622 of 622, also before that edit |
| `pnpm typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `openspec validate --strict`, `pnpm test:known-issues` and `git diff --check` | all passing |
| `pnpm test:intake` | left to CI |

## 2026-12-14 — Merge of `main` (fc27585f) into PR-D

The merge was needed because `main` moved the intake tests next to their code, named them by kind and grouped each file in one `describe` (#801, #802, #804). It also replaced several local helpers with `@invimport/test-kit`. Only the merge is in this commit. No behaviour changed.

### Conflicts and how they were resolved

- **Six test files changed here and moved on `main`.** Each was merged three ways against `main`'s file, with the `describe` wrapper taken off for the merge and put back after it. The import paths became `#test/support/` and `#test/fixtures/`.

  | Old path | New path |
  | --- | --- |
  | `integration/local/agents/shared-vm-journal` | `src/agents/shared-vm/journal.functional.test.ts` (functional, because its kill cases start child processes) |
  | `integration/local/agents/shared-vm-raw-output` | `src/agents/shared-vm-raw-output.functional.test.ts` |
  | `integration/local/agents/shared-vm-turn-end` | `tests/agents/shared-vm-turn-end.functional.test.ts` |
  | `integration/pg/agents/startup-timeouts` | `tests/agents/startup-timeouts.integration.test.ts` |
  | `system/process/agents/shared-vm-terminal` | `src/agents/shared-vm-terminal.functional.test.ts` |
  | `unit/local/agents/shared-vm-turn-end-codec` | `src/agents/shared-vm-turn-end-codec.test.ts` |

  The only conflicts inside them were import lists, and the lost-ACK case in `shared-vm-terminal`. For that case I took `main`'s version, which owns the runner through `ownedTask`. #711's TODO is narrowed to the peers that are still unowned.
- **Tests added by this PR moved to the same layout.** The placement check set each kind:

  | Old path | New path |
  | --- | --- |
  | `shared-vm-detail-budget` | `src/agents/shared-vm-detail-budget.functional.test.ts`. Its support starts processes. Its one top-level `await` became a `before` hook. |
  | `shared-vm-lost-report` | `tests/agents/shared-vm-lost-report.functional.test.ts`. It was in the PG tier, but `vm-hops` support reaches process helpers, so the check refuses it as integration. |
  | `shared-vm-detail-deadline` | `src/agents/shared-vm/journal.detail-deadline.test.ts` |
  | `test-scope` | `tests/support/test-scope.test.ts` |
  | `scoped-fixtures` | `tests/support/scoped-fixtures.test.ts` |
- **`tests/support/vm-hops.ts`.** I kept this PR's scoped `pairedGuestSocket` and took `main`'s removal of the local `deferred`. Callers now import `deferred` from `@invimport/test-kit`, and `freePort` comes from `@invimport/test-kit/io`.
- **`src/agents/ARCHITECTURE.md`, `design.md` and `tasks.md`.** I kept this PR's text, then updated the current-state test paths and file names to `main`'s layout. Historical "ran on" records keep the names they ran under.
- **Migrations.** This PR adds none.

### Test kit overlap

| Helper | Decision |
| --- | --- |
| `deferred` | Now taken from the kit. |
| `testScope` and the kit's `ownedResources`, `ownedTask` and `settlesWithin` | They overlap only in part. The kit releases resources in reverse order and joins a task with a bounded wait. `testScope` also tracks pending work until it is joined, destroys sockets between two joins, holds gates and abort controllers, and fails a scope that never joined. Folding it in is not trivial, so it isn't done in the merge. Recommendation: build `testScope`'s disposal on `ownedResources` in a follow-up, and keep its join and socket rules as a layer on top. |
| The turn-end test's `settledWithin` | Overlaps the kit's `settlesWithin`. The kit version returns a boolean, not the value, so the test's version stays for now. |

### Checks on the merge

| Check | Result |
| --- | --- |
| Three runs of `shared-vm-detail-budget`, `journal`, `journal.detail-deadline`, `shared-vm-raw-output` (src), `shared-vm-turn-end`, `shared-vm-guest-claim`, `shared-vm-turn-end-codec`, `scoped-fixtures` and `test-scope`, under the placement guard | 145 of 145 each time, every case inside a suite |
| `shared-vm-lost-report` | 5 of 5 |
| `shared-vm-terminal` | 3 of 3 |
| `startup-timeouts` | 10 of 10 |
| `shared-vm-policy` | 31 of 31 |
| `stage-profile-vm` | 8 of 8 |
| `tests/agents/shared-vm-raw-output` | 1 of 1 |
| `test:unit` | 1199 of 1199 |
| `typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `test:known-issues` and `openspec validate --strict` | all passing |

Each of the six files in the middle rows ran under `timeout 900`. `git diff --check` flags only a blank line at the end of `openspec/changes/import-parity-with-cli/notes.md`, which came from `main` unchanged.

## 2026-12-14 — PR-D review round 27 (on f6e9a352)

### Findings and fixes

1. **The probe's record read had its own deadline.** After the entry wait validated an entry, `endWithDetail` gave the record a fresh 200 ms read budget, capped only by the host's deadline less the answer's reserve. A read that started just before the probe's 12 s wait ended could run past it. This is Mitch's "one race for the whole wait" rule, applied to the read that follows validation.
   - `endWithDetail` now computes one absolute deadline through the existing helper: `detailDeadline(start, DETAIL_READ_BUDGET_MS, readBy, waitBy)`. There is no second check. A replay passes no `waitBy`, so its deadline is unchanged.
   - A read still running at `waitBy` is dropped as `late`, and the probe answers its outcome alone.
   - The spec gains the scenario "The record is still being read when the probe's wait ends". The design, `src/agents/ARCHITECTURE.md` and the `awaitRecordedEnd` comment say the same.
   - A new guest case in `shared-vm-detail-budget.functional.test.ts` drives this through `serveGuestTurn` on the shared clock. The probe's timeout signal is replaced by one that never fires, and the host's budget is 30 s. The entry is validated 100 ms before the wait ends, and the record's read is held. The clock then passes the wait's end and the read is released. The guest must answer `{ terminalOutcome: 'agent_turn_failed' }` alone and log one `late` drop. The read's timer must be armed for 100 ms.
2. **Test placement.** The merge had made all of `journal.test.ts` functional because a few of its cases start processes. A per-case trace found the same mixing in three other moved files: it recorded which test was running whenever a child process or worker started. Each file is now split, and the unit half runs under the unit guard:

   | File | Unit half (in-process cases) | Functional half |
   | --- | --- | --- |
   | `src/agents/shared-vm/journal` | `journal.test.ts`, 28 cases, including main's exact redelivery, concurrent delivery, disconnect during final progress and terminal-probe cases | `journal.functional.test.ts`: the plain-Node load and the three killed-writer cases |
   | `src/agents/shared-vm-detail-budget` | `.test.ts`, the 10 held-read and late-read cases | `.functional.test.ts`, the 23 guest and coordinator cases |
   | `src/agents/shared-vm-raw-output` | `.test.ts`, 20 cases | `.functional.test.ts`, 12 cases |
   | `tests/agents/shared-vm-turn-end` | `.test.ts`, 4 cases | `.functional.test.ts`, 17 cases |

   - The tool worker's held-request case starts no process, but it connects to the provider proxy. The unit guard refuses that connection, and integration files must reach a database. So that case stays functional.
   - `shared-vm-terminal`, `shared-vm-lost-report` and `startup-timeouts.integration` aren't mixed. Every case in the first two starts a process, and `startup-timeouts` uses PostgreSQL in every case.
   - Each pair's shared helpers moved to process-free support modules rather than being copied:
     - `tests/support/journal-reads.ts`;
     - `held-read.ts`;
     - `raw-output-fixtures.ts`;
     - `turn-end-fixtures.ts`, which holds the SENT and RECEIVED tables.

     `probedUntilAbandoned` now takes the poll clock as an argument.
   - `vm-hops.ts` reaches `vm-pairing.ts`, which starts processes, so a unit file can't import it. Its process-free helpers moved to `tests/support/vm-wire.ts`, and its callers import them from there: `frameBytes`, `closes`, `wire`, `guestManifest`, `viaProxy`, `toolWorkerListening`, `toolWorker` and `scopedDirectory`.
   - A name comparison against the pre-split files shows every case kept.
3. **Below bar, fixed: stale paths and tiers.** These now name the current files and kinds:
   - in `tasks.md`, task 6's TDD and verification lines, 6.2.2's heading and task 4's file;
   - in `design.md`, the PR-D test plan.

   `shared-vm-lost-report` is named as functional. The baseline "ran on" records in tasks 1, 2 and 6.1 keep the paths they ran under, as history.

### Sibling search: deadlines computed after an earlier wait

I searched `src/agents/shared-vm/*.ts` and `session-runner.ts` for `detailDeadline(`, `readBy`, `waitBy`, `deadline_ms`, `endsAt` and `performance.now() +`.

| Site | Earlier wait before it | Decision |
| --- | --- | --- |
| `journal.ts` `endWithDetail`, probe path | The entry wait | Fixed: capped by `waitBy` |
| `journal.ts` `endWithDetail`, replay path (`journalTurnEnd`) | None. The replay reads at once. | Unchanged. `readBy` already bounds it. |
| `guest-turn.ts` `readBy` | The wait for the command since the greeting | Already absolute. It counts from `greetedAt`, so time spent waiting for the command is already used. |
| `guest-turn.ts` probe `waitBy` and its 12 s timeout signal | None | Both set together, once |
| `guest-turn.ts` publication wait after the turn | The turn | Already absolute: `detailDeadline(now, DETAIL_WRITE_BUDGET_MS, hostDeadline - DETAIL_REPORT_RESERVE_MS, cutoff - reserve)` |
| `guest-turn.ts` reap-receipt wait | None | One deadline before the loop |
| `coordinator.ts` journal probe | Earlier candidates and the waits for a relay | Already absolute. `endsAt` is computed once, and each later peer is sent `remainingMs(endsAt)`, not a fresh 45 s. |
| `coordinator.ts` status and catalog `endsAt`, `session-runner.ts` `deadlineAt` and `retryFenceRefusal` | Not probe or turn-end reads | Computed once, and out of scope |

### Pre-review impact check

- **Readers of `endWithDetail`'s deadline:**
  - the probe, through `awaitRecordedEnd` from the guest and the tests;
  - the replay, through `journalTurnEnd`, which passes no `waitBy`, so `detailDeadline` ignores the undefined limit.

  The detail-budget allowance tests and the replay tests are unchanged and pass.
- **Siblings:** see the search above.
- **What moved.** No production code moved. The test moves changed only which runner and guard each case runs under. In the turn-end functional file, the held-request case now comes first.
- **Set and cleared.** `waitBy` is set once by the guest. The read's timer and abort listener are cleared in `settledBy`'s `finally`, as before.

### Adversarial pass

I made this pass myself on the working tree:

| Case | Result |
| --- | --- |
| `waitBy` already passed when the read would start | No read and no event, as for any read with no time left. Validation had to beat `waitBy`, so this is only a pause between the two. |
| The 12 s timeout signal fires at about the same time as `waitBy` | Either one drops the read as `late`. |
| No `waitBy`, as on a replay or from an older caller | `detailDeadline` treats it as unbounded, so the deadline is the same as before. |
| `readBy` earlier than `waitBy` | `readBy` still decides. The existing allowance tests cover it. |
| A unit half reaching a process, network or effectful support | `lint:tests` and the guard refused the held-request case, which moved back to functional. Every other unit half passed under the unit guard three times. |
| A case lost in a split | A name comparison against the pre-split files found none missing. |

### Mutations

| Mutation | Result |
| --- | --- |
| `endWithDetail` without `waitBy` in its cap, before and after the split | The new guest case fails, alone in its file. It was applied to a backed-up file and restored with `cp`, then checked with `cmp`. |

### Checks on the fixes

| Check | Result |
| --- | --- |
| Three runs of the unit files: `shared-vm-detail-budget`, `shared-vm-raw-output`, `shared-vm-turn-end-codec`, `journal.detail-deadline`, `journal`, `tests/agents/shared-vm-turn-end` and `scoped-fixtures` | 84 of 84 each time |
| Three runs of the functional files, each under `timeout 900`: `shared-vm-detail-budget`, `shared-vm-raw-output` (src), `shared-vm-terminal`, `journal`, `shared-vm-lost-report` and `shared-vm-turn-end` | 64 of 64 each time |
| `shared-vm-guest-claim`, three runs | 1 of 1 each time |
| `pnpm test:intake:unit` | 1261 of 1261 |
| `typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `test:known-issues`, `openspec validate --strict` and `git diff --check` | all passing |
| `pnpm openspec:overlap --change name-agent-failure-causes` | two errors about requirements this round didn't touch ("A turn without a free VM connection goes back to the queue" with `catch-version-skew-early`, "Memory exhaustion is its own failure" with `explicit-agent-turn-state`). The same two appear at f6e9a352. |
| Full integration and functional tiers, and VM runs | left to CI. No VM run. |

## 2026-12-14 — Merge of `main` (5f760219) into PR-D

[#803](https://github.com/MitchReyno/InvenTree-Importer/pull/803) added lane credentials: each guest is started for one turn or check on a lane, greets with that `lane`, and refuses a command whose `credential` isn't its own. A probe lane reads the keeper's removal records. Seven files conflicted. Only the merge is in this commit, with the test changes it needs to keep both sides' behaviour.

### Conflicts and how they were resolved

- **`guest-turn.ts`.** Both sides' options are kept (`journalFiles`, and `main`'s `lane` and `removalRecords`), and so are both greetings' keys (`deadline_ms: true` beside `lane`). `deadline_ms` is still taken out of the packet before the command, so it stays outside the journal digest; `main`'s `credential` is part of the command and its digest, as on `main`. The probe takes `main`'s order and this PR's reads: the run's removal record first, then the journal. Without a removal record the probe waits for an incomplete entry as before (`awaitRecordedEnd`, 12 s, `waitBy`, `readBy`). With one, the journal can't change, so it reads once without waiting (`recordedEnd`, same `readBy`, the connection's signal). An absent or incomplete entry of a removed run answers `worker_removed`, as on `main`; any other read error still throws. The reap probe and the turn's credential check are `main`'s.
- **`coordinator.ts`.** `main`'s imports and its `journalProbeMs` timing are kept. The journal probe's deadline is now worked out at the call site: the earlier of the probe budget (`turnTiming.journalProbeMs ?? JOURNAL_PROBE_MS`) and the turn's deadline, passed as `endsAt`. `probeTerminal` sends each guest `deadline_ms` as the time left before it, so a retried probe keeps the first deadline. `main`'s `worker_removed` answer settles as `agent_process_failed`, and `readProbeAnswer` keeps this PR's provider argument.
- **`tests/support/vm-hops.ts`.** `bridgeFixture` keeps this PR's `testScope` ownership and takes `main`'s lane relay. `laneRelay` now takes anything with `after`, so a scope registers its teardown. `guest` offers its lane on the greeting's route: a greeting that turns the subscription off is the API-key route's guest, on a `none` lane. `connectGuest` became `realLane(route)`, because a guest that connects without an offer is now refused. `guestOptions` keeps its scope and adds `main`'s `GUEST_LANE`.
- **Test files.**
  - `shared-vm-raw-output`, `shared-vm-turn-end` and `shared-vm-terminal` take `main`'s `.greeted` lane pattern with this PR's scope and deadline assertions. `shared-vm-terminal`'s dropped-probe retry now checks that the retry's `deadline_ms` is no more than the first's.
  - `shared-vm-lanes` (from `main`) strips `deadline_ms` from its probes. Its replacement-probe case also checks that the retry was sent at least 2 s less. Its guest-lane case uses a scope.
  - Hand-built commands to a real guest in `shared-vm-detail-budget` and `shared-vm-turn-end` now name `GUEST_CREDENTIAL`.
  - Real guests that serve a coordinator's command use the lane it started (`binding`). The detail-budget replays name that lane's credential, because the digest covers it.
  - `shared-vm-lost-report`'s inline peers are now offered through `offerGuest`.
  - `the fixture greeting is the real guest's` compares the greeting without its `lane` and checks the lane separately.
  - The probe answer table's `worker_removed` row is now produced, not injected.
- **New case.** `shared-vm-lanes`' interrupted-attempt case gains an `incomplete` row: a removed run with a digest-only entry settles as `agent_process_failed` in under 6 s, so the probe didn't wait out its 12 s.
- **`tooling/deployment/README.md`.** "Lost turn acknowledgement" takes `main`'s rewrite and its bullets, adds "never past the turn's own deadline", and keeps this PR's paragraphs on the detail record and the probe's wait. The wait paragraph now says it applies only without a removal record.
- **`design.md` and `src/agents/ARCHITECTURE.md`.** One sentence each on a removed run's probe.

### Mutations

| Mutation | Result |
| --- | --- |
| A removed run's probe waits as an unremoved one does | `shared-vm-lanes` interrupted-attempt case fails (`plain incomplete`) |
| The journal probe's `endsAt` ignores the turn's deadline | `the coordinator's reading of each probe answer` fails |

Each was restored with `cp` from a backup, checked with `cmp`.

### Checks on the merge

| Check | Result |
| --- | --- |
| Unit files: `shared-vm-detail-budget`, `shared-vm-raw-output`, `shared-vm-turn-end-codec`, `journal.detail-deadline`, `journal`, `tests/agents/shared-vm-turn-end`, `scoped-fixtures` and `test-scope` | 89 of 89 |
| Functional files under `timeout 900`: this PR's six, and `shared-vm-lanes`, `shared-vm-guest-claim`, `shared-vm-policy`, `shared-vm-turn-capacity` and `stage-profile-vm` | 141 of 141 |
| The other bridge files under `timeout 900`: `concurrent-relay-turns`, `shared-vm-deliveries`, `shared-vm-tool-images`, `stale-slots`, `shared-vm-cancellation`, `shared-vm-tools` and `shared-vm-lane-sequence` | 31 of 34, with the 3 VM-only cases skipped |
| `typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `test:known-issues`, `openspec validate --strict` and `git diff --check` | all passing |
| Full integration and functional tiers, and VM runs | left to CI. No VM run. |

## 2026-12-14 — PR-D review round 28 (on 7601538d)

### Findings and fixes

| # | Finding | Decision |
| --- | --- | --- |
| 1 | High: `main` moved again ([#803](https://github.com/MitchReyno/InvenTree-Importer/pull/803)), with seven conflicting files | Merged as its own commit, recorded in the section above |
| 2 | Medium: the held-request case in `shared-vm-turn-end.functional.test.ts` starts no process, so selected by name it fails the placement guard | `toolWorkerListening` exposes `proxyClosed`, which resolves on the real proxy server's own `close` event. The case asserts it after the terminal frame and the socket's end, in place of a connection attempt after the close, which the unit guard refuses. It moved to `tests/agents/shared-vm-turn-end.test.ts` (unit) |
| 3 | Low, fixed anyway: task 4's verification runs only the unit half | `tasks.md` names the focused functional invocation too |
| 4 | The two OpenSpec overlap errors | Recorded in the open items at the top: they block the final sync-and-archive, not this PR |

### Every functional case starts a process

Method: a local script, not committed. For each of this PR's six functional files, it lists the cases from one spec-reporter run. Then it runs each case alone (`--test-name-pattern` anchored to its exact name) under the placement guard, with a tracer loaded first. The tracer wraps `node:test`'s `test` with `AsyncLocalStorage` and records every child process spawn, synchronous exec and worker with the name of the test running it. A file-level `before` hook that starts a process would satisfy the guard for every case in the file, so the guard's verdict alone isn't enough. The tracer counts only launches inside the selected case.

Result: all 62 selections (23 `shared-vm-detail-budget`, 12 `shared-vm-raw-output`, 16 `shared-vm-turn-end`, 3 `shared-vm-terminal`, 4 `shared-vm-lost-report`, whose fourth runs its nested case, and 4 `journal`) pass the guard, and each launched at least one process inside its own test.

### Pre-review impact check

- **Readers of `toolWorkerListening`'s return.** `toolWorker` spreads it, and the turn-end unit and functional files read `events`, `running`, `port` and `socketPath`. `proxyClosed` is new and read only by the moved case. The `proxy closed` event still marks the worker's call to `close`, so the other cases' event lists are unchanged.
- **Siblings.** I searched with `grep -rn "proxy closed\|viaProxy\|ECONNREFUSED"` across `src` and `tests`. The only connection attempt after a close was in the moved case. Other `ECONNREFUSED` matches are error fixtures in unrelated tests, or the turn-end unit file's tolerated connect error to the worker's own socket, which runs while that listener is registered.
- **Order and state.** The promise is created before the worker runs, so a close before the test awaits it still resolves it. Teardown's `proxy.close()` on an already closed server is harmless, as before.

### Adversarial pass

- A proxy whose close is never called (mutation: the wrapper skips `proxy.close()`): the case times out on `proxyClosed`.
- A proxy whose listener stays open while a held connection lingers: `close` fires only once every relayed connection has ended, so the assertion also proves the held request's connections are gone.
- Selecting the moved case alone under the unit guard passes. The functional file without it still starts a process in every case (above).

### Mutations

| Mutation | Result |
| --- | --- |
| The worker's proxy wrapper doesn't close the real proxy | the moved case times out |

Restored with `cp` from a backup and checked with `cmp`.

### Checks

| Check | Result |
| --- | --- |
| Three runs of the unit files: `shared-vm-detail-budget`, `shared-vm-raw-output`, `shared-vm-turn-end-codec`, `journal.detail-deadline`, `journal`, `shared-vm-turn-end`, `scoped-fixtures` and `test-scope` | 90 of 90 each time |
| Three runs of the functional files: this PR's six, `shared-vm-lanes` and `shared-vm-guest-claim` | 81 of 81 each time |
| Each functional case selected alone, under the guard and the tracer | 62 of 62 start a process |
| `intake-server`'s `test:unit` | 1259 of 1263; the 4 failures are `raw-output.test.ts`'s long-turn marker cases under load, known issue #777. That file isn't changed here and passed 106 of 106 alone |
| `typecheck`, `lint:readability`, `lint:unused`, `lint:tooling`, `lint:tests`, `lint:markdown`, `format:check`, `test:known-issues`, `openspec validate --strict` and `git diff --check` | all passing |
| `pnpm test:intake` and the full tiers | left to CI; no VM run |

These ran on the merge commit `4c48b441` plus this round's changes.
