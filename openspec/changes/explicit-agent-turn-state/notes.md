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
| `close` with a partial line | an unterminated last line is a truncated frame |
| `close`, `json` framing, trailing body and malformed body | json framing parses the trailing body at close, and refuses a malformed one |
| stdout refusals: output, frame (terminated and not), UTF-8, JSON; stderr past 128 KiB | each output limit refuses the turn with its own code |
| abort before output | cancelled before any output stays cancelled |
| abort after output, with a frame queued; escalation of a group ignoring `SIGTERM` | a cancelled group … loses its queued output and is killed by the escalation |
| `close()` reap needing several kills | the reap sends `SIGKILL` every tick until the group is gone |
| `send()` after the output closed and after `close()` | a send after the output has closed, and after close, is refused |
| stdin `error` (EPIPE) after a result, clean exit | today a write refused by a CLI that exits cleanly after its result discards the result |
| stdin `error` (EPIPE), failing exit: `close` keeps `agent_input_closed` | today a write refused by a CLI that fails keeps the closed input |
| `send()` after `exit` was seen | a send once the CLI has exited is refused without failing the turn |
| last queued frames read after the deadline by the clock, timer not run; memory exit on the next read | queued frames are read after the drain deadline has passed by the clock |
| stdout and stderr past the deadline, before the timer | output and error output past the drain deadline are discarded before the timer runs |
| `close()` before and after a memory exit's deadline | close before or after the drain deadline still reads the queued frames, then the memory exit |
| drain timer firing early | a drain timer that fires just before its deadline waits again (existing: … still ends the read) |
| failure, then memory exit | a failure followed by a memory exit keeps the failure (existing: a send refused after an earlier failure) |

The two refused-write cases task 5 changes are marked `TODAY'S REFUSED WRITE` in the file.

**Finding: a third refusal path.** Node destroys the child's stdin at its `exit`. A write after that fails only in its callback, with `ERR_STREAM_DESTROYED`. No stdin `error` follows, so `AgentChild` records no failure and keeps reading the output, while `send()` still rejects with `agent_input_closed`. The design's "two separate paths … in either order" (refused writes) and KI-035's "a write to an exited CLI" describe the EPIPE path, where the write is in flight when the CLI exits: there the callback and the `error` event arrive together, before `exit` on macOS. Task 5 must handle the third path too. There the turn's output is kept today, and only the adapter's abort on the rejected `send()` loses the turn. The case "a send once the CLI has exited" pins it.

**Task 3.3: discrimination.** Each mutation was made in `child.ts` after copying it aside, and restored from the copy (diff empty after):

- Early drain timer: the timer wakes only past the deadline and never re-arms. The new early-timer case fails. As first written, it held the clock 199 ms past the exit as the test saw it, which was already past the deadline, and passed under the mutation. It now freezes the clock from the start, so the deadline is known exactly.
- Refused-write discard: the stdin `error` handler ignores the error. Both `TODAY'S REFUSED WRITE` cases fail.

**Task 3.4: runs.** The new file with `agent-child.test.ts`, 35 tests a run:

| Host | Runs | Pass | Fail | Hang | Time a run |
| --- | --- | --- | --- | --- | --- |
| macOS | 1 | 1 | 0 | 0 | 7.4 s |
| Linux, `node:24.22.2-bookworm` under `docker run --init` | 30 | 30 | 0 | 0 | 7.2–11.2 s |

The Linux runs copied the worktree without `node_modules`, installed it there (`pnpm install --frozen-lockfile --filter @invimport/intake-server...`) and ran each pass under `timeout 60`; a hang would exit 124. An earlier Linux loop on the file before the early-timer fix also passed 30 of 30. The intake-server fast suite passes, 986 of 986.

## Register rule pass

The register now holds only defects in merged code, one file per entry. Both entries this change had added describe today's code, so both stay registered, under the next free IDs on `interactive-app` (after KI-034). If another branch takes them first, this one moves to the next free IDs when it merges:

- KI-041 became KI-035. Today `AgentChild` records `agent_input_closed` when a write to an exited CLI fails (`child.ts:120,273–277`), on both adapters, so a finished turn is stored as failed. Task 5 fixes Claude and narrows the entry to Codex.
- KI-042 became KI-036. The memory kill is merged (`child.ts:110–117,184–197`, `container-memory.ts`), and no mode of `tooling/deployment/tests/dispatch/smoke.sh` exercises it.

No entry was a limit of this plan, so none was dropped or deferred.

## Open items

Defects in today's code, recorded in the [known-issues register](../../../docs/KNOWN_ISSUES.md):

- [KI-035](../../../docs/known-issues/KI-035.md) (Medium): a turn loses its completed output when its CLI refuses an operator message. This change fixes Claude only; the entry stays open for Codex.
- [KI-036](../../../docs/known-issues/KI-036.md) (Medium): the out-of-memory kill is not exercised on the real VM.

Overlapping entries this change does not fix: KI-005 and KI-006 (intermittent tests the child and adapter checks run), and the synthetic lead's KI-001, KI-002, KI-003, KI-008, KI-009, KI-011 to KI-016 and KI-025 to KI-027, whose behaviour PR-A preserves.

The nine earlier review rounds' findings were all fixed in the plan; none was left open.
