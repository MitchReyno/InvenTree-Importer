# Notes

## Review scope and bar

**2026-12-07T19:43+11:00.** Agreed before the next plan review round, after nine rounds on the plan.

**Scope.** The plan must handle these behaviours and event combinations:

- `AgentChild`: any order of exit, close, stdout, stderr, stdin refusal (callback and stream, either order), abort, spawn error, limit refusals, drain and reap timers and the clock; the memory exit and its drain; BI-029's recorder taps; every current user unchanged.
- The refused operator write (PR-D, Claude only): every row of the design's outcome table on host and VM, with the refusal latched once, an earlier failure or cancellation winning, and settlement following its normal rules (pending, acknowledged and withdrawn items, open questions, owed continuations).
- The synthetic lead's checkpoint: every save point, every older checkpoint shape and load-time upgrade, resume after a failure at any write, and the state `synthetic-lead-removal-and-notes` added, all with unchanged behaviour.
- Settlement: BI-029's seven paths, the failure diagnostic built once across fence replays, raw-output retention after the outcome latch, and today's lock and publication order.
- The real-VM smoke modes: each proves its barrier or limit and fails when it is removed, on its own image, with real accounts kept out.

**Non-goals.** The proposal's "Not included" list: `deliveryFailure` precedence and journal cause loss (register item 3), the coordinator's turn lifecycle, the refused-write fix for Codex and other `AgentChild` users, fixing the synthetic lead's known issues, the smoke suite in CI, and changing the VM capacity constants.

**Blocking bar.** A plan defect is blocking when, implemented as written, it gives a defect a real user or caller reaches in normal use on the deployed path, or makes a required test unable to pass or unable to tell the right implementation from a plausible wrong one. The deployed paths (`AgentChild`, the Claude adapter, settlement) take the full bar. The synthetic lead is a fixture agent and the smoke modes are opt-in qualification tooling, so for them only a defect that breaks the refactor's behaviour preservation or a required test's ability to discriminate is blocking. Anything else is recorded in the register, not fixed in the loop.

