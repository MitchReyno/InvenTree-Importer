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
- **Low, #421.** The sampler is sizing evidence, not kill coverage. Fixed in the register and the proposal.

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

## PR-A: synthetic lead

**2026-12-08.** Implementation of tasks 1 and 2 on `refactor/explicit-agent-turn-state-synthetic-lead`, from `interactive-app` at `069f00f2`. No commit since #349 changed `synthetic-lead.ts` except #353, which added a `TODO(KI-…)` comment only.

**Task 1.1: save points against the event list.** `grep -n "checkpoint()" synthetic-lead.ts` gives the twelve calls the design counts:

| Line | Change saved | Design event |
| --- | --- | --- |
| `:462` | operator edits a read shows, once seen | `operatorEditSeen` |
| `:609` | a photo version's items, text and text source, on first read | `itemsRead` |
| `:644` | an item recording refused outright (`null`) | `observationRefused` |
| `:659` | a recorded observation | `observationRecorded` |
| `:769` | a group whose lot was refused outright | `groupUnformed` |
| `:781` | a formed lot: the marking's lot, the readings' lot, pending | `groupPlaced` |
| `:799` | photo versions examined, unconditionally | `photosExamined` |
| `:850` | `settle`, also reached from `drop` | `lotSettled`, `lotDropped` |
| `:907` | Review's notices, unconditionally after the loop | see below |
| `:1129` | `forgetRemoved`: identity and estimate | `identityForgotten`, `estimateWithdrawn` |
| `:1178` | `forgetIfHidden`: either or both, when one relies on a hidden reading | `identityForgotten`, `estimateWithdrawn` |
| `:1415` | `/6` `recordStated` | `identityStated` |

Changes saved with a later checkpoint: `revision` (`:449`, `:634`, `:717`, `:743`, `:762`, `revisionSeen`); a marking's cached lot deleted after a stale reply (`:747`, `lotForgotten`); `ownIdentity` before `/6` `recordStated` (`proposalOwned`); the `/7` proposal's ownership, key and selection, saved by the `settle` that follows (`identityPublished`); `estimateSent` before its `settle` (`:1554`); a photo found unreadable added to the turn's examined set (`:600`), saved by `:799`; and requeues from notices (`:865–905`, `lotRequeued`).

Two departures from the design's list, both from the `:907` save:

- A stale-proposal notice forgets the lot's identity and requeues it in one step (`:900–904`), saved with the notices, not at once. It is its own event, `proposalStale`, so `identityForgotten` keeps one timing (at once) everywhere else.
- The notices are saved once after the loop even when none changed anything, as is `examined`. That save is an event, `noticesApplied`, with no change of its own, so the write timing stays as it is.

Events that change several fields in one checkpoint are applied together: `store.apply(...events)` runs each and writes once if any is saved at once. `forgetRemoved` and `forgetIfHidden` use it for the identity and the estimate.

The design's event list now names both, and says how one save covers several events.

**Task 1: characterization findings.** A crash before any tool call leaves nothing for the next turn to repeat or miss, on `/6` and `/7`. A crash after a write whose reply is lost repeats that write, as #388 records; a lost `propose_lot` reply forms a second lot, which takes the readings from the first and the identity. The test pins both as today's behaviour. Every checkpoint a `/7` turn renames into place is checked as it lands, so a file holding a new identity without its settled readings or owned proposal fails the test. Removing the save after a recorded observation, or adding one between a `/7` identity's key and its settling, each fails the sweep.

**Task 2: decisions.**

