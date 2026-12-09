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