**Shared rules.** Earlier rounds kept finding cases of five classes. The design states each once, under [Rules applied throughout](design.md#rules-applied-throughout): ground each boundary in the code; a barrier test proves its barrier; settlement promises only what settlement does; failure precedence is stated, not assumed; BI-029's contract keeps one owner. A new finding that is one more case of these is fixed by applying the rule across the plan, not by patching the case.

## Scoped review round 1

**2026-12-07T19:53+11:00.** Reviewed `4c4e4c42`: four blocking findings, two Low. All six were checked against the code and hold; all were fixed in the plan, none rejected.

- **Lead identity state (rule 1).** Settling a lot keeps its stated identity and its observations keep `lotId` (`synthetic-lead.ts:811–850,1409–1455`); each publication replaces the lot's one key. Fixed: the design's lead state table now lists, per field, what sets, clears and reads it, with its invariant; statuses keep the lot on settled observations; the identity is kept apart from `pending`; task 1 tests a checkpoint the current lead writes through settlement, removal and Undo, and multi-key input only if a release wrote it.
- **Spec precedence (rules 3 and 4).** Cancellation is stored over the driver's result (`session-runner.ts:298–306`), and an earlier frame-limit failure survives a memory kill (`session-effort.test.ts:241–251`). Fixed: the added requirement says the stored state follows normal settlement; every outcome scenario names no earlier failure and no cancellation; a new scenario covers cancellation after a refused write; the design's outcome table and task 5 say the same and test both.
- **Admission gate (rule 2).** The overlap check passed with the gate bypassed. Fixed: the first CLI holds its admission reply; with a free lane and the second driver entered, no second guest may be created (`docker events`); after release the second must be created and admitted while the first is live; the bypassed case must fail.
- **Greeting-cancel (rule 2).** Peer-wait timeout cleanup gives the same end state as cancellation (`coordinator.ts:754–800`, `lane-offers.ts:84–103`, `relay.mjs:517–538`), and a `running` sibling may not have greeted. Fixed: the marker is set after the sibling's command is recorded; the peer's `held` line is read; cancellation and removal must finish well inside the 45 s peer wait; a mutation making the wait ignore cancellation must fail.
- **Low, CI coverage.** CI runs the PG and process tiers when intake checks are selected (`.github/workflows/test.yml:107–123`). Fixed in the proposal and design.
- **Low, KI-036.** The sampler is sizing evidence, not kill coverage. Fixed in the register and the proposal.

**Sweep, before patching.**

- Rule 1, each lead checkpoint field after #349, searched with `grep -n "memory\.<field>"` and the observation flag assignments in `synthetic-lead.ts`: `observations` and its `lotId`, `unformed`, `published`, `operatorEdited`, `readFrom`, `fromNote`; `lots`; `pending`; `identityPublished`; `examined`; `items`, `itemTexts`, `itemFromNote`; `estimateSent`; `selectedFrom`; `proposalLots`; `revision`. Wrong in the plan: `identityPublished` (tied to `pending`, several keys) and settled observations losing their lot. The event list also lacked `lotDropped`, `identityForgotten` and `proposalOwned`; added. The others matched once written into the table.
- Rule 2, each smoke barrier: capacity (both cases), admission (always slow, slow once, two turns), gate-cancel, greeting-cancel. Two-turn admission and greeting-cancel had no control that fails with the barrier removed; both now do. Capacity's cases had none either; each now has a control with its limit lifted that must fail. Gate-cancel already had the bypass run and the abort-listener mutation. The slow-admission cases assert the requeue and retry count directly, with no barrier.
- Rules 3 and 4, each spec outcome: in the added requirement, finished, read by the agent, login after memory kill, process failure, still running, cancelled (new) and opening refused; in the modified one, killed for memory, final report lost, write fails first, not for memory, app stopped. Missing preconditions were added to finished, login, still running, killed for memory, final report lost, write fails first and not for memory. Process failure already had them; read by the agent inherits them from the first; opening refused and app stopped keep today's behaviour by statement.

**Impact check of these fixes.**

- Readers of the changed text: tasks 1, 2 and 5 and PR-A, PR-D and PR-F's gates read the state table, the spec scenarios and the smoke rows; each was updated to match. `tasks.md` task 8's fixture list gained the admission hold option the new admission case needs.
- Siblings by search (`grep -n "identity keys\|several\|cancel\|bypass\|negative control\|mutation" design.md tasks.md`): every match now follows the same rule; the old "several identity keys" wording is gone from design and tasks.
- Moved or reordered: nothing in the plan's PR order or prerequisites changed. The greeting-cancel sibling is now started earlier relative to the marker (after its command is recorded), which the marker-removal sentence already covers.
- Set and cleared: the state table's clear column was checked against each `delete`, `filter` and `splice` in `synthetic-lead.ts`; no field gained a new setter or clearer from these fixes.

## Scoped review round 2

**2026-12-07T20:00+11:00.** Reviewed `dd88c462`: two blocking findings and one Low, all further cases of rules 1 and 2. All three were checked against the code and hold; all were fixed, none rejected.

- **Admission fixture can't reach provider start (rules 1 and 2).** The tool worker runs the fake CLI with guest tools (`tool-worker.ts:57`); the fixture reports built-ins only in its guest modes (`session-agent.cjs:501–505`), so a delay-only configuration fails with `agent_tool_refused` before `onStarted` (`session-adapters.ts:226–240`), and the gate is released in the driver's `finally` (`coordinator.ts:813–818`), not on provider start. Fixed: every admission and gate case runs the fixture in `guest-tools` mode with the sealed manifest's built-ins, delay and hold settings are independent of the mode, and the two-turn case waits for the first turn's provider-start report before accepting the second guest's launch.
- **`/7` identity checkpoint is one commit (rule 1).** On `/6` a stated identity is saved at once (`synthetic-lead.ts:1409–1415`); on `/7` a successful proposal's ownership, key, selection and settlement are saved by one checkpoint in `settle` (`:838–850`, `:1442–1456`). Fixed: a composite `/7` `identityPublished` event saved once, the `/6` `identityStated` kept saved at once, and a `/7` failure-injection case around that checkpoint.
- **Low, BI-029 status (rule 1).** The proposal said #329 was open; it merged (`58f07a32`). Fixed, with the implementation gates kept separate.

**Impact check.** Readers: task 1's failure-injection test, task 2's codec, and task 8's fixture list and admission process test were updated to match. Siblings, by `grep -n "saved at once\|next save\|checkpoint" design.md tasks.md`: every other save-timing statement concerns events that today save once each; none combines several changes in one checkpoint besides `/7` publication and `settle` itself, which `lotSettled` already covers. By `grep -n "controlled-provider\|guest-tools\|onStarted" design.md tasks.md`: the gate-cancel case also uses `controlled-provider`; its first CLI is held before `system/init`, and the task now puts it in `guest-tools` mode too. Nothing moved in PR order or prerequisites.

## PR-B: `AgentChild` characterization

**2026-12-08.** Task 3 on `test/explicit-agent-turn-state-child-characterization`, from `interactive-app` at `069f00f2`. Test-only: `intake-server/tests/agent-child-lifecycle.test.ts`, passing on today's code.

**Task 3.1: orderings against the design's event table.** Each input of the table, and the orderings the design's verification lists, with the case covering them. "Existing" means `agent-child.test.ts` already covered it; the new file covers it as well, so task 4 has one file to read.

| Input or ordering | Case |
| --- | --- |
| constructor; abort before spawn | cancelled before the CLI starts never spawns it |
| spawn `error` | a CLI that cannot be spawned fails as unavailable |
| `exit` after the last output | a CLI that exits after its last frame is read to the end |
| `exit` before the last output (clean exit, descendant still writing) | output after a clean exit is still read |
| `close` with a partial line, final only at `close` | an unterminated last line is a truncated frame, at close |
| `close`, `json` framing, trailing body in two chunks and malformed body, each final only at `close` | json framing parses the trailing body at close, and refuses a malformed one |
| stdout refusals: output, queue, frame (terminated and not), UTF-8, JSON; stderr past 128 KiB | each output limit refuses the turn with its own code |
| abort before output | cancelled before any output stays cancelled |
| abort after output, with a frame queued; escalation of a group ignoring `SIGTERM` | a cancelled group … loses its queued output and is killed by the escalation |
| `close()` reap needing several kills, after the CLI's streams have closed | after the streams close, the reap sends `SIGKILL` every tick until the group is gone |
| `close()` reap deadline reached with the group still there after the streams closed | a group still there at the reap deadline after the streams close is reported pending, and reaped by a later close |
| `send()` after the output closed and after `close()` | a send after the output has closed, and after close, is refused without a write |
| stdin `error` (EPIPE) after a result, clean exit | today a write refused by a CLI that exits cleanly after its result discards the result |
| stdin `error` (EPIPE), failing exit: `close` keeps `agent_input_closed` | today a write refused by a CLI that fails keeps the closed input |
| stdin `error` (EPIPE), then a memory exit: `close` replaces `agent_input_closed` with `agent_memory_exhausted` | a write refused by a CLI the kernel then kills for memory reports the memory exit at close |
| `send()` after `exit` was seen | a send once the CLI has exited fails only in its callback and does not fail the turn |
| last queued frames read after the deadline by the clock, timer not run; memory exit on the next read | queued frames are read after the drain deadline has passed by the clock |
| stdout past the deadline, before the timer | output past the drain deadline is discarded before the timer runs |
| stderr past the deadline, before the timer | error output past the drain deadline is discarded before the timer runs |
| `close()` before and after a memory exit's deadline | close before or after the drain deadline still reads the queued frames, then the memory exit |
| drain timer firing early | a drain timer that fires just before its deadline waits again (existing: … still ends the read) |
| failure, then memory exit | a failure followed by a memory exit keeps the failure (existing: a send refused after an earlier failure) |

The two refused-write cases task 5 changes are marked `TODAY'S REFUSED WRITE` in the file.

**Finding: a callback-only refusal.** Node destroys the child's stdin at its `exit`. A write started after that, while the output is still open, fails only in its callback, with `ERR_STREAM_DESTROYED`. No stdin `error` follows, so `AgentChild` records no failure and keeps reading the output, while `send()` still rejects with `agent_input_closed`. A write in flight when the CLI exits reaches the other sequence: its callback fails with `EPIPE`, then the stdin `error` event, then the exit, on macOS and on Linux. The Claude adapter never starts a write after an observed exit: its delivery checks `child.exited` with no `await` before `child.send()` (`session-adapters.ts:267–281`), so for Claude only the in-flight sequence matters. The Codex adapter's delivery has no exit guard, so its rejected steer reaches `failDelivery` and aborts the turn (`session-adapters.ts:83–115,449–455,621–635`). Round 1 corrected this note, which first said the callback-only path loses Claude turns too; the design, task 5 and KI-035 now tell the two sequences apart. The case "a send once the CLI has exited" pins the callback-only sequence.

**Task 3.3: discrimination.** Each mutation was made in `child.ts` after copying it aside, and restored from the copy (diff empty after):

- Early drain timer: the timer wakes only past the deadline and never re-arms. The new early-timer case fails. As first written, it held the clock 199 ms past the exit as the test saw it, which was already past the deadline, and passed under the mutation. It now freezes the clock from the start, so the deadline is known exactly.
- Refused-write discard: the stdin `error` handler ignores the error. Both `TODAY'S REFUSED WRITE` cases fail.

**Task 3.4: runs.** The new file with `agent-child.test.ts`, 38 tests a run since review round 1 (35 before it). The table is from after review round 3:

| Host | Runs | Pass | Fail | Hang | Time a run |
| --- | --- | --- | --- | --- | --- |
| macOS | 1 | 1 | 0 | 0 | 7.6 s |
| Linux, `node:24.22.2-bookworm` under `docker run --init` | 30 | 30 | 0 | 0 | 7.2–8.4 s |

The Linux runs copied the worktree without `node_modules`, installed it there (`pnpm install --frozen-lockfile --filter @invimport/intake-server...`) and ran each pass under `timeout 60`; a hang would exit 124. Before round 1, the 35-test file passed 30 of 30 on Linux too (7.2–11.2 s a run), as did an earlier loop before the early-timer fix. The intake-server fast suite passes, 989 of 989.

### PR-B review round 1

**2026-12-08.** Reviewed `98fe301e`: five blocking findings and a Medium follow-up. All hold. Findings 1, 2, 4 and 5 are one class, design rule 2 (a barrier test proves its barrier), so the rule is applied across the whole file rather than per case: every case witnesses the event it claims, and each has a mutation in `child.ts` that fails it.

How each case now witnesses its event:

- A recording output tap and the CLI's own Node events (each write's callback, the stdin `error` event, `exit`, `close`) go into one ordered log.
- The CLI acts only when the test releases it, by a marker file, never after a sleep: the late frame after a clean exit, the exit that refuses backed-up writes, the memory kill and the descendant's late output.
- The drain cases run on a clock the test sets and mocked timers, so the drain timer runs only when the test ticks it. Waits use the real clock.
- A write backed up behind a stalled CLI is shown by `writableNeedDrain`, not by sending until a refusal.