- `applyLeadEvent` changes the state in place, and the store is the only caller. The turn compares observations by identity (`versionOf`, groups, hidden sets), so a copy per event would have broken those comparisons. The turn reads the state through a deep-readonly view, so the compiler refuses a change made anywhere else.
- Events name observations by checkpoint key (`version#index`), as the file does, not by observation id.
- The turn's knowledge that is not persisted (the latest read, removals and edits seen this turn, notes found changed) is one `LeadTurn` object passed to each step, in place of closure variables shared across the old function.
- Applying Review's notices is the first part of `publishIdentities`, so the turn keeps the design's four steps.
- The codec keeps fields it does not know, top-level and on observations, so a checkpoint from a later release survives a rollback. It decodes only the flag combinations a release writes: no release has set `published` without `lotId`, or `unformed` with it (checked in each version of the file since #318).
- A checkpoint that parses to something other than an object now fails as `synthetic_checkpoint_unreadable`; before, it failed with a `TypeError`. Either fails the turn before any call.
- The media manifest is now decoded before the checkpoint is read, so a turn with both a bad manifest and an unreadable checkpoint reports the manifest. Neither makes a call.

### PR-A review round 1

**2026-12-08.** Reviewed `00d65a71`: three blocking findings, all in the characterization, and one Low. All four hold; each is fixed.

1. **The crash sweep missed the checkpoint saves.** It stopped the turn around tool calls only, and the `/7` save check reads only identities whose key is already on disk. Saving `lotSettled` before `identityPublished` passed both. Fixed: a second sweep stops each turn just before and just after every rename onto the checkpoint (10 saves under `/6`, 9 under `/7`), then runs the next turn and requires a settled checkpoint: nothing pending, every reading placed and settled, each lot's identity stated and owned. The call sweep now requires the same. A lost save repeats only the write a lost reply would; a save that landed repeats nothing. The no-op turn now counts its saves (two), so dropping either unconditional save fails.
2. **The reference server allowed histories production cannot produce.** It answered `stale` with no conflict and changed nothing, and a lost `propose_lot` reply left the readings in both lots. Fixed, each behaviour citing `intake-server/src`: another Examine session revises the first cited observation before the first `propose_lot` (`recordObservation` with `observation_id`); `propose_lot` answers `stale` only with `conflictsFor`'s conflicts; a move leaves the old lot and bumps both sets (`setActiveLot`); `/7` `propose` refuses a source at another revision or set version (`requireCurrentReliance`), and `/6` does not (#386). The summary now shows each lot's members and each proposal's cited set and revisions, and the uninterrupted turn checks the retry's base revision.
3. **No released multi-key `/6` checkpoint.** The release at `4c0ca4e3` appended each identity key and dropped a lot's keys only when settling it, so a stop between identity and estimate after the set moved on leaves two keys. Fixed with a fixture in that release's shape. The next turn uses the last key: it sends only the owed estimate, as with one key.
4. **Low: ARCHITECTURE.md overstated when changes are saved.** It now lists the deferred events and the two unconditional saves.

Findings while fixing:

- With another session's revision before the first `propose_lot`, a `/7` identity cites only photo2. The lead cites an observation only at the revision it recorded, and production refuses one cited at an older revision. The removal and Undo test turns that revision off, so it still covers an identity citing two readings.
- After the two-key checkpoint settles, both keys stay. The pre-refactor lead (`069f00f2`) does the same, checked by running the test against it. Only the lookup of a lot's current identity takes the last matching key. Two readers use every key: turn start counts each key's readings as listed before (`citedBefore`), and a `/7` removal notice requeues each lot whose key cites the removed photo's note. With the leftover key, both readings were listed when it was written, so the first is true; the second can requeue the lot for a note only the earlier key cites, which re-plans it from the batch and changes nothing else. Pinned as today's behaviour; not recorded in the register, since neither reader goes wrong.
- Removal is not modelled in `propose_lot`'s conflicts. No turn that calls it runs with a photo removed, and the docstring says so.

Pre-review impact check:

- Readers of the changed fixture: `referenceServer`, `runToCompletion`, `watchingSaves` (now built on `aroundSaves`) and `summary()` are used only in `synthetic-lead-resume.test.ts`. Its 17 tests pass.
- Siblings: `grep -rn "error: 'stale'" intake-server/tests` finds one other scripted reply, `STALE` in `synthetic-lead.test.ts:705`. It claimed to be "as the server gives it" with no conflict. It now carries one `changed` observation conflict, citing `conflictsFor`. The lead never reads `conflicts` (`grep -n conflicts synthetic-lead.ts` finds none), so its tests pass unchanged.
- Ordering: nothing moved in production code. The rename hook runs the crash before or after the real rename, and restores `rename` in `finally`.
- Set and clear: the concurrent revision runs once per server, before the first `propose_lot`.

Adversarial pass: the events a turn can meet between its steps are a lost call (before or after), a lost save (before or after), another writer's revision before forming, and Review's removal and Undo between turns. Each has a sweep or a test.

Negative controls, each restoring `synthetic-lead.ts` from a copy taken before the edit (diff empty after):

- Saving `lotSettled` before the `/7` `identityPublished`: only the new `/7` save sweep fails (`a crash after save 8 …: … has its identity`).
- Dropping the `noticesApplied` save: the no-op count and both save sweeps fail.

Checks: lead tests (`synthetic-lead`, `-resume`, `-state`) 179/179; fast suite 1011/1011; typecheck, `lint:readability`, `format:check` clean; `test:known-issues` 38/38; `openspec validate --strict` valid.

### PR-A review round 2

**2026-12-08.** Reviewed `b9440c71`: three Important findings and one Low. All hold. Two rounds in a row found cases of the same two classes, so this round fixes each class in the harness rather than the cases.

**Rule 1, producible states.** Every state the tests start from or pass through is one the system can produce:

- Every reply, inbox item, `/6` batch view and `/7` brief page the batch server (`tests/support/synthetic-lead-batch.ts`) returns is checked against its `@invimport/contracts` schema. Every call's arguments are checked against the tool's schema, a `/7` session's from `STAGE_TOOLS` and `STAGE_READ_BATCH`, as `server.ts` and `publishedProposal` choose them. An argument the contract rejects is refused as `validation_failed`, so a refusal comes only from an input production refuses too. The reference refusal is now a photo note whose second item is longer than the marking contract's 256 characters.
- Conflicts come only from Review: a correction sets `operatorEdited` and bumps the row's revision (`applyOneObservationEdit`), and `conflictsFor` reports it as `operator_edited`. The second Examine session is gone; the database allows one Examine job per batch.
- The legacy two-key checkpoint is captured, not built. `tests/fixtures/synthetic-lead-4c0ca4e3-two-keys.json` came from running the lead at `4c0ca4e3` (in a temporary worktree) against this batch server: Review corrected the first cited reading after the identity, the lead stated the identity again from the other reading and appended a second key, and the turn stopped before that publication's estimate. The fixture holds that checkpoint and the server's state (`snapshot()`). HEAD's next turn sends only the estimate, under the last key, as the pre-refactor lead does from the same fixture.
- Each scenario's uninterrupted writes, lot calls and summary were compared with the pre-refactor lead (`origin/interactive-app`, temporary worktree) on the same batch server: identical for all five.

**Rule 2, save boundaries.** Stopping at every save is a property of the harness. `runScenario` hooks every rename onto the checkpoint; `sweep` stops each scenario before and after every tool call and every save, then lets the runtime retry the turn with the inbox it did not acknowledge. Every scenario test runs through it: both reference turns, `/7` and `/6` removal and Undo (non-empty inbox), a `/6` estimate refused for a removal, the legacy two-key upgrade, and each compatibility test's next turn. Three tests observe one save's content at a single call and do not stop the turn (items saved when first read, photos examined before publication, the no-op turn's two saves); the reference sweeps stop the same turns. Two checks hold the boundary:

- `durableRules` runs on each save against the file it replaces: a newly stated `/7` identity key lands with its readings settled and its proposal owned.
- Each scenario pins `timing`, the fields every save changes. A change split over two saves adds a save, so it fails even when the final file is the same. The `/6` removal's `forgetIfHidden` save changes `identityPublished` and `estimateSent` together (save 12), and the refused estimate's `forgetRemoved` save does too (save 18).

The rule "an estimate always keeps an identity" from the first draft is not an invariant: `forgetIfHidden` forgets an identity alone when only it relies on the removed reading, by design. The timing pin covers the pair instead.

Findings while fixing:

- The `/6` removal scenario now removes photo1, the reading both the identity and the estimate rely on. Removing photo2 reached neither paired clear.
- `forgetRemoved` runs only when a `/6` estimate is refused for a removal. The new scenario has Review remove the photo just before the estimate (`reviewBefore`).
- Stopped after that refusal, the resumed turn sends one estimate fewer than the uninterrupted run: the earlier estimate relies only on the photo left, so it is still current. Both end with a current identity and estimate on the server.
- The legacy checkpoint has no proposal ownership. Only `/7` reads it, so a settled `/6` lot from that release is checked without it.

Pre-review impact check:

- Readers of the changed test code: `leadBatch`, `leadTurn`, `snapshot()` and `reviewBefore` are used only in `synthetic-lead-resume.test.ts`. `assertSettled`'s new `owned` flag defaults to on; only the two legacy tests turn it off.
- Siblings: `grep -rn "validation_failed\|error: 'stale'" intake-server/tests/synthetic-lead*.ts` finds the batch server's refusals and the `STALE` reply in `synthetic-lead.test.ts`, which carries a conflict since round 1. `grep -n "forgetRemoved\|forgetIfHidden\|store.apply(" synthetic-lead.ts` finds two paired clears, both now under a pinned save and a negative control.
- Ordering and set or clear: no production code changed. Review's `reviewBefore` act runs once, before the matching call reaches the server.

Adversarial pass: the events that can land between a turn's calls are a lost call or save (before or after), Review's correction before forming a lot, removal and Undo between turns, and removal between an identity and its estimate. Each has a scenario in the sweep.

Negative controls, each restoring `synthetic-lead.ts` from a copy taken before the edit (`cmp` clean after):

- Saving `lotSettled` before the `/7` `identityPublished`: both `/7` sweeps fail.
- Splitting `forgetRemoved` into two saves: the refused-estimate sweep fails.
- Splitting `forgetIfHidden`'s stale list into one save each: the `/6` removal and refused-estimate sweeps fail.
- Dropping the `noticesApplied` save: every sweep and the no-op count fail.

Checks: lead tests (`synthetic-lead`, `-resume`, `-state`) 184/184; fast suite 1016/1016; typecheck, `lint:readability`, `format:check` clean; `test:known-issues` 38/38; `openspec validate --strict` valid.

### PR-A review round 3

**2026-12-08.** Reviewed `21f6bc45`: three blocking findings and a Low. Mitch decided the scope: fix finding 3 at its root, correct the revision counters from finding 1, fix the Low, and record the rest of findings 1 and 2 as one Low entry, #467.

1. **Revision counters.** The batch server now keeps the media revision apart from the Capture revision. Review's removal and Undo advance only the media revision (`media/edit.ts`, `advanceMediaRevision`), and the removal notice names the Capture revision as the brief's (`currentness.ts` `evidenceRemoved`). A `/7` identity carrying a quantity now sets its lot's estimate and basis at the next Capture revision unless they are unchanged (`handlers.ts` `leadEstimate`, `recordLotEstimate`). Snapshots captured before the split read the media revision as 1. The traces were repinned with the corrected server and checked against the pre-refactor lead: the same test file and batch server, run in a temporary worktree at `origin/interactive-app` with HEAD's tests, pass 23 of 23 there once each save's changed fields are compared as a set (the refactor writes the checkpoint's keys in another order). The `/6` removal sweeps no longer see a revision change at the read after a removal or Undo; under `/7` the revision changes now come from the typed estimate. The "turn that changes nothing" case runs a second turn first, since the first turn's estimate advances the batch past the revision it saved. The parity check against the real handlers is #467.
2. **Older checkpoint shapes.** Recorded in #467, not fixed here.
3. **Sweep expectations required.** `sweep` takes a `SweepExpected` with the uninterrupted save timing, the stops whose writes differ and the end check, all required, and asserts them itself; no caller can pass a no-op. Every compatibility case through `nextTurnAfter` now pins its timing and differences and checks that every run ends settled (`/7` without `proposalLots` ends settled without ownership). The negative control, "the save sweep fails a lead that saves the examined backfill as it loads", runs the missing-`examined` sweep with a lead that renames the backfilled checkpoint into place before its opening read, and expects the timing assertion to reject it.
4. **Low.** The note on the reference refusal now says the photo note's second item is overlong.

Pre-review impact check:

- Readers of the changed fake state: `grep -n "revision\b\|nextRevision\|mediaRevision" tests/support/synthetic-lead-batch.ts` lists `view6`, `brief7`, `recordObservation`, `proposeLot`, `propose`, `correct`, the removal and Undo notices and `snapshot`. Only removal and Undo moved to the media counter; the `/6` view and `/7` brief still report the Capture revision; `snapshot()` keeps both. The two-key fixture's snapshot has no media revision and reads it as 1, and its history (a correction, `/6` identities) never used the media counter.
- Siblings of the estimate write: the `/6` estimate stays `propose_lot`'s (`estimated_quantity`), which already advanced the lot; a `/6` `propose` of an estimate writes no lot estimate in production either.
- Every `sweep` caller: `grep -n "await sweep(\|nextTurnAfter(" tests/synthetic-lead-resume.test.ts` finds the five scenario sweeps, the two-key sweep, the six `nextTurnAfter` cases and the control; all pass a full `SweepExpected`.

Checks: listed in the PR body.

### PR-A post-merge review

**2026-12-08.** #375 merged after round 3 without a clean round, so the merge (`36c4eca7`) had a fresh review against its parent. The production code keeps the lead's behaviour and checkpoint format: each event, its save timing and the codec were compared with the pre-refactor lead line by line, and no behaviour or compatibility break was found. Four Low findings, all recorded, none fixed here:

- #470: run against the pre-refactor lead, 12 of the resume file's 23 tests fail only because each save's fields are listed in key order; with the fields compared as a set, all 23 pass.
- #471: a mutation that splits `drop` into two saves passes all 185 lead tests. One more case of the save-boundaries class: the sweep stops at every save its scenarios reach, and none reaches `lotDropped`, `groupUnformed` or `lotForgotten`.
- #472: the unreadable-checkpoint guard lets an array through and has no test.
- Plan drift, fixed in the findings PR rather than registered: the design listed a `refused` status the code keeps as `null`, and task 2.5 was unchecked though #375's CI ran the full PG and process tiers green at 5cc6684f.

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

**Finding: a callback-only refusal.** Node destroys the child's stdin at its `exit`. A write started after that, while the output is still open, fails only in its callback, with `ERR_STREAM_DESTROYED`. No stdin `error` follows, so `AgentChild` records no failure and keeps reading the output, while `send()` still rejects with `agent_input_closed`. A write in flight when the CLI exits reaches the other sequence: its callback fails with `EPIPE`, then the stdin `error` event, then the exit, on macOS and on Linux. The Claude adapter never starts a write after an observed exit: its delivery checks `child.exited` with no `await` before `child.send()` (`session-adapters.ts:267–281`), so for Claude only the in-flight sequence matters. The Codex adapter's delivery has no exit guard, so its rejected steer reaches `failDelivery` and aborts the turn (`session-adapters.ts:83–115,449–455,621–635`). Round 1 corrected this note, which first said the callback-only path loses Claude turns too; the design, task 5 and #420 now tell the two sequences apart. The case "a send once the CLI has exited" pins the callback-only sequence.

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

The Medium follow-up is a plan fix in this PR: the design's refused-write section now tells the in-flight sequence from the callback-only one, task 5 adds a callback-only `'awaitExit'` control and an assertion that Claude attempts no delivery write after an observed exit, and #420 separates the in-flight case (both adapters) from Codex's write after the exit.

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
5. **#420 and task 5.** Task 5's KI bullet now keeps both Codex paths (a steer in flight at the exit, and one written between the exit and the output's close). #420's Reached by and Impact name that window, and say a send after the output closes is refused by `send()` before any write (`child.ts:349–360`). The design's callback-only paragraph says the same. The register note above no longer says the post-exit case reaches both adapters.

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
5. **#420 and the design name the Codex settlement window.** A callback-only refusal fails a Codex turn only if its rejection wins the delivery's race against `stopDelivery()` (`session-adapters.ts:101,667`) and the body sees the abort (`:637,657`) before it accepts `turn/completed` (`:646`). After that point the `catch` that maps it to `agent_delivery_failed` (`:662`) is behind the body, and the turn stays completed. An in-flight refusal is different: the stdin `error` makes `AgentChild` record the failure and clear its queue directly (`child.ts:143`), with no delivery race.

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


### PR-B post-merge review

**2026-12-08.** #378 merged after round 3 without a clean round, so the merge (`48c0555c`) had a fresh review against its parent. Every case was checked against the round-2 checklist and every plan and KI claim against `child.ts` and `session-adapters.ts`. The checks already run on `bae648ac`, which has the same test and source content, were not rerun. Six mutations were run against the two child files and the 11 fast test files of `AgentChild`'s users (221 tests), each restored from a copy with `cmp` clean after. All six pass the 221 tests. Five were shown to change behaviour by a scratch probe that passed on today's code and failed under each; the probe was not committed. The sixth, the `send()` guard, changes only whether a write is attempted.

The cases that exist hold: each forces the order it claims, witnesses its "nothing happened" claims, is bounded and has its negative control. The gaps are cases that do not exist, a new class: the 3.1 table was built from the design's event table and verification list, not from each event in each state.

- **#473 (Medium), three orderings unpinned.** A cancellation after the output has closed is ignored, because `close` removes the abort listener (`child.ts:102`). A non-zero exit with frames still queued fails first and drops them (`child.ts:121,370–376`); with `json` framing that decides the Claude subscription check. A cancellation or refusal during a memory exit's drain wins over the memory exit (`child.ts:255–267`). At Low, a send after a memory exit attempts no write (`child.ts:354`). Mutations, all passing the net: the listener kept after `close`; the queue read before the failure; `reject()` ignored once the CLI was killed for memory; the memory guard removed from `send()`.
- **#474 (Low), invalid UTF-8 not discriminated.** The UTF-8 limit row and the malformed `json` body are not JSON under any decoding, so either decoder without `fatal` (`child.ts:107,318`) passes. `TODO(#474)` marks both sites in the test file.
- **Plan and KI claims fixed here, not registered.** The design and #420 said the callback-only Codex path leaves `AgentChild` recording nothing and keeping its output. The write does, but `failDelivery`'s abort reaches `AgentChild` through the turn signal while the output is open (`session-adapters.ts:452–457,469`, `child.ts:97–102`), so it records `agent_cancelled` and discards the queue. Both now say so. The design's event table now says `close` removes the abort listener and that an abort after a memory exit still fails the child.
- **A limit for PR-C, recorded in task 4's risks.** The close-before-or-after drain case calls `close()` under the mocked global `setTimeout` with no `within` bound. It stays bounded only because `close()` waits with the `timers/promises` binding imported at load: the mock replaces that module's property, not an ESM binding taken before it (checked on Node 24.22.2), so round 3's note that such a delay "still runs on the real clock" holds only for the imported binding. An interpreter whose reap tick used the global `setTimeout` would stall that case until the runner's 60 s timeout.
- Task 3's lifecycle row is ticked: #378 merged with CI green on `5aaee38a`.

Checks on this branch: `pnpm test:known-issues`, prettier and `remark --frail` on the changed Markdown, and `pnpm lint:readability`. The two TODO comments are the only change to code.

## PR-F: real-VM smoke scenarios

**2026-12-08.** Tasks 8.1 to 8.5, run on Mitch's personal Lima VM `bench-agent-m1-local` (4 CPUs, 4 GiB, 20 GiB disk; the bridge reports 3,915 MiB and a turn capacity of 3). Each run paired an isolated directory, `/tmp/bench-pair-<id>`, which `smoke.sh` removes on exit. Synthetic credentials only: `admission` and `gate-cancel` copy in an inert sentinel Claude token. The VM's own pairing directory, `/var/tmp/bench-personal-m1`, and its credential stores were not touched. Its five `bench-*` services ran throughout and were never restarted or changed. One leftover directory, `/tmp/bench-pair-cf1ca01f5ff6c280`, dates from 2026-11-09 and is not from these runs; it was left alone.

**8.1 findings.**

- **Admission.** The fake provider is admitted on the direct route in two steps under one 45 s bound: its `initialize` reply is checked, then MCP validation polls `mcp_status` until the `intake` server is connected with the sealed tools (`claude-session-admission.ts:75–97`). Delaying the `initialize` reply past the bound times admission out. (Corrected in review round 1, which found the note named only `initialize`.)
- **Capacity.** `bridge.turnCapacity()` reaches the runner through the smoke world's `turnCapacity` dependency. It reports 1 until a guest greets with its memory.
- **Hold marker.** The guest directory is mounted read-only at `/run/bench-pair` in the greeting peer, so a VM-side marker can hold it. The hold-every-guest fallback was not needed.
- **Tool sessions.** These live at `<pair>/tool-sessions/<lineage>`, which is `/home/node/sessions/<lineage>` in the worker, so the tests write the fake CLI's settings there.

**Departures from the plan.**

- **No new hold mode in `vm-lifecycle-worker.mjs`.** Its existing sibling loop already holds a non-browser turn until a `finish sibling` delivery. The capacity and greeting cases drive that loop with `nextDelivery`.
- **`held-guest-main.sh`, not `.mjs`.** The `controlled-greeting` entrypoint is a shell script run under `tini`, the image's existing init. It holds only the greeting peer's `guest-main.ts` invocation and execs every other command at once.
- **The scenario modes run from the checkout only.** They read the VM's container events and markers through `limactl` themselves, so `smoke.sh` refuses an app image for them.
- **The greeting-cancel case primes capacity and waits for the gate.** It runs a warm-up turn first, as the capacity mode does, because the bridge reports a capacity of 1 until a guest greets. It also waits for the sibling's provider start report, which releases the startup gate, before setting the hold. Otherwise the held turn waits at the gate and asks for no guest. It then checks that the sibling's three containers are the VM's only guests, so no guest started before the hold can carry the held turn.
- **A recorded command is `turn_child` `vm`.** The claim sets `turn_child` to `none` (`slots.ts`), so "the sibling greeted" now waits for `vm`, and "no command recorded" asserts `none`. The relay-lanes case gained the same witness: while the extra session holds its slot, `turn_child` is seen as `none` and never `vm`.
- **Each control is awaited only as far as its claim.** Under the VM-capacity control the extra session claims, then its turn waits for a guest the VM's own capacity holds back. So the control polls for the claim, then releases every turn and drives the extra session again if its invocation returned `queued`.
- **Every case waits for its guests to go.** `noGuestLeft()` in `vm-smoke.ts` waits up to 60 s, so the mode's final leftover check never races a teardown.
- **A step fails unless its named cases passed.** The admission bypass step's name pattern (`gate`) matched no test, so it passed as an empty run. It now selects its case, and `smoke.sh`'s `passed` check requires a `✔ <name>` line for each case a step names.
- **`containerLogs` merges error output.** `docker logs` writes a container's stderr to its own stderr. The peer's `held` line is on stderr.

**8.4 runs.** Rerun after review round 1 on head `12437b93`, each mode its own `smoke.sh` run on its labelled image under `timeout` (VM image IDs: `controlled-lifecycle` `6c76214aea00`, `controlled-provider` `85c100b908af`, rebuilt for the fake CLI's start-report hold, `controlled-greeting` `d0f46faf09e4`). Session limit 4. The runs before round 1, on `556243f0`, are superseded.

| Mode | Image | Steps (normal, then control) | Result | Step times | Run time |
| --- | --- | --- | --- | --- | --- |
| `capacity` | `controlled-lifecycle` | VM capacity binding (lanes 8); relay lanes binding (lanes 2); each case's control with its limit lifted (lanes 8, then 4) | passed, each with its `normal` or `control` assertion line | 51.4 s, 67.4 s, 23.0 s, 27.5 s | 184 s |
| `admission` | `controlled-provider` | always slow; slow once; two turns held at admission then at the start report; two turns with the gate bypassed | passed | 163.5 s, 57.7 s, 45.6 s, 15.2 s | 293 s |
| `gate-cancel` | `controlled-provider` | normal run; `startupHoldMs: 0` bypass run | passed | 49.6 s, 42.1 s | 110 s |
| `greeting-cancel` | `controlled-greeting` | held peer cancelled before greeting | passed | 38.7 s | 54 s |

VM capacity 3 turns (3,915 MiB reported). Each run's cleanup confirmed its guests, pairing directory and database gone, and no guard refused a command. After every run, only `/tmp/bench-pair-cf1ca01f5ff6c280` (2026-11-09, not from these runs) and no `bench-tool-` container were in the VM. The five personal services' `docker top` lists (PID, parent and command) and start times were identical before the first round-1 run, after the four modes and after the negative runs; they include pump processes of Mitch's own relays (from the main checkout), which were running throughout and were left alone.

**8.4 negative runs** on `12437b93`, each a temporary edit restored from a backup copy (`cmp` clean after each), run as a whole mode:

| Mode | Broken | Fails with |
| --- | --- | --- |
| `capacity` | the held turns finish at once (`nextDelivery` always finishes) | the VM-capacity case's extra session returns `finished`, not `queued`. (The first attempt at this edit did not parse; that run failed on the syntax error, proving nothing, and was redone.) |
| `admission` | the admission reply is not delayed (`ms: 0`) | the always-slow case's first run returns `finished`, not `queued`; slow-once likewise |
| `admission` | the gate releases before the start report (`startupHoldMs: 35_000` in the normal run) | "no guest of the second turn while the first is admitted but has not reported its start" |
| `gate-cancel` | the first CLI's admission reply is not held | "the first CLI reaches its held admission reply within 120000 ms" |
| `gate-cancel` | `startup-gate.ts` adds no abort listener for a queued waiter | "the second turn settles within 10000 ms" |
| `greeting-cancel` | the hold marker is never set | "the peer reports it is held" |
| `greeting-cancel` | `turnConnection` ignores cancellation (`waiting` is the bridge lifetime only, `coordinator.ts:765`), design.md's mutation | "the held turn's peer, worker and egress are removed within 10000 ms", after "held peer seen; cancelled" |
| `greeting-cancel` | `smoke.sh` does not set `INTAKE_VM_STATUS_FORWARDING=0` | `start_relay`: "would forward provider status into the personal services", before any relay starts |
| `greeting-cancel` | that, and `start_relay`'s check removed | the guard refused three `docker exec` pumps (`bench-claude-management` once, `bench-claude-catalog` twice) before they reached the VM; the step and cleanup both failed the run. The personal services' process lists were unchanged after it |

The bypass controls inside each normal mode run are the other half: each passed with its `control` assertion line. The first gate-cancel run during the fixes is in "A bug the controls found" above.

**Not covered.** How much memory real provider turns use: `measure-turn-memory.sh` samples it, but a real-provider run needs Mitch's go-ahead and accounts. The out-of-memory kill (#421). The smoke suite in CI.

**Personal services.** Until review round 1, the scenario modes' relays carried the subscription status and catalogue connections, starting a pump process by `docker exec` in `bench-claude-management` and `bench-claude-catalog` on every run. Round 1 turned that off for these modes; see below. The existing `controlled` mode still forwards, as it did before this change; it is documented for a dedicated qualification VM, where those containers don't exist.

### PR-F review round 1

**2026-12-08.** Reviewed `bf9d32ef`: six Important findings and two Lows. All hold. Findings 2 to 5 are design rule 2 again (a barrier test proves its barrier), the class PR-B's rounds turned into a checklist, so the checklist is applied to every case in the four process tests and `vm-smoke.ts` below, rather than fixing the four cases named. Findings 1 and 6 are rule 1 (ground each boundary in the code).

**Finding 6: the modes started processes in the personal services.** `relay.mjs` started a status pump in the provider's management container and two catalogue pumps in its catalogue container whenever `INTAKE_VM_CLAUDE_SUBSCRIPTION=1` (`relay.mjs:265–272` start `carryStatus`, which spawns `limactl … docker exec -i <container> node -e <pump>` in `openStatusPeer`, `relay.mjs:171–189`). Turn routing needs that flag (the offer's route, `relay.mjs` `LANE_OFFER`, and the guest launch `tool-turn.sh … claude`), forwarding does not. Fix:

- A relay setting, `INTAKE_VM_STATUS_FORWARDING` (`0` or `1`, default `1`; anything else stops the relay with `invalid_status_forwarding` before it connects), decides forwarding alone (`relay.mjs:120–137`). With `0`, `statusContainer` is undefined, so `status` (`relay.mjs:265`) starts no carrier. The default keeps today's behaviour for `pnpm dev` and every other caller.
- `relay-turns.test.cjs` gains three cases: a default subscription relay runs both `docker exec` pumps (the live witness), a relay with forwarding off carries a claimed turn and runs no `docker exec` over 2.5 s, longer than its first two status retries would take, and an invalid setting stops the relay. With the relay change reverted (`forwarding` forced on), the forwarding-off case fails; restored from a copy, `cmp` clean.
- `smoke.sh` sets `INTAKE_VM_STATUS_FORWARDING=0` for the four modes, and `start_relay` refuses to start a relay without it. Every `limactl` call of a scenario run goes through a guard on `PATH` (`guard_vm`) that refuses a `docker exec`, any argument naming a container the VM held before the run (read with `docker ps -a`, guests apart) and the personal pairing directory, before the call reaches the VM. A refusal is recorded and fails the step (`passed`) and the run (cleanup). The guard also records each tool turn's run ID for cleanup.

**Finding 1: the watchdog did not bound the mode or its cleanup.** `smoke.sh` now names the run's resources (`id`, pairing directory, database and app container) before allocating any, installs the `EXIT` trap (and `HUP`, `INT` and `TERM` traps that exit through it) before `mktemp`, and runs everything that allocates or waits, the image label check included, as `run_body` in its own process group. The parent ends that group when the mode deadline passes (2,400 s, 1,800 s, 900 s and 600 s by mode; `INTAKE_TEST_VM_MODE_DEADLINE` overrides it). Cleanup is bounded apart (`INTAKE_TEST_VM_CLEANUP`, 180 s): every command in it runs under `bounded`, it sends `SIGTERM` to the body's group and each watched step's group, waits up to 40 s for the relays to stop their guests, then kills what is left, removes this run's guest containers (by the run IDs the guard recorded), the pairing directory and the database container, and then checks each is gone. A process group still alive, a container or directory still there, a check that cannot run and any guard refusal each fail the run with `smoke: cleanup failed: …`. Checked on the VM: a label mismatch exits 2 and leaves no local directory; a run whose mode deadline was cut to 25 s exits 124 with no pairing directory, database container, guest or process left.

**Findings 2 to 5 and the checklist as applied to PR-F.** PR-B's rule-2 checklist, adapted to a real VM where orderings come from markers and holds:

- **(a) Deadlines.** Every bound is a monotonic `deadline()` (`performance.now()`), made before the action it bounds: the 10 s settlement and removal bounds before the cancellation request, each window from the driver entry the world records with `performance.now()`, each runner invocation before it is called. `within()` gives each probe only the time left, abandons it when the time runs out (`before()`), and refuses a result that arrives after the cutoff. Every VM probe takes the time left as its `limactl` timeout. A host-only probe of the new `within()`: a check that takes 81 ms under a 10 ms bound is refused at 11 ms, a check made after its deadline has passed is refused, and work that outlasts `before()` fails.
- **(b) Control mode.** Every `smoke.sh` step sets `INTAKE_TEST_VM_CONTROL` to `0` or `1` itself; `vm-smoke.ts` refuses any other value in a smoke run. Every case ends by printing `smoke: assertion normal|control passed: <case>`, and `passed` requires the line for the run the step asked for as well as the `✔` line.
- **(c) Admission ordering.** The admission and gate-cancel cases witness an open lane offer on the route before the second driver is entered. The smoke world puts a pass-through in front of the bridge on `INTAKE_VM_PORT` that reads each connection's `bench-lane/1 claude tools` line and the bridge's `go` reply, so an offer is open from its line until `go` or close. The admission case then holds the first CLI twice: at its `initialize` reply for a 15 s window, then, after admission (initialize and MCP validation, checked by its `mcp_status` record), just before its `system/init`, the start report the gate waits for (`admitted()` before `onStarted`, `coordinator.ts:926–927`), for another 15 s window, asserting no create event of the second turn through both. Each second-turn create must then be stamped after the VM clock read just before the start report's release; the VM clock is the Docker engine's (`docker info` `SystemTime`), the clock `docker events` stamps, since the VM's busybox `date` has no sub-second field. Both cases also check that the first turn's gate hold (`startupHoldMs`, from its driver entry) has time left, so the hold's own expiry can't stand in for the event.
- **(d) No command.** The smoke world wraps the driver context's real `recordChild`, counting each call by attempt before invoking production's. Every case claiming no command asserts zero calls: the VM-capacity and relay-lanes extra sessions, the gate-cancel second turn (in the window and through settlement), the admission second turn while the first is held, and the greeting-held turn. Each counter is live: the always-slow case counts three calls, slow-once two, each held capacity turn at least one, and the gate-cancel first turn, admission's two turns and the greeting sibling one each.
- **(e) Negative controls**, in the "8.4 negative runs" table above: each case's barrier or witness removed must fail it.

**Lows.** Task 8's text now names the four modes, the mode deadline and bounded cleanup, the forwarding guard, the start-report hold and the `held-guest-main.sh` shell entrypoint. The 8.1 admission note now says `initialize` is one step of admission, followed by MCP validation (`claude-session-admission.ts:75–97`).

**A bug the controls found.** The first gate-cancel run after these changes passed its normal step and failed its bypass step: `vmNow()` had moved to `date +%s%N`, which the VM's busybox prints as seconds only, so `since` was 1 and every create query read an empty window. The normal step's "no create" was blind; the bypass control caught it. The clock now comes from the Docker engine and fails on a value it cannot parse.

**Impact check before the reruns.**

- Readers of what the fixes changed: `within`, `before`, `deadline`, `createdSince` (renamed from `createdBetween`), `vmNow`, `vmNowNs`, `smokeControl` and `assertionPassed` are used only by the four smoke tests and `vm-smoke-world.ts` (`grep -rn 'vm-smoke\|createdBetween' intake-server/tests intake-server/src`: no other match). No `Date.now()` is left in the four tests or the two support files (`grep -n 'Date.now()'`: no match).
- `smokeControl` throws at import in a smoke run without a flag; outside a smoke run (`INTAKE_TEST_VM_LIFECYCLE` unset) it is false, so the process tier still skips the four files: run without the smoke environment, 7 skipped, 0 failed.
- The bridge now listens on a free port behind the pass-through. `INTAKE_VM_PORT`'s other readers (`shared-vm.test.ts`, `shared-vm-cancellation.test.ts`, `session-worker.test.ts` in the default and `controlled` modes) don't use the smoke world and are unchanged.
- `INTAKE_VM_STATUS_FORWARDING`'s readers: `relay.mjs` only; `tooling/dev/vm.cjs` and `live-tools.sh` don't set it and keep the default. `relay-turns.test.cjs` covers both values; `provider-status.test.ts` and `model-catalog.test.ts` (process tier) run the default.
- `smoke.sh`'s default and `controlled` modes now run inside `run_body` too, with no mode deadline, unchanged steps and the same relay `SIGTERM` at the end; their cleanup gains the bounded removal and the gone check. The guard and forwarding-off apply to the four scenario modes only. Not run on the VM this round.
- The fake CLI's `holdStart` acts only when the settings file names it; no other user writes that key.

**Adversarial pass.** The calls of the gate-cancel normal case, in order: first run; admission-held probe; capacity read; offer witness; guest snapshot; VM clock; second run; driver entry; window; create probe; cancel; settlement probes; release. Events that could land between them: an offer witnessed and then closed before the second turn asks (a control would then fail late, a false failure, not a false pass); a first-turn container created after the snapshot (counted as the second's, a false failure); the first turn's gate hold expiring during the window or settlement, which would let the second turn reach `turnConnection` and be cancelled there. That last one could pass the normal case without the gate's abort listener, so the case now asserts the hold has more than the settlement bound left before cancelling, and the admission case asserts it at the end of its second window. In the greeting case, cancellation comes at most 15 s after driver entry and removal within 10 s of the request, so at most 25 s after entry, before the 45 s peer wait that starts after entry could end it. In the relay-lanes case a command recorded and cleared between slot samples is now counted at the call.

### PR-F review round 2

**2026-12-08.** Reviewed `d721d046`: five Important findings and one Low. All hold, and they are two classes, fixed as classes rather than case by case.

**Rule A: every witness is scoped and timed.** A smoke test's observation counts only when it is:

- keyed to this run's own attempt, lane or launch: never "any `bench-tool-*` container", because the personal VM runs other relays' guests;
- recorded continuously across the whole invocation it judges, never read from an end-state snapshot that a later step (a requeue, a removal) could restore;
- stamped on one monotonic clock (`performance.now()` in the test process) with the deadlines that bound it;
- closed, for a positive witness, before any competing timer (the gate's own hold, a peer wait) could produce the same result.

Each case was checked against it. What enforces it:

- **Launches.** The relay logs each guest start as `{"event":"guest_launch","run_id":…,"lane_port":…}` (`relay.mjs` `carryTurn`), `lane_port` being the connection's local port. `smoke.sh` keeps each relay's error output in `$state/relay.log` (`INTAKE_TEST_VM_RELAY_LOG`). The smoke world's pass-through now keeps a record per lane: the relay's port, the route, and when the offer line and the bridge's `go` passed, on the test's clock. `launchOn(lane)` returns the run ID the relay logged for that lane's port (latest match, since ports are reused), counting only launches logged after the world started.
- **Claims.** A trigger on `agent_slot` logs every committed claim (`attempt_id` set) to a test table, so `claims(session)` counts a claim that a requeue later undid.
- **Start reports.** The world wraps `onStarted` and stamps when each attempt's report reaches the coordinator. The coordinator calls `admitted()` just before it (`coordinator.ts:926–927`), so the stamp follows the report-driven gate release.
- **Guest waits.** `noGuestLeft` is now the world's and waits only for this world's launches' containers (`guestNames(runId)`: worker, `-peer`, `-egress`).

Applied by finding:

- **Finding 2 (capacity).** The VM-capacity case requires zero committed claims of the extra attempt over the whole invocation, as well as the end state; its control requires at least one. The relay-lanes case requires exactly one.
- **Finding 3 (admission).** The positive witness is capped by the first turn's gate expiry (`startupHoldMs` from its driver entry), not given a fresh 60 s. The first start report's receipt and the second turn's lane `go` are both on the test's clock, and the `go` must follow the receipt. Both hold windows must end with the gate hold still running. Witnesses before the release are the second turn's lanes (none may start), not create events.
- **Finding 4 (gate bypass controls).** In admission and gate-cancel, the second turn's guest is the launch on the first lane whose `go` passed after the second driver was entered, and only create events of that launch's three names count. The normal runs assert no lane started for the second turn at all.
- **Greeting-cancel**, same rule. The sibling's launch is taken from its lane. The barrier "no other guest left" counts only this world's launches. The held turn's container name comes from the launch on its lane, not from "a new `-peer` container".
- **Low.** `noGuestLeft` scoped as above.

**Rule B: cleanup is one bounded, interrupt-safe phase.**

- **One process group.** Every relay and step stays in the body's process group (`run_body` turns job control off), so nothing needs registering after launch. A step past its own deadline or stall limit is ended with its descendants (`kill_tree`); the body's group catches any the walk misses.
- **Registration cannot be interrupted.** `HUP`, `INT` and `TERM` only set a flag while `mktemp` runs and while the body is launched and its ID recorded (`critical`). The run exits on the flagged signal once the ID is stored, so cleanup always knows the group.
- **One absolute deadline.** Cleanup ignores further signals and computes one end time (`INTAKE_TEST_VM_CLEANUP`, 180 s). `bounded` refuses to start a command once no time is left, and the local `rm -rf` runs under it too. A command not run counts as unconfirmed.
- **Unconfirmed removal.** If any removal is unconfirmed, the run exits non-zero. It prints the run ID, local state directory (kept), pairing directory, database container and guest launches.
- **Probe.** `INTAKE_TEST_VM_SIGNAL_PROBE` (`allocation`, `launch`, `step`, `cleanup`) makes the run send itself `TERM` inside that gap; results below.

**Finding 5 (docs).** The README now states what the guard covers: after the run lists the VM's containers, every `limactl` call made by the run, its relays and its tests. It also names the two kinds of call that go to Lima directly, each with a fixed command: the read-only inventory, and cleanup's own list, remove and check calls, limited to `bench-tool-` names of this run's launches and this run's pairing directory. Task 8.4 keeps its planned text (a dedicated qualification VM) and adds how it was actually run: on the personal VM with an isolated pairing directory and synthetic credentials. design.md's greeting barrier now names `held-guest-main.sh` run under `tini`.

**Impact check before the reruns.**

- **Readers of what changed.** These `vm-smoke.ts` and `vm-smoke-world.ts` exports (`noGuestLeft(runIds)`, `guestNames`, `relayLaunches`, world `claims`, `started`, `lanesStartedAfter`, `launchOn`, `launches`, `noGuestLeft`) are read only by the four smoke tests (`grep -rn "noGuestLeft\|guestContainers\|createdSince" intake-server/tests intake-server/src` outside them: no match).
- **The new relay line.** `grep -rn 'guest_launch\|lane_port'` finds the relay, its test and the smoke world. `pnpm dev` formats relay standard error through `tooling/dev/log-format.cjs`, which shows any JSON `event` line, so each start now shows one more info line there. Nothing parses it otherwise.
- **The claim trigger** is created in each smoke world's own sandbox database only, as `SECURITY DEFINER` with a fixed `search_path`, so the runner role's update of `agent_slot` can write it.
- **`smoke.sh` siblings.** The default and `controlled` modes run in the same body and now share the single group and the deferred-signal launch. `watched` no longer starts its own group, and `kill_tree` replaced the group kill. `start_relay` is the only relay starter in the scenario modes, and the default modes' relays stay in the body group. Not rerun on the VM this round: they don't use `watched`, and their relays are started as before.
- **Order.** The signal flag is checked right after each critical section, and cleanup sets its traps to ignore before its first command. `probe cleanup` fires after that.

**8.4 runs, round 2**, normal, on `bench-agent-m1-local`, the same images (lifecycle `6c76214aea00`, provider `85c100b908af`, greeting `d0f46faf09e4`), each its own `smoke.sh` run under `timeout -k 300 2700`:

| Mode | Exit, wall time | Steps |
| --- | --- | --- |
| `greeting-cancel` | 0, 24 s | held turn 16.5 s |
| `gate-cancel` | 0, 50 s | normal 28.9 s, bypass control 11.9 s |
| `admission` | 0, 299 s | always slow 163.9 s, slow once 57.8 s, two turns 47.5 s, bypass control 18.7 s |
| `capacity` | 0, 181 s | VM-bound 52.8 s, relay-bound 63.6 s, VM control 26.7 s, relay control 20.1 s |

The `docker top` process lists, start times and restart counts of the five personal services were the same before the first run, before and after the negative runs, and at the end (`diff`: no difference). After every run the VM held no `bench-tool-` container and no pairing directory of these runs. The only pairing directory left is the pre-existing `/tmp/bench-pair-cf1ca01f5ff6c280`.

**Signal probes** (`greeting-cancel`, `INTAKE_TEST_VM_SIGNAL_PROBE`). Each was followed by a check for any relay or test process of this worktree, `bench-dispatch-` or `bench-coordinator-` container, VM pairing directory or guest of the run, and the local state directory:

| Gap | Exit, time | Left behind |
| --- | --- | --- |
| `allocation` (inside `mktemp`) | 143, 1 s | nothing |
| `launch` (between starting the body and recording its group) | 143, 2 s | nothing |
| `step` (just after a step starts) | 143, 6 s | nothing: relay, database container and pairing directory removed |
| `cleanup` (inside cleanup) | 0, 22 s: the signal was ignored and the mode passed | nothing |
| `step` with `INTAKE_TEST_VM_CLEANUP=1` | 143, 6 s | cleanup ran out of time and ran nothing after it. It reported the pairing directory, guests and database container unconfirmed, and printed the run ID, the kept local directory, the pairing directory and the database name. Those were then removed by hand. |

**8.4 negative runs, round 2**, at `fb30aaa6`. Each mutation was applied to a backup copy's original, run as its own mode, then restored from the copy, `cmp` clean:

| Control | Mutation | Failed on |
| --- | --- | --- |
| n10 | Capacity enforced after the claim: `claimSessionSlot` ignores VM capacity, and the runner throws `SessionCapacityUnavailable` after claiming when occupied slots exceed it, so the turn is requeued by `requeueUnstartedTurn` with the same end state | "the extra session never claimed a slot" (VM-bound, 34 s) |
| n1b | Held capacity turns released at once | "the extra session never claimed a slot" |
| n11 | Only the report-driven release removed (`admitted()` before `onStarted`); the gate's own expiry and the `sentEffort` release remain | "a lane started for the second turn before the gate hold ends within 114134 ms" |
| n2 | Admission delay 0 | `finished`, expected `queued` |
| n9 | `startupHoldMs: 35_000` in the normal run | "no lane started for the second turn while the first is admitted but has not reported its start" |
| n3 | First gate-cancel turn not held at admission | "the first CLI reaches its held admission reply within 120000 ms" |
| n4 | Startup gate's abort listener removed | "the second turn settles within 10000 ms" |
| n5 | Greeting hold marker never set | "the peer reports it is held" |
| n6 | `turnConnection` wait ignores cancellation | "the held turn's peer, worker and egress are removed within 10000 ms" |
| n7 | `INTAKE_VM_STATUS_FORWARDING=0` not exported | `start_relay` refused: "would forward provider status into the personal services" |
| n8 | Forwarding not exported and `start_relay`'s check removed | The guard refused four `docker exec` pumps into `bench-claude-management` and `bench-claude-catalog`, and cleanup failed the run |

**Checks at `fb30aaa6`.**

- `pnpm test:intake`: 292/292, 114/114 and 1038/1039. The one failure, `agent-child.test.ts` "a reader that falls behind fails the turn before the queue outgrows its limit", is in code this change does not touch (no `src` file changed). It passed when rerun alone, so it is a timing flake under load.
- `pnpm test:dev`: 328 passed, 1 skipped.
- `relay-turns.test.cjs`: 14/14.
- Typecheck (`typecheck:intake`), `lint:tooling`, `lint:readability`, `lint:unused`, `lint:markdown` and `format:check`: clean.
- The four smoke tests without the smoke environment: 7 skipped.

### PR-F review round 3

**2026-12-09.** Reviewed `0feac4a9`: four blocking findings and one Medium, none of them in production code. All are further cases of round 2's two rules. Under the review-loop stopping rule this was the last round: the findings are fixed here, and the PR opens without a fourth round, followed by a review after merge.

- **Finding 1 (rule B): cleanup could outlive its deadline.**
  - The cause: `bounded` killed only the command it started. A descendant still holding the command substitution's pipe kept the caller waiting.
  - The fix: each cleanup command now runs in its own process group, and its output goes to a file instead of a pipe. The group is killed when the command ends or when the shared deadline passes.
  - Probe: `bounded`, taken from `smoke.sh`, ran a command whose descendant holds standard output, with a 1 s budget. At `0feac4a9` the caller waited 30.0 s. At the fix it returned 124 after 0.9 s, with no output and no process left.
- **Finding 2 (rule B): helpers' temporary files lived outside the run's state.**
  - `run_body` now sets `TMPDIR` to `$state/tmp` before `pair.sh` and the tests run. Pairing's staging directory and each smoke world's directory are then removed with `$state`, even when a helper is killed before its own cleanup.
  - `ownedResources` gains a `continuePastFailure` option, which the smoke world uses because its releases don't depend on one another. Every release runs, and any failures are reported together; `owned-resources.test.ts` covers this.
  - The other test files keep the default, which stops at the first failure so a worker stops before its database is dropped.
- **Finding 3 (rule A): bypass witnesses could land outside their window.**
  - In both bypass controls, the lane's `go`, the relay's launch line and that launch's `create` event must all land inside the one 15 s window.
  - At the witness, the first turn must still be running and held: no start report, its admission-held marker present and no `mcp_status` received.
  - Admission's bypass now also requires the first turn to finish.
  - In admission's normal run, the launch and the create are bounded by the gate-expiry deadline rather than fresh bounds.
  - Task 8 and design.md now describe the lane `go` witness instead of the earlier create-event checks.
- **Finding 4 (rule A): the greeting test didn't show the egress was live.**
  - Before cancelling, the test reads the engine's event log from just before the held turn starts (`lifecycleSince`). Each of `<name>`, `<name>-egress` and `<name>-peer` must have exactly one `create`, a `start` for that ID and no `die`.
  - Removal is then proved by a `destroy` event for each of the three IDs within the 10 s bound.
  - Control n12 stops the egress before the check, and the test must fail.
- **Medium: the sampler could hang.**
  - `measure-turn-memory.sh` now runs each sample in its own process group, with output to a file, under a deadline: a fourth argument, 30 s by default. A late sample is killed with everything it started, and the sampler exits 124.
  - Probe: a stand-in `limactl` that stalls and leaves a child holding its output. At `0feac4a9` the sampler hung until an outside 40 s `timeout` killed it. At the fix it exited 124 after 2 s.
- **Addition, decided after round 3: the guard covers every mode.**
  - `guard_vm` now runs in the default and `controlled` modes as well. If its inventory can't be read, the run stops.
  - When the VM already holds containers besides guests, status forwarding is turned off. A run that asks for it (`INTAKE_VM_STATUS_FORWARDING=1`) is refused with a message naming those containers, before anything is paired or started.
  - `tooling/tests/smoke-guard.test.cjs` (in `test:dev`) runs `smoke.sh` against a stand-in Lima for the default and `controlled` modes. It checks exit 2, the message, and that no call reached the services and no pairing was made.
  - With the refusal removed, both cases fail; the file was restored from a copy, `cmp` clean.

**Impact check before the reruns.**

- **`bounded` callers.** `grep -n 'bounded ' smoke.sh` finds only cleanup's calls. Each now passes an output file (`$state/cleanup.out` or `/dev/null`) and reads its result from that file. Cleanup returns at once when `$state` is unset, since nothing is allocated before it.
- **`TMPDIR` readers.** These are `pair.sh` (`mktemp -d`) and Node's `os.tmpdir()` in the tests (the smoke world and the processing fixture). None of them creates a Unix socket there.
- **`ownedResources`.** Seven test files use it (`grep -rln ownedResources intake-server/tests`). Only the smoke world passes the new option.
- **`launchOn` and `lifecycleSince`.** `launchOn` now takes a deadline or a number; its callers are the three smoke tests. `lifecycleSince` is read only by the greeting test.
- **Guard in every mode.** The default-mode tests (`shared-vm.test.ts`, `session-worker.test.ts`) and the `controlled` test (`shared-vm-cancellation.test.ts`) make no `limactl` call of their own (`grep -n limactl`: no match). Their relays' VM calls pass the guard. Forwarding in the default mode only applies to a subscription relay, which only `controlled` and the scenario modes start.

**Runs, round 3.** At `1235f3e3`, on `bench-agent-m1-local`, which was stopped and was started for these runs. Same images as before (lifecycle `6c76214aea00`, provider `85c100b908af`, greeting `d0f46faf09e4`), each mode its own `smoke.sh` run under `timeout -k 300 2700`:

| Mode | Exit, wall time | Steps |
| --- | --- | --- |
| `greeting-cancel` | 0, 19 s | held turn 11.6 s |
| `gate-cancel` | 0, 44 s | normal 24.0 s, bypass control 9.9 s |
| `admission` | 0, 269 s | always slow 151.0 s, slow once 56.1 s, two turns 41.8 s, bypass control 11.0 s |
| `capacity` | 0, 141 s | VM-bound 45.8 s, relay-bound 58.0 s, VM control 13.8 s, relay control 11.8 s |
| default (`turn-controlled-provider`) | 0, 48 s | sealed Claude and Codex sessions, synthetic session worker |
| `controlled` (`turn-controlled-lifecycle`, from the checkout) | 0, 18 s | VM cancellation with a live sibling |
| default with `INTAKE_VM_STATUS_FORWARDING=1` | 2, 2 s | refused: the VM already runs the five personal services |

**Signal probes** (`greeting-cancel`). `allocation`, `launch` and `step` each exited 143 in 1 to 5 s, with no process, host container, guest or pairing directory of the run left behind. In `cleanup` the signal was ignored and the mode passed.

**Negative controls**, at `1235f3e3`, each restored from a copy, `cmp` clean:

| Control | Mutation | Failed on |
| --- | --- | --- |
| n12 (new) | Egress stopped before the lifecycle check | "`…-egress` has not exited before cancellation" |
| n11 | Only the report-driven gate release removed | "a lane started for the second turn before the gate hold ends within 115351 ms" |
| n9 | `startupHoldMs: 35_000` in the normal run | "no lane started for the second turn while the first is admitted but has not reported its start" |
| n3 | First gate-cancel turn not held at admission | "the first CLI reaches its held admission reply within 120000 ms" |
| n4 | Startup gate's abort listener removed | "the second turn settles within 10000 ms" |
| n5 | Greeting hold marker never set | "the peer reports it is held" |
| n6 | `turnConnection` wait ignores cancellation | "the held turn's running peer, worker and egress are removed within 10000 ms" |
| n7 | Both forwarding-off exports removed | `start_relay` refused: "would forward provider status into the personal services" |
| n8 | Those and `start_relay`'s check removed | the guard refused the relay's `docker exec` pumps into `bench-claude-management` and `bench-claude-catalog`, and cleanup failed the run (its state directory kept, then removed by hand) |

The capacity controls (n10, n1b) and n2 were not rerun: the capacity test and admission's slow-once path did not change this round.

**Personal services.**

- **Baseline.** Taken once the VM was up and the five services had run for over two minutes, and stable over a second snapshot 20 s later.
- **Diff at the end.** The end snapshot differs from the baseline, and this round's runs did not cause it:
  - Mitch started `pnpm dev` at 00:38:08 UTC.
  - It recreated the five services at 00:39:42 (new `StartedAt`, restart count 0) and started its own relays at 00:39:48 (`/var/tmp/bench-personal-m1`, forwarding on).
  - Those relays' status and catalogue pumps are the extra `node -e` processes in the management and catalogue containers.
  - The engine's event buffer had already turned over, so it holds no record from before then.
- **This round's runs, against that window.**
  - The four modes, the default and `controlled` runs, the probes and n12 all finished before 00:38:08.
  - The later controls ran with forwarding off, apart from n7 and n8. n7 refused before starting a relay. In n8, the guard refused every pump command before it reached the VM.
- **Stray pairing directory.** `/tmp/bench-pair-1afe51084e15bc3e` was left by a run of this round that stopped part-way when the session stopped on 2026-12-08. It held only a pairing and synthetic session state, and it was removed by hand.
- **Leaving the VM.** The VM was left running, because Mitch's `pnpm dev` now uses it.

**Checks at `1235f3e3`.**

- `pnpm test:intake`: 292/292, 114/114 and 1,040/1,040.
- `pnpm test:dev`: 331/331, including `smoke-guard.test.cjs`.
- Typecheck (`typecheck:intake`), `lint:tooling`, `lint:readability`, `lint:unused`, `lint:markdown` and `format:check`: clean.
- `test:known-issues`: 38/38.
- The four smoke tests without the smoke environment: 7 skipped.
- The full PG and process tiers are left to CI.

### PR-F post-merge review

**2026-12-09.** #381 merged after round 3 without a clean round, so the merge (`87ba2111`) had a fresh review against its parent, covering the round-3 fixes, the guard's extension to every mode and the merge with #380 in `relay.mjs`. Static review and a local probe only; nothing ran on the VM. The checks already run on `df909354` and the merge head `f4b27756`, and CI on `f4b27756`, were not rerun.

No blocking finding under the agreed bar. No path found lets a run reach the personal services, `/var/tmp/bench-personal-m1` or a credential store, and no witness was found that passes with its behaviour absent: each normal case's barrier is bounded below every competing timer, and each has a control or a recorded mutation that fails it.

- **The merge with #380 holds.** `INTAKE_VM_STATUS_FORWARDING=0` leaves `statusContainer` undefined, and all four carriers (status, credential command and two catalogue) start only behind it (`relay.mjs:268–276`), so forwarding off starts none, the command pump included. The forwarding-off relay test asserts no `docker exec` at all, so it covers the command pump; with forwarding on, the command pump stays covered by `provider-status.test.ts` in the process tier.
- **#477 (Medium): the guard fails every forwarding run.** It refuses every `docker exec`, so on a VM with no other containers, where `run_body` leaves forwarding on, a subscription relay's own pumps are refused and cleanup fails the run. This is the `controlled` mode as the README documents it (a dedicated VM), and any run with `INTAKE_VM_STATUS_FORWARDING=1`, which the README said needs a dedicated VM. Probe: `guard_vm` taken from `smoke.sh`, a stand-in Lima with an empty inventory and the pump's command line: refused, exit 97, logged. The round-3 `controlled` run was on the personal VM, with forwarding off, so it did not reach this. A false failure, not a reach into a personal service. `TODO(#477)` marks `guard_vm`.
- **#478 (Low): cleanup does not cover the default mode's guests.** The default mode's relays launch `bench-turn-<run>` containers; the guard records run IDs only from `tool-turn` launches, and cleanup removes and checks only `bench-tool-` names. A guest is left unreported only if a relay ignores `SIGTERM` for 40 s and its `--rm` guest does not exit when its input closes. `TODO(#478)` marks `run_guests`.
- **Guard reach, documented rather than registered.** The guard reads whole arguments: it does not look inside a `sh -c` script (the relay's tool-turn launcher) or an option such as `--volume=/var/tmp/bench-personal-m1`, both shown passing by the same probe. No current call makes such a command, so this is a limit of the safety net, not a defect; the README now states it.
- **Doc drift fixed here.**
  - README: `INTAKE_VM_STATUS_FORWARDING=0` also stops the credential command connection (#380), so the credential routes cannot reach the guest. The capacity cases need a turn capacity of exactly 3, not just below 4: the relay-lanes case requires its 2 lanes below the capacity. The guard's description now matches its matching rules and names #477.
  - design.md: the capacity case counts admitted turns by a stored provider session ID, not by openings the worker received.
  - tasks.md: task 8's scope notes the guard in every mode and #477, the unneeded worker hold mode and the sampler's `memory.current` and deadline; the PR-F delivery row is ticked.

Checks on this branch: `pnpm test:known-issues`, `pnpm lint:markdown`, `pnpm format:check`, `openspec validate explicit-agent-turn-state --strict` and `bash -n` on `smoke.sh`. The two TODO comments are the only change to code.

## Register rule pass

The register now holds only defects in merged code, one file per entry. Both entries this change had added describe today's code, so both stay registered, under the next free IDs on `interactive-app` (after #419). If another branch takes them first, this one moves to the next free IDs when it merges:

- #426 became #420. Today `AgentChild` records `agent_input_closed` when a write in flight at the CLI's exit is refused (`child.ts:120,273–277`), on both adapters, so a finished turn is stored as failed; a Codex steer written between the exit and the output's close fails its delivery too. Task 5 fixes Claude's in-flight case and narrows the entry to Codex's two paths.
- #427 became #421. The memory kill is merged (`child.ts:110–117,184–197`, `container-memory.ts`), and no mode of `tooling/deployment/tests/dispatch/smoke.sh` exercises it.

No entry was a limit of this plan, so none was dropped or deferred.

## Open items

Defects in today's code, recorded in the [known-issues register](../../../docs/KNOWN_ISSUES.md):

- [#420](https://github.com/MitchReyno/InvenTree-Importer/issues/420) (Medium): a turn loses its completed output when its CLI refuses an operator message. This change fixes Claude only; the entry stays open for Codex.
- [#421](https://github.com/MitchReyno/InvenTree-Importer/issues/421) (Medium): the out-of-memory kill is not exercised on the real VM.
- [#467](https://github.com/MitchReyno/InvenTree-Importer/issues/467) (Low): the synthetic lead's batch server is not parity-checked against production's revision transitions, and the older checkpoint shapes are approximated rather than captured from their writers (PR-A review round 3).
- [#470](https://github.com/MitchReyno/InvenTree-Importer/issues/470) (Low): the resume test pins the checkpoint's key order, so it fails on the pre-refactor lead unless each save's fields are compared as a set (PR-A post-merge review).
- [#471](https://github.com/MitchReyno/InvenTree-Importer/issues/471) (Low): no sweep scenario reaches a dropped lot, an unformed group or a forgotten cached lot, so a drop split over two saves passes every lead test (PR-A post-merge review).
- [#472](https://github.com/MitchReyno/InvenTree-Importer/issues/472) (Low): the checkpoint guard lets a JSON array through and has no test (PR-A post-merge review).
- [#473](https://github.com/MitchReyno/InvenTree-Importer/issues/473) (Medium): the `AgentChild` characterization does not pin a cancellation after the output closes, a non-zero exit with frames queued or a failure during a memory exit's drain (PR-B post-merge review). PR-C adds the cases first.
- [#474](https://github.com/MitchReyno/InvenTree-Importer/issues/474) (Low): the child tests pass with a decoder that replaces invalid UTF-8 (PR-B post-merge review).
- [#477](https://github.com/MitchReyno/InvenTree-Importer/issues/477) (Medium): `smoke.sh`'s guard refuses a forwarding relay's own pumps, so the `controlled` mode and any forwarding run fail on a VM with no other containers (PR-F post-merge review).
- [#478](https://github.com/MitchReyno/InvenTree-Importer/issues/478) (Low): `smoke.sh` cleanup neither removes nor checks the default mode's `bench-turn-` guests (PR-F post-merge review).

Overlapping entries this change does not fix: #390 and #391 (intermittent tests the child and adapter checks run), and the synthetic lead's #386, #387, #388, #393, #394, #396 to #401 and #410 to #412, whose behaviour PR-A preserves.

The nine earlier review rounds' findings were all fixed in the plan; none was left open.
