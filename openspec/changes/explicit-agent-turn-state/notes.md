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

**Task 1: characterization findings.** A crash before any tool call leaves nothing for the next turn to repeat or miss, on `/6` and `/7`. A crash after a write whose reply is lost repeats that write, as KI-003 records; a lost `propose_lot` reply forms a second lot, which takes the readings from the first and the identity. The test pins both as today's behaviour. Every checkpoint a `/7` turn renames into place is checked as it lands, so a file holding a new identity without its settled readings or owned proposal fails the test. Removing the save after a recorded observation, or adding one between a `/7` identity's key and its settling, each fails the sweep.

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
2. **The reference server allowed histories production cannot produce.** It answered `stale` with no conflict and changed nothing, and a lost `propose_lot` reply left the readings in both lots. Fixed, each behaviour citing `intake-server/src`: another Examine session revises the first cited observation before the first `propose_lot` (`recordObservation` with `observation_id`); `propose_lot` answers `stale` only with `conflictsFor`'s conflicts; a move leaves the old lot and bumps both sets (`setActiveLot`); `/7` `propose` refuses a source at another revision or set version (`requireCurrentReliance`), and `/6` does not (KI-001). The summary now shows each lot's members and each proposal's cited set and revisions, and the uninterrupted turn checks the retry's base revision.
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

**2026-12-08.** Reviewed `21f6bc45`: three blocking findings and a Low. Mitch decided the scope: fix finding 3 at its root, correct the revision counters from finding 1, fix the Low, and record the rest of findings 1 and 2 as one Low entry, KI-082.

1. **Revision counters.** The batch server now keeps the media revision apart from the Capture revision. Review's removal and Undo advance only the media revision (`media/edit.ts`, `advanceMediaRevision`), and the removal notice names the Capture revision as the brief's (`currentness.ts` `evidenceRemoved`). A `/7` identity carrying a quantity now sets its lot's estimate and basis at the next Capture revision unless they are unchanged (`handlers.ts` `leadEstimate`, `recordLotEstimate`). Snapshots captured before the split read the media revision as 1. The traces were repinned with the corrected server and checked against the pre-refactor lead: the same test file and batch server, run in a temporary worktree at `origin/interactive-app` with HEAD's tests, pass 23 of 23 there once each save's changed fields are compared as a set (the refactor writes the checkpoint's keys in another order). The `/6` removal sweeps no longer see a revision change at the read after a removal or Undo; under `/7` the revision changes now come from the typed estimate. The "turn that changes nothing" case runs a second turn first, since the first turn's estimate advances the batch past the revision it saved. The parity check against the real handlers is KI-082.
2. **Older checkpoint shapes.** Recorded in KI-082, not fixed here.
3. **Sweep expectations required.** `sweep` takes a `SweepExpected` with the uninterrupted save timing, the stops whose writes differ and the end check, all required, and asserts them itself; no caller can pass a no-op. Every compatibility case through `nextTurnAfter` now pins its timing and differences and checks that every run ends settled (`/7` without `proposalLots` ends settled without ownership). The negative control, "the save sweep fails a lead that saves the examined backfill as it loads", runs the missing-`examined` sweep with a lead that renames the backfilled checkpoint into place before its opening read, and expects the timing assertion to reject it.
4. **Low.** The note on the reference refusal now says the photo note's second item is overlong.

Pre-review impact check:

- Readers of the changed fake state: `grep -n "revision\b\|nextRevision\|mediaRevision" tests/support/synthetic-lead-batch.ts` lists `view6`, `brief7`, `recordObservation`, `proposeLot`, `propose`, `correct`, the removal and Undo notices and `snapshot`. Only removal and Undo moved to the media counter; the `/6` view and `/7` brief still report the Capture revision; `snapshot()` keeps both. The two-key fixture's snapshot has no media revision and reads it as 1, and its history (a correction, `/6` identities) never used the media counter.
- Siblings of the estimate write: the `/6` estimate stays `propose_lot`'s (`estimated_quantity`), which already advanced the lot; a `/6` `propose` of an estimate writes no lot estimate in production either.
- Every `sweep` caller: `grep -n "await sweep(\|nextTurnAfter(" tests/synthetic-lead-resume.test.ts` finds the five scenario sweeps, the two-key sweep, the six `nextTurnAfter` cases and the control; all pass a full `SweepExpected`.