Fixes:

1. **Drain guards not witnessed.** Stdout and stderr are now separate cases, each waiting for the tap to report the late chunk discarded (or the late error output refused) before reading. The queued-frames and close cases move the clock past the deadline, or leave it short of it, with the timer pending.
2. **Refusal sequence not witnessed.** The three in-flight cases assert the sequence they reach: write callback `EPIPE`, then stdin `error` `EPIPE`, then `exit`. That order held in every run on macOS and in a Linux `--init` probe (15 of 15). The callback-only case asserts the write was attempted and failed with `ERR_STREAM_DESTROYED`, and that by `close` no stdin `error` arrived. The reverse order (event before callback) is not reached by a real process here; task 4's transition tests drive it as a control, as the design now says.
3. **Queue capacity and refused-then-memory missing.** Added: a queue smaller than the output limit refused as `queue limit` (told apart by the tap's reason), and a backed-up write refused by a CLI the kernel then kills for memory, which reads `agent_memory_exhausted`.
4. **Reap deadline never reached; leak on readiness timeout.** The readiness check is inside `try`, with `close()` in `finally`. A new case keeps the group answering through the deadline (no kill takes, the probe says it is there), asserts `ResearchReapPendingError` after at least 2 s, restores `process.kill` and reaps the real child.
5. **Pre-abort did not prove no spawn.** The case spies the `spawn` boundary `AgentChild` imports (`syncBuiltinESMExports`) and asserts no call, with a control that the same turn not cancelled calls it once.

The Medium follow-up is a plan fix in this PR: the design's refused-write section now tells the in-flight sequence from the callback-only one, task 5 adds a callback-only `'awaitExit'` control and an assertion that Claude attempts no delivery write after an observed exit, and KI-035 separates the in-flight case (both adapters) from Codex's write after the exit.

Mutations, each made in `child.ts` after copying it aside and restored from the copy (`cmp` clean after):

| Mutation | Cases that fail |
| --- | --- |
| `exit` ends the output | output after a clean exit; send once the CLI has exited; early drain timer; json framing |
| no queue limit | each output limit |
| spawn before the abort check | cancelled before the CLI starts |
| abort listener not added | cancelled before any output; cancelled group escalation; failure then memory exit |
| no escalation timer | cancelled group escalation |
| no reap deadline | reap deadline |
| reap kills once only | reap every tick; reap deadline (the run then hangs on the unreaped child until its 300 s bound) |
| stdin `error` ignored | both `TODAY'S REFUSED WRITE` cases |
| `send()` refuses once `exit` is seen | send once the CLI has exited |
| memory exit does not replace `agent_input_closed` | refused write then memory exit |
| no stdout drain guard | output past the drain deadline |
| no stderr drain guard | error output past the drain deadline |
| timer-only cutoff | queued frames after the deadline; output and error output past it; early drain timer |
| drain timer not re-armed | early drain timer |
| memory exit replaces any failure | failure then memory exit |
| `close()` drops the queue | close before or after the drain deadline |

Pre-review impact check:

- Readers of the changed code: the file is test-only, and `agent-child.test.ts` is unchanged. The private `child` field and `process.kill`, `spawn` and `performance.now` are mocked per case and restored in `finally` or `t.after`.
- Siblings: `grep -n "setTimeout(resolve\|await new Promise((resolve) => setTimeout" tests/agent-child-lifecycle.test.ts` finds none left; every wait is `until`, `within` or a release.
- Mocked timers are on only in the drain cases. They stay on for the operation under test, including the two cases whose `close()` is that operation, and are reset in `finally` before cleanup's `close()`; `close()`'s own waits use `timers/promises`, which the mock does not cover.

Checks after the round: the 3.4 runs below (macOS once, Linux 30 of 30); intake-server fast suite 989/989; typecheck, `lint:readability`, `format:check` and `lint:markdown` clean; `test:known-issues` 38/38; `openspec validate --strict` valid.

### PR-B review round 2

**2026-12-08.** Reviewed `f9f58259`: five blocking findings and a Low. All hold. Findings 1 to 4 are design rule 2 again, and finding 5 rule 1 again. Because this is the second round in a row on the same class, the rule is now a checklist that every case in the file is held to, and that every later case must meet:

- **(a) Every ordering a case claims is forced, not observed.** The test holds the output, the exit or the close with a marker until it has asserted the state before it, and asserts that state, including a read still pending over a bounded window, before releasing it. The Node-reported sequence of a refused in-flight write (callback, then `error`, then `exit`) is the one exception: it is the platform's order, which the cases record and assert, not an order they claim `AgentChild` imposes.
- **(b) Every "nothing happened" claim is witnessed at the boundary where it would happen, at the time it would happen.** No write attempted is shown by `write call`, logged synchronously when `stdin.write` is called, staying unchanged through the refusal and 50 ms after it (amended in round 3: the round-2 witness counted callbacks, which a scheduled write could run after the assertion); no spawn by the spawn spy's call count; no input error by the log at the witnessed `close`. Each witness has a case where it does fire, so it is shown to be live.
- **(c) Every loop is bounded and fails with a diagnostic** (amended in round 3: every loop, not only those waiting on a stream state). A loop whose body can complete without yielding to the timers needs a count bound, since a time bound never gets to run. `until` (3 s), `within` (3 s by default, 5 s for `close()` under a reap mock), `stillPending` (100 ms), `sendUntilBackedUp` (at most 64 sends) and `readAll` (at most the frames each case expects) each fail naming what never happened, inside the `try` whose `finally` closes the child.
- **(d) Each case's negative control is named in the table below.**

Fixes:

1. **JSON parse at close, and the exit after the last frame.** The JSON case writes the whole body, exits, and keeps the output open through a descendant; with the body and the exit witnessed, a read stays pending for 100 ms, and only the release returns the body. The exit case queues both frames, asserts no exit yet, then releases the exit and reads after the witnessed close.
2. **No write after close.** The post-close send case records the CLI's events and asserts no write callback after Node's `close` or after `AgentChild.close()`; the callback-only case stays as its contrast.
3. **The memory replacement happens at close.** A descendant that does not inherit the input holds the output open, and the refusal's group kills are held back by a `process.kill` mock (as the reap-deadline case does), so the close waits for the release. Between the witnessed exit and the held close, `next()` reports `agent_input_closed` and no close is logged; after the release and the witnessed close it reports `agent_memory_exhausted`.
4. **Backpressure is bounded.** `sendUntilBackedUp` fails after 64 sends if the stream never sets `writableNeedDrain`.
5. **KI-035 and task 5.** Task 5's KI bullet now keeps both Codex paths (a steer in flight at the exit, and one written between the exit and the output's close). KI-035's Reached by and Impact name that window, and say a send after the output closes is refused by `send()` before any write (`child.ts:349–360`). The design's callback-only paragraph says the same. The register note above no longer says the post-exit case reaches both adapters.

Low: the impact check from round 1 now says the drain cases keep their mocked timers on for the operation under test, `close()` included, and reset them before cleanup.

Mutations, each in `child.ts` after copying it aside and restored from the copy (`cmp` clean after), with the cases each fails. Every case names at least one:

| Case | Mutations that fail it |
| --- | --- |
| a CLI that cannot be spawned fails the turn as unavailable | spawn `error` ignored |
| a CLI that exits after its last frame is read to the end | `exit` drops the queued frames |
| a cancelled group that ignores SIGTERM loses its queued output and is killed by the escalation | abort listener not added; no escalation timer |
| a drain timer that fires just before its deadline waits again, then ends the waiting read | `exit` ends the output; timer-only drain cutoff; drain timer not re-armed |
| a failure followed by a memory exit keeps the failure | abort listener not added; memory exit replaces any failure |
| a group still there at the reap deadline is reported pending, and reaped by a later close | no reap deadline; reap kills once only |
| a send after the output has closed, and after close, is refused without a write | `exit` ends the output; `send()` without its closed-output guard |
| a send once the CLI has exited fails only in its callback and does not fail the turn | `exit` ends the output; `send()` refuses once `exit` is seen; `exit` drops the queued frames |
| a turn cancelled before any output stays cancelled, and output after it is discarded | abort listener not added |
| a turn cancelled before the CLI starts never spawns it | spawn before the abort check |
| a write refused by a CLI the kernel then kills for memory reports the memory exit at close | stdin `error` ignored; memory exit does not replace `agent_input_closed`; memory replacement at `exit`, not `close` |
| an unterminated last line is a truncated frame | partial last line read as the end |
| close before or after the drain deadline still reads the queued frames, then the memory exit | `close()` drops the queue; `exit` drops the queued frames |
| each output limit refuses the turn with its own code | no queue limit; no frame limit; no output limit; no error-output limit; invalid lines skipped |
| error output past the drain deadline is discarded before the timer runs | no stderr drain guard; timer-only drain cutoff; `exit` drops the queued frames |
| json framing parses the trailing body at close, and refuses a malformed one | `exit` ends the output; `json` body parsed as soon as it parses |
| output past the drain deadline is discarded before the timer runs | no stdout drain guard; timer-only drain cutoff; `exit` drops the queued frames |
| output that arrives after the CLI exited cleanly is still read | `exit` ends the output |
| queued frames are read after the drain deadline has passed by the clock, then the memory exit | timer-only drain cutoff; `exit` drops the queued frames |
| the reap sends SIGKILL every tick until the group is gone | reap kills once only |
| today a write refused by a CLI that exits cleanly after its result discards the result | stdin `error` ignored |
| today a write refused by a CLI that fails keeps the closed input, not the process failure | stdin `error` ignored |