Checks: listed in the PR body.

### PR-A post-merge review

**2026-12-08.** #375 merged after round 3 without a clean round, so the merge (`36c4eca7`) had a fresh review against its parent. The production code keeps the lead's behaviour and checkpoint format: each event, its save timing and the codec were compared with the pre-refactor lead line by line, and no behaviour or compatibility break was found. Four Low findings, all recorded, none fixed here:

- KI-085: run against the pre-refactor lead, 12 of the resume file's 23 tests fail only because each save's fields are listed in key order; with the fields compared as a set, all 23 pass.
- KI-086: a mutation that splits `drop` into two saves passes all 185 lead tests. One more case of the save-boundaries class: the sweep stops at every save its scenarios reach, and none reaches `lotDropped`, `groupUnformed` or `lotForgotten`.
- KI-087: the unreadable-checkpoint guard lets an array through and has no test.
- KI-088: the design's status list and task 2.5 have drifted from the merged code.

## Register rule pass

The register now holds only defects in merged code, one file per entry. Both entries this change had added describe today's code, so both stay registered, under the next free IDs on `interactive-app` (after KI-034). If another branch takes them first, this one moves to the next free IDs when it merges:

- KI-041 became KI-035. Today `AgentChild` records `agent_input_closed` when a write to an exited CLI fails (`child.ts:120,273–277`), on both adapters, so a finished turn is stored as failed. Task 5 fixes Claude and narrows the entry to Codex.
- KI-042 became KI-036. The memory kill is merged (`child.ts:110–117,184–197`, `container-memory.ts`), and no mode of `tooling/deployment/tests/dispatch/smoke.sh` exercises it.

No entry was a limit of this plan, so none was dropped or deferred.

## Open items

Defects in today's code, recorded in the [known-issues register](../../../docs/KNOWN_ISSUES.md):

- [KI-035](../../../docs/known-issues/KI-035.md) (Medium): a turn loses its completed output when its CLI refuses an operator message. This change fixes Claude only; the entry stays open for Codex.
- [KI-036](../../../docs/known-issues/KI-036.md) (Medium): the out-of-memory kill is not exercised on the real VM.
- [KI-082](../../../docs/known-issues/KI-082.md) (Low): the synthetic lead's batch server is not parity-checked against production's revision transitions, and the older checkpoint shapes are approximated rather than captured from their writers (PR-A review round 3).
- [KI-085](../../../docs/known-issues/KI-085.md) (Low): the resume test pins the checkpoint's key order, so it fails on the pre-refactor lead unless each save's fields are compared as a set (PR-A post-merge review).
- [KI-086](../../../docs/known-issues/KI-086.md) (Low): no sweep scenario reaches a dropped lot, an unformed group or a forgotten cached lot, so a drop split over two saves passes every lead test (PR-A post-merge review).
- [KI-087](../../../docs/known-issues/KI-087.md) (Low): the checkpoint guard lets a JSON array through and has no test (PR-A post-merge review).
- [KI-088](../../../docs/known-issues/KI-088.md) (Low): the design lists a `refused` status the code does not have, and task 2.5 is unchecked though PR-A merged (PR-A post-merge review).

Overlapping entries this change does not fix: KI-005 and KI-006 (intermittent tests the child and adapter checks run), and the synthetic lead's KI-001, KI-002, KI-003, KI-008, KI-009, KI-011 to KI-016 and KI-025 to KI-027, whose behaviour PR-A preserves.

The nine earlier review rounds' findings were all fixed in the plan; none was left open.