The two reap mutations leave the group unreaped, so the run then waits for its 120 s bound; the cases fail within 5 s, before that.

Pre-review impact check:

- Readers: the file is test-only. The renamed cases ("refused without a write", "reports the memory exit at close") are named in the 3.1 table, updated; `grep -rn "is refused as closed input\|reports the memory exit'" openspec docs intake-server/tests` finds no other reference.
- Siblings of each fix: `grep -n "sendUntilBackedUp(\|holdingOutput(\|t.mock.method(process, 'kill'" tests/agent-child-lifecycle.test.ts` lists the three refused-write cases (all share the bounded helper), the four cases holding output through a descendant (each with a release in `finally`'s reach), and the four `process.kill` mocks (each restored in `finally`).
- Leftovers: a mutation that leaves a group unreaped (`reap kills once`) leaves a process behind once the runner's timeout kills the run; the loop's processes were cleaned up after it.

Checks: the new file and `agent-child.test.ts` on macOS, 38/38; the Linux `--init` loop, 30 runs in `node:24.22.2-bookworm` under `timeout 60` each, 30 passed, 0 failed, 0 hung, 7.0 to 8.5 s a run; the fast suite (`pnpm test`), 989/989; `tsc --noEmit`, readability lint, format check, `pnpm test:known-issues` (38/38), `openspec validate --strict` and the markdown lint, all clean. The full PostgreSQL and process tiers are left to CI.

### PR-B review round 3

**2026-12-08.** Reviewed `fb46f599`: five Important findings and a Low. All hold. Findings 1 to 4 are design rule 2 again: checklist (a) and (d) for findings 1 and 2, and holes in checklist (b) and (c) themselves for findings 3 and 4. Both of those checklist rules are amended above, and the amended rules are applied to every case in the file. Finding 5 is rule 1 again, plus rule 3 on settlement claims.

1. **The reap continues after the streams close.** Both reap cases now use a CLI that leaves a descendant in its group holding none of its streams and ignoring SIGTERM, then exits. The test witnesses Node's `close` and checks the group is still there before calling `close()`. One case holds back the first three `SIGKILL`s and requires at least four, with the group gone afterwards. The other holds back every kill until the reap deadline, then requires a later `close()` to leave the group gone. The negative control loops only while `!this.ended`, dropping `groupAlive()`.
2. **The truncated line and the malformed body are final only at close.** Each error case writes its bytes and exits while a descendant holds the output open. With the bytes and the exit witnessed, a read stays pending for 100 ms and no close is logged; only after the release and the witnessed close does it fail. The JSON body now arrives in two chunks, each released by a marker. A read started after the first chunk stays pending, then returns the body at close. The negative controls refuse a partial line as it arrives and refuse a JSON prefix on its first failed parse.
3. **No-write claims witness the call, not the callback.** `witnessProcess` logs `write call` synchronously when `stdin.write` is called. `refusedWithoutWrite` asserts that count is unchanged through the refusal and for 50 ms after it. It is applied to every no-write claim in the file: both sends in the post-close case, and the send refused by the failed turn in the failure-then-memory case. The callback-only case asserts `write call` comes before its `ERR_STREAM_DESTROYED` callback, so the witness is shown to fire. The negative controls schedule a write 10 ms after each kind of refusal. The spawn-unavailable case makes no no-write claim; its send refuses before a child exists.
4. **Every loop is bounded.** `readAll` takes the most frames its case expects and stops with `more than N frames` on the first extra frame. A queue that returns its head without consuming it never yields to the timers, so a time bound alone could not stop it. Every call passes its count. The sweep of the file's loops found these: `until`, `stillPending`, `within` and `delay` run on the real clock even in the drain cases, whose mocked timers replace only the global `setTimeout`; the drain cases' own `until` and `within` calls passing shows this, and a scratch test confirmed that a `timers/promises` delay still runs on the real clock with only `setTimeout` mocked. `sendUntilBackedUp` stops at 64 sends. The `for` loops over `cases`, `[false, true]` and `chunked`'s chunks are finite. The fixtures' `setInterval` waits run in the CLI process, which each case's `finally` reaps. The negative control makes `next()` return the head without consuming it; the affected cases fail with `more than N frames` instead of hanging.
5. **KI-035 and the design name the Codex settlement window.** A callback-only refusal fails a Codex turn only if its rejection wins the delivery's race against `stopDelivery()` (`session-adapters.ts:101,667`) and the body sees the abort (`:637,657`) before it accepts `turn/completed` (`:646`). After that point the `catch` that maps it to `agent_delivery_failed` (`:662`) is behind the body, and the turn stays completed. An in-flight refusal is different: the stdin `error` makes `AgentChild` record the failure and clear its queue directly (`child.ts:143`), with no delivery race.

Low: the proposal's BI-029 entry now says its PR-A (the recorder in `AgentChild`) merged in #362 (`13440e72`) and its PR-B (storage at settlement) is still to come. BI-029 PR-A is all PR-C's BI-029 prerequisite asks for, so PR-C now waits only on this PR-B. PR-E still waits on BI-029 PR-B.

Mutations: 32 in `child.ts`, each applied to a copy and restored from it, with `cmp` clean after. The six new ones are in bold. Every case is failed by at least one, and each new one fails for the reason named above. The reap mutation that used to hang the run until its 120 s bound now fails within the cases' 5 s:

| Case | Mutations that fail it |
| --- | --- |
| a CLI that cannot be spawned fails the turn as unavailable | spawn `error` ignored |
| a CLI that exits after its last frame is read to the end | `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| a cancelled group that ignores SIGTERM loses its queued output and is killed by the escalation | abort listener not added; no escalation timer |
| a drain timer that fires just before its deadline waits again, then ends the waiting read | `exit` ends the output; timer-only drain cutoff; drain timer not re-armed; **`next()` returns the head without consuming it** |
| a failure followed by a memory exit keeps the failure | abort listener not added; memory exit replaces any failure; **write scheduled after a failed-turn refusal** |
| a group still there at the reap deadline after the streams close is reported pending, and reaped by a later close | no reap deadline; reap kills once only; **reap loops only until the streams close** (no `groupAlive()`) |
| a send after the output has closed, and after close, is refused without a write | `send()` without its closed-output guard; **write scheduled after a closed-input refusal**; **`next()` returns the head without consuming it** |
| a send once the CLI has exited fails only in its callback and does not fail the turn | `exit` ends the output; `send()` refuses once `exit` is seen; `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| a turn cancelled before any output stays cancelled, and output after it is discarded | abort listener not added |
| a turn cancelled before the CLI starts never spawns it | spawn before the abort check |
| a write refused by a CLI the kernel then kills for memory reports the memory exit at close | stdin `error` ignored; memory exit does not replace `agent_input_closed`; memory replacement at `exit`, not `close` |
| after the streams close, the reap sends SIGKILL every tick until the group is gone | reap kills once only; **reap loops only until the streams close** (no `groupAlive()`) |
| an unterminated last line is a truncated frame, at close | `exit` ends the output; partial last line read as the end; **partial line refused as it arrives** |
| close before or after the drain deadline still reads the queued frames, then the memory exit | `close()` drops the queue; `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| each output limit refuses the turn with its own code | no queue limit; no frame limit; no output limit; no error-output limit; invalid lines skipped |
| error output past the drain deadline is discarded before the timer runs | no stderr drain guard; timer-only drain cutoff; `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| json framing parses the trailing body at close, and refuses a malformed one | `exit` ends the output; `json` body parsed as soon as it parses; **`json` prefix refused on its first failed parse**; **`next()` returns the head without consuming it** |
| output past the drain deadline is discarded before the timer runs | no stdout drain guard; timer-only drain cutoff; `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| output that arrives after the CLI exited cleanly is still read | `exit` ends the output; **`next()` returns the head without consuming it** |
| queued frames are read after the drain deadline has passed by the clock, then the memory exit | timer-only drain cutoff; `exit` drops the queued frames; **`next()` returns the head without consuming it** |
| today a write refused by a CLI that exits cleanly after its result discards the result | stdin `error` ignored |
| today a write refused by a CLI that fails keeps the closed input, not the process failure | stdin `error` ignored |

Pre-review impact check:

- Readers: the file is test-only. Search `grep -rn "an unterminated last line is a truncated frame\|the reap sends SIGKILL every tick\|a group still there at the reap deadline" openspec docs intake-server`. Matches: the 3.1 table, updated; the round-2 mutation table, left as the record of that commit.
- Siblings: `readAll(` has 12 calls, each with its count. Of the `t.mock.method(process, 'kill'` mocks, the two reap cases and the refused-then-memory case restore theirs in `finally`. `chunked(` has two calls, each with a release reachable before `finally`'s `close()`.
- Ordering: `closedWithGroupLeft` returns only after the witnessed close, so the reap mocks are installed after it and act only on the reap.
- Leftovers: a reap case that fails leaves its descendant until `finally`'s unmocked `close()` reaps it. The loop's stray processes were cleaned up afterwards.

Checks: the new file and `agent-child.test.ts` on macOS, 38/38; the Linux `--init` loop, 30 of 30 passed, 0 failed, 0 hung, 7.2 to 8.4 s a run; the fast suite, 989/989; `tsc --noEmit`, readability lint, format check, `pnpm test:known-issues` (38/38), `openspec validate --strict` and the markdown lint, all clean. The full PostgreSQL and process tiers are left to CI.

## Register rule pass

The register now holds only defects in merged code, one file per entry. Both entries this change had added describe today's code, so both stay registered, under the next free IDs on `interactive-app` (after KI-034). If another branch takes them first, this one moves to the next free IDs when it merges:

- KI-041 became KI-035. Today `AgentChild` records `agent_input_closed` when a write in flight at the CLI's exit is refused (`child.ts:120,273–277`), on both adapters, so a finished turn is stored as failed; a Codex steer written between the exit and the output's close fails its delivery too. Task 5 fixes Claude's in-flight case and narrows the entry to Codex's two paths.
- KI-042 became KI-036. The memory kill is merged (`child.ts:110–117,184–197`, `container-memory.ts`), and no mode of `tooling/deployment/tests/dispatch/smoke.sh` exercises it.

No entry was a limit of this plan, so none was dropped or deferred.

## Open items

Defects in today's code, recorded in the [known-issues register](../../../docs/KNOWN_ISSUES.md):

- [KI-035](../../../docs/known-issues/KI-035.md) (Medium): a turn loses its completed output when its CLI refuses an operator message. This change fixes Claude only; the entry stays open for Codex.
- [KI-036](../../../docs/known-issues/KI-036.md) (Medium): the out-of-memory kill is not exercised on the real VM.

Overlapping entries this change does not fix: KI-005 and KI-006 (intermittent tests the child and adapter checks run), and the synthetic lead's KI-001, KI-002, KI-003, KI-008, KI-009, KI-011 to KI-016 and KI-025 to KI-027, whose behaviour PR-A preserves.

The nine earlier review rounds' findings were all fixed in the plan; none was left open.
