# Implementation notes

Merged and archived: PR-A (#349) keeps readings hidden by a removal unpublished and leaves readings from unsealed notes uncited.

## Changes to the plan

None yet.

## Unexpected challenges

- **2026-12-07, task 2:** three existing tests cited readings from photos delivered by notice. The scripted server gives those photos notes, so under the new rule their readings were no longer cited. The tests check redelivery, failed recordings and retired lots, so their delivered photos are now read from labels.
- **2026-12-07, review round 4:** one fast-suite run failed `session-effort.test.ts` ("a failure the turn already had is kept when the kernel then kills the CLI": `agent_memory_exhausted` instead of `agent_frame_capacity`). It passed three reruns alone. It is a timing-dependent memory-kill test this change does not touch, like the intermittent `agent-child.test.ts` hang recorded in `synthetic-lead-review-edits`.
- **2026-12-07, tier tests after merge:** two tier tests failed once CI ran the PostgreSQL and process tiers again: "a retained /6 lead never gets /7 successors" (`tests/pg/stage-briefs.test.ts`) and "a retained /6 lead keeps queueing /6 successors after its worker restarts" (`tests/process/stage-briefs.test.ts`). Those tiers were skipped in CI when this change merged, so neither ran on it.
  - Both pass at `9c904522`, the commit before the merge, and fail at `a2c3fb4e`. Each adds a photo after the lead sealed its input, with the marking only in that photo's note, and expects the lot's identity to queue successors. Under "Readings from unsealed notes are not cited", the lot settles with no identity, so nothing is queued. Disabling only that rule at `a2c3fb4e` made the PostgreSQL test pass.
  - The tests relied on behaviour the design removed on purpose, so the lead is unchanged. As for the three fast tests in the task 2 entry above, the added photo is now read from its label. The tests still check which input version the successors seal.
  - Searched `photoWithNote`, `notedPhoto` and raw `media_evidence_note` inserts in `tests/pg` and `tests/process`. The raw inserts are set up before the lead seals or serve removal and eligibility tests. The other photos with notes are added before the lead seals, extend a lot that already has a sealed reading, go to a lot session's inbox rather than the lead's, or are never read by a lead turn ("a /7 citation needs a released view…" in `tests/pg/stage-outputs.test.ts` proposes through the tools directly); all pass in CI, so none needed the change.

## Decisions made during implementation

- **2026-12-07, review round 1:** four findings, all fixed.
  - Hidden readings are worked out as the lot settles, so a removal a note check finds keeps the reading.
  - A new identity replaces the lot's last, so it cites every reading that still holds, not only new ones. It is published only when one of them is new. Two tests now expect the full identity.
  - Settling drops a lot's `/6` identity keys even while it waits, so Undo states a stale identity again.
  - A retired lot settles in full.
- **2026-12-07, review round 2:** five findings, all fixed. The `published` flag alone could not tell whether a lot's identity was current, so the lead now records the identity it last stated for each pending lot and compares against it.
  - A set extended only by an uncitable reading gets a new identity from the readings it can cite.
  - A lot waits for Undo when any of its readings is hidden, including published ones.
  - A removal found while checking a fallback note is recorded, so a later lot does not cite the photo.
  - A lot waiting for Undo with nothing new fetches no notes, so it cannot fail the turn.
  - The `/6` retry budget counts all the lot's readings.
- **2026-12-07, review round 3:** four important and two minor findings.
  - Fixed: a lot keeps its stated identity after it settles, so a suggestion-only extension states nothing new. Removals found by note checks forget a stale stated identity and drop already-checked readings of that photo. The newest key per lot is used and all of a lot's keys are cleared together. The design says what an unlisted observation proves.
  - Open: the server can stale an identity in ways the key does not show, such as removing the photo of its fallback note. Closing it needs a read that reports whether the lead's own proposals are stale.
- **2026-12-07, review round 4:** four important and one minor finding.
  - Fixed: the estimate comes from a reading new since the last identity, and `/7` keeps the last count only when nothing newer gives one. Identities cite within the server's limits, new readings first. The checkpoint comment describes the key's lifetime.
  - Not a defect: the claim that the `/7` brief withholds observations whose text names removed evidence. `deliverable` drops an observation only for a removed version; that filter applies to pinned identities. The design's round 3 caveat said otherwise and was corrected.
  - Accepted: a checkpoint from the previous release has no key for a settled lot, so a suggestion-only extension after the upgrade states its identity once more.
- **2026-12-07, review round 5:** three important findings, all fixed.
  - Round 4's rejection was wrong: after `deliverable`, `withoutRemovedMedia` also withholds any entry whose text names removed evidence, so the brief can withhold a live observation. A reading is now hidden only when it is neither listed nor a lot member; a withheld member is left uncited without waiting.
  - Citations are selected new first, then those the last identity cited, so a capped lot selects the same readings on an unchanged turn, and the no-fetch check compares that selection.
  - A `/7` identity with no new count keeps the count it last stated, from the reading recorded in `estimateFrom`.
- **2026-12-07, review round 6:** five important findings.
  - Fixed: a `/7` page reporting `newer` starts paging over; a reading suggested for its lot is live; a label-only lot whose only fallback note is on a removed photo waits; removal notices requeue lots with readings on the removed evidence and forget identities they made stale, which also covers the removed-fallback part of round 3's open item; zero counts are not estimates.
  - Accepted: a lot entry the brief withholds whole, because the lead's own marking text names removed evidence, is treated as gone.
- **2026-12-07, review round 7:** five important findings and one minor, all fixed.
  - A label-only lot whose fallback note is removed stays pending even with every reading published, including when the `/6` estimate check finds the removal.
  - Only each lot's current identity is mapped for stale notices, so a redelivered notice about a replaced identity changes nothing.
  - `/6` revision notices carry no changes, so they recheck every lot with a stated identity; the round 6 removal-notice handling only reached `/7`.
  - The newest unpublished count wins, and a `/7` identity is saved with its readings' flags in one checkpoint, so a turn stopped after the server accepted an identity does not carry the older count forward.
  - Counts are parsed against the quantity contract, so `/6` lot formation no longer sends a zero count.
  - Any lot listing a reading shows its photo is live.
- **2026-12-07, review round 8:** three important findings, all fixed.
  - A lot held for a removed fallback forgets its stated identity and keeps its readings new, so Undo sends a `/6` estimate the removal stopped.
  - A write refused with `media_evidence_removed` is planned again from a fresh read in the same turn; the test that expected the turn to fail now expects recovery.
  - The newest new counted reading is selected first, so the citation cap cannot drop the lot's only new count.
- **2026-12-07, unrelated flaky test:** `shared-vm-codex-catalog.test.ts` "a sign-in change waits for a running catalogue read to stop and reap" failed once in the fast suite and passed three reruns alone.
- **2026-12-07, review round 9:** four important findings, all fixed.
  - A replan takes observation revisions and notes from its own read, not the turn's first.
  - A removal that makes the lead forget a `/6` identity also makes its estimate due again, from the reading the last estimate used.
  - Under `/7`, a reading no read lists is hidden only once a fetch of its photo is refused as removed, or fails; a live reading in no lot no longer holds its lot. The removal tests now refuse the removed photo's fetch, as the server does.
  - Counts in a checkpoint from an earlier release are checked against the quantity contract on load.
- **2026-12-07, review round 10:** two important findings, both fixed with a checkpointed `estimateDue` mark for `/6` lots. A partial removal of a lot's counted photo now resends the estimate after Undo, and an estimate that fails after its identity is restated is retried on the next turn; both no-write checks honour the mark.
- **2026-12-07, review round 11:** three important findings, all fixed.
  - A `/6` estimate refused as removed forgets its identity before the replan, so Undo before the fresh read restates both.
  - `estimateDue` now records the reading the estimate is due from, so a count from another photo standing in during a removal does not clear it; Undo sends the removed photo's count.
  - An unchanged lot keeps the selection its identity was stated from (`selectedFrom`), so settling a capped lot cannot change what the next unchanged turn cites.
- **2026-12-07, review round 12:** two important findings and one minor, all fixed.
  - The reading a due `/6` estimate needs is selected first, so a capped lot sends it after Undo.
  - A note that cannot be read fails the lot only when its reading would be cited.
  - The capped-lot fixtures put long markings in labels the tool contract caps at 256 characters; they now use sealed notes across several photos. The round 5 unchanged-turn test runs under `/6`, which fetches each cited note, so it still fails on the commit before its fix.
- **2026-12-07, review round 13:** two important findings and one minor, all fixed.
  - Unread notes are checked against the selection in candidate order, leaving out hidden readings, so an early failed read keeps the lot pending rather than dropping that reading.
  - A fallback-note removal that forgets a `/6` identity marks its estimate due, as a hidden reading does, so a capped lot sends it after Undo.
  - The design states the `/6` and `/7` rules for an unlisted reading separately.
  - "a /6 count due after a removal…" was flaky: photos are read in version order and one photo had a random version. Both are pinned now.
- **2026-12-07, review round 14:** two important findings and one minor.
  - Fixed: at the `/6` estimate check, an unread note on a photo another fetch found removed leads to a replan rather than failing the turn.
  - Declined: a count from a reading new since the last identity is sent ahead of a due estimate's count when both are cited, as it would be without the removal; the design now says so. Sending the restored photo's older count instead would state a count older than the newest evidence.
  - The design now separates sending no replacement `/6` estimate from whether the earlier estimate stays current, which the server decides.
- **2026-12-07, review round 15:** three important findings, all fixed.
  - `estimateDue` carried both the Undo obligation and an unsent planned estimate, so a failed stand-in estimate was never retried while the counted photo stayed removed. The planned estimate is now `estimatePending`, cleared once sent; both hold the lot open while their reading can be cited.
  - The Undo mark is cleared before planning once its reading is neither hidden nor citable, so a reading restored corrected does not make a later count-free extension resend the stand-in count.
  - A cited reading found removed at the `/6` estimate check replans before the fallback note is fetched, so a failed fetch of a note no surviving reading needs does not fail the turn.
- **2026-12-07, review round 16:** three important findings, all fixed.
  - Removals the note checks find are reconciled before the unread decision and the citation selection, so a capped lot cites the reading its owed estimate needs.
  - A pending estimate permits a carried count only while its reading is cited, and is dropped once that reading is neither hidden nor citable, so a corrected reading's failed estimate is not replaced by an older count.
  - A fallback note on a photo already found removed this turn answers `removed` without a fetch, so a failed second fetch cannot fail the turn.
- **2026-12-07, review round 17:** two important findings, both fixed.
  - The Undo mark now has the same gate as the pending mark: it permits a carried count only while its reading is cited or hidden, and both marks are dropped straight after the note checks once their reading is neither hidden, cited nor unread. Round 16 had gated only the pending mark.
  - A `/6` estimate refused for a removal records the Undo obligation (`forgetRemoved`) before the key is forgotten, so a partial replan cannot lose it.
  - From this round on, each round's fixes get an impact check before review: consumers of the state touched, sibling state that should follow the same rule, ordering against replan and retry paths, and when the state is set and cleared. Round 17's: an unread due reading is selected first, so the lot fails before the end-of-publication clearing could drop it; neither mark is set under `/7`; a refusal caused by another reading leaves the `estimateFrom` reading cited first and cleared once published.
- **2026-12-07, state table:** writing the table in `design.md` showed that `drop` forgot only the stated key, leaving a retired or abandoned lot's `estimateFrom`, `estimateDue`, `estimatePending`, `selectedFrom` and `proposalLots` entries behind. Nothing read them again, but `drop` now clears them all. Impact check: `drop`'s callers are a retired lot, a batch with no sealed note, a carried lot gone from the read and an identity refused outright, all of which abandon the lot, and the stated key was already forgotten in each; a later notice for the lot finds it retired or publishes it afresh, with a count still taken from its cited readings.
- **2026-12-07, sequence test:** a seeded test now drives a `/6` lot through random removals, Undo, note edits, operator edits, extensions and injected failures, checking every proposal against what it may cite and, once everything is restored, that the lot settles with no write left and no owed count unsent. 5,000 seeds of 16 steps pass. It found three bookkeeping faults, all fixed:
  - A newer count sent in place of the one Undo was owed never cleared the mark, so restoring the older photo later reverted the lot to the older count. The mark now ends when a count from a reading recorded after it is accepted.
  - Ending the mark on any newer-sent count would let an older reading, restored first, settle what a newer one is owed, so "newer" is by recording order.
  - A count the operator had edited could still be promoted to the Undo mark when its photo was removed, and the mark then blocked a later removal's. `estimateFrom` is now cleared once its reading is seen edited. A check in `dropRestored` for edited hidden readings was dropped as unreachable: a reading on a removed photo is not listed, so its edit is never seen while hidden. The case where the edit and the removal both land before the lead's turn is #394.
  - Impact check: the mark's readers (`selected`, `estimateDueAmong`, `carried`, the `counted` gate) now stop preferring a reading only after a newer count was accepted, which is what they would choose anyway; the end-of-publication rule runs only after an accepted estimate, since a refused one returns first; `estimatePending` already ends on acceptance, so no sibling rule was needed; `estimateFrom` is read by `carried` and `forgetRemoved`, and neither should use an edited count.
  - The known-issues check moved from the TypeScript lint job, which skips changes outside `frontend/` and tooling scripts, to the always-run "Changed paths" job, so a register edit or a TODO anywhere is checked.
- **Review scope from round 18:** single-photo removal and Undo, note edits, and failed or refused writes, on lots within the citation limits. Combinations involving capped lots are recorded in `docs/KNOWN_ISSUES.md` rather than fixed in the loop.
- **2026-12-07, review round 18:** two important findings, both in scope, and one out-of-scope minor.
  - A `/6` label-only lot settled by the no-write shortcut without checking the fallback note its identity cites, so removing that note's photo and undoing it never stated the identity or estimate again.
  - Under `/7`, Undo restored a reading but kept the stand-in count, since the restored reading was already marked published and so was not taken as new.
  - Out of scope: the known-issues check silently skipped any tracked file it could not read. Fixed in this change, as a few lines in a tool the change adds: only a missing file or a link to a directory is skipped.
- **Loop not converging, design changed:** rounds 15 to 18 kept finding cases of one rule, that once Review has settled the lot states the identity and count its readings support. The lead stored that as history (`estimateFrom`, `estimateDue`, `estimatePending` and the published flags), and each finding was a path where the history went stale. Mitch chose to derive it instead.
  - The count to state is worked out each time from the readings (`countFor`): the newest citable reading with a count, recorded after any the operator edited. The only stored count state is `estimateSent`, what the current `/6` estimate uses and relies on. `estimateDue`, `estimatePending`, `estimateFrom`, `dropRestored` and the end-of-publication rules are gone.
  - Operator edits are kept on the reading once seen (`operatorEdited`), saved at once, since an edit is permanent and a reading on a removed photo is not listed.
  - The no-write shortcut checks every note the stated identity relies on: the brief under `/7`, a fetch under `/6` that leaves the lot as it is if it fails. A `/7` removal notice also requeues lots whose identity cites the removed photo's note.
  - The identity and the estimate are each forgotten when a removal touches what they rely on, since a restated identity keeps the estimate and the two can rely on different readings.
  - The sequence test now covers `/6`, `/6` with label-only lots relying on another photo's note, and `/7`, and checks the settled outcome directly: each lot's latest identity is current and cites every reading that can be cited, and its count is the newest. Failed turns' notices are delivered again, as the server does. Proposals go stale when a removal touches what they rely on, and under `/7` also on a note or reading edit, reported in the next notice.
  - The extended test found, beyond the round's two findings: an estimate citing a reading the restated identity had left out was not made stale by that reading's removal; a `/6` note corrected on a settled lot was never noticed; an edit seen by a turn that then failed was forgotten; an estimate resting on a fallback note was not made stale when that note's photo was removed after the identity moved to another note. All fixed: every note either proposal relies on is now checked on each publication. It also found that a lot settled with nothing to cite, because Review corrected its notes or its fallback note, is never published again once a note is corrected back to its sealed text. Making such lots wait was tried and dropped: it kept every corrected lot pending and fetching on each turn, and changed six scenario tests that leave corrected readings for the operator. Recorded as #397 (Low risk of reach: a correction back to the exact sealed text); the sequence oracle exempts lots relying on a note edited back. Failed turns' notices are now redelivered in the world, which removed one false finding (seed 185). A 5,000-seed run then found (seed 4937) that under `/6` a removal Review undoes before the lead's next look leaves a proposal stale with no way for the lead to know; this is #393's case, which now names it, and the oracle exempts such a proposal only while no turn has run with the photo still removed. The round 17 regression about a refused estimate now expects no estimate, because the operator's later edit makes the count theirs.
  - Impact check:
    - `countFor` is read by `selected`, the shortcut, the `/7` identity and the `/6` estimate. Each now takes the same reading, so the selection always cites the reading the count comes from.
    - `estimateSent` is set only on an accepted estimate and cleared by `forgetIfHidden`, `forgetRemoved` and `drop`; an older checkpoint's `estimateFrom` carries over with no reliance key, so it is never cleared by a removal and is replaced by the next estimate.
    - The shortcut's note check fetches under `/6` on every notice, which the design accepted instead of a lot never noticing a corrected note; a failed fetch keeps the shortcut, so a waiting lot still cannot fail the turn.
    - `forgetIfHidden` now also runs after the fallback is chosen; it only forgets, so a later pass restates what it forgot.
    - #394 changes impact under the new design and is rewritten. #396 is a separate gap the extended world exposed.

- **2026-12-07, review round 19** (at `e36847a4`, after merging `interactive-app` at `0bec8e02`): one important finding in scope and one out-of-scope minor.
  - Under `/6`, the last batch read before the estimate could show the operator editing a reading the identity does not cite. The lead checked only cited readings and did not keep the edit, so it could send an older count over the operator's. Every batch read after the first now keeps the edits it shows (`readBatch`), and the estimate check plans the lot again if the count to state changed. Regression: "a /6 estimate is not sent from an older count once its last read shows a newer reading edited", RED on the previous lead.
  - Out of scope, fixed here as it is a few lines in a tool this change adds: the known-issues check accepted a status such as `Open-ish`. A status must now stand alone or be followed by ` (` or `—` details; a malformed-status test is RED on the previous check.
  - Impact check:
    - `readBatch` now feeds every later read (lot formation's stale-reply reads, the publication reads, the removal and estimate re-reads). `keepEdits` only sets a permanent flag and checkpoints when one is new; readers of the flag (`countFor`, `/6` `asRecorded`) see edits sooner, never later. The separate `keepEdits` call at the start of each publication is gone, as its read already went through `readBatch`.
    - The new replan can repeat once per newly edited reading, which the retry budget did not count, so the bound is now twice the lot's readings plus the sealed notes.
    - The `/7` path has no separate estimate read, so it is unchanged.

- **2026-12-07, review round 20** (at `58897c25`): one important finding in scope.
  - Under `/6`, Undo landing between the identity write and the estimate's last read left the lead sending the stand-in count, as removal and Undo do not change a set's version and the last read's check looked only at the cited readings. The check now also requires the lot to list the members the pass planned from. Regression: "a /6 estimate does not send the stand-in count when Undo lands during publication", RED on the previous lead.
  - Second round in a row with a case of one class: the estimate's last read compared a chosen few fields of the plan. The shared rule is that a Review event landing between the lead's calls must not leave a count the readings no longer support. It is now tested directly: the sequence world injects a random Review event (removal, Undo, note edit or operator edit) right after a `/6` identity is accepted, from its own seeded generator so recorded seeds replay unchanged.
  - The world fixture's set version followed the visible members, which hid this path; the server bumps it only when an observation joins or leaves a lot. Checking the rest of the world against the server code found two more differences: a `/6` session gets a revision notice only for a removal (not for Undo or edits), and a note edit stales nothing under either contract. The world now matches, citing the server code for each behaviour. Since the server keeps proposals current through an edit it does not announce, the oracle checks only that such a lot's identity is not stale until the lead next writes for it.
  - The mid-turn events found more, all fixed or attributed:
    - A removal seen earlier in a turn and undone before the lead reached another lot relying on that photo's note left that lot's identity in place, though the removal made it stale. The lead now keeps, for the rest of the turn, every photo any read showed removed, for deciding what is stale.
    - Writes citing a reading the operator edited after the lead's last read are accepted under `/6`, which checks no revisions; the world now allows them, and the lead drops the reading on its next read.
    - An edit to a reading followed by its photo's removal before any read is #394; a removal undone before the lead's next look is #393. The oracle exempts exactly those.
    - The world sent the `/6` removal notice only for removals between steps; a removal mid-turn now queues one for the next turn too, as the server's does.
  - Impact check:
    - The membership check is read only at the `/6` estimate's last read; a replan there is one more pass, which the budget already covers, as each such pass follows a removal or Undo the lead has not yet planned around.
    - `seenRemoved` only adds to what `forgetIfHidden` forgets; selection and hiding still use the current read, so it cannot make the lead cite a removed photo or hide a restored one. It lasts one turn.
    - Searched `readBatch()`: seven calls. Lot formation's count check and stale-reply re-read, the no-note lot check, the first publication read, the re-read after a write refused for a removal, the re-read when the estimate check finds a removal, and the estimate's last read. Only the last decides a write without planning the lot again, so only it needed the membership check.

- **2026-12-07, review round 21** (at `fe94007b`): two important findings in the lead and four in the sequence world.
  - Lead, one rule broken in two places: the lead used one record of removal both to decide what a removal made stale and to plan new writes.
    - A removal seen only by the turn's opening read, undone before the publication read, left the identity and estimate the removal made stale in place.
    - A photo a note fetch found removed stayed excluded after a later read listed it again, so the lead wrote the stand-in count.
    - Fixed by keeping the two apart: every read and fetch adds to the turn's removal history (`observe`), which only decides what is stale, and a read that lists a refused photo's readings again restores it for planning. Regressions check what was written; both are RED on the previous lead.
  - World: rounds 19 to 21 all found mid-turn timing cases, and checking the world against the server code surfaced four more fixture gaps. Mitch chose to fix the lead findings, record the world gaps for follow-up and move to merge: #398 (`/7` currentness), #399 (Undo and `/7` correction notices), #400 (oracle exemptions scoped too wide), all Medium, and #401 (lot formation outcomes), Low.
  - Impact check:
    - Searched `removedNow` (13 uses): recording (`listed`, the fetch refusals while examining photos), the fallback and sealed-note checks, `isHidden`, the `/7` unlisted fetch and the estimate check. `observe` only deletes from it when a read lists the photo's readings, which means the photo is live; each reader then treats it as live, which matches the server.
    - `seenRemoved` is read only by `forgetIfHidden`, which only forgets; it now also takes the opening read and every later read.
    - Searched `readBatch()` and the opening `view`: all eight reads go through `observe`.

- **2026-12-07, review round 22** (at `acb3b573`, the lead fix only): two important findings, the fourth round in a row of the same class.
  - Undo after the identity was written, restoring a photo the identity had left out because its note fetch found it removed, still let the estimate state the stand-in count: the last read's check compared members, which had not changed, and not what the lot would now be planned from.
  - A removal seen by a retry's opening read was not counted for a saved identity whose estimate had failed, because its readings were not yet published.
  - The rule all four rounds broke is "Check the whole plan before a write": the last read before the estimate now rebuilds the readings the lot would be planned from and compares them with those it was planned from (`selectedFrom`), and a reading any saved identity cites counts as listed before. Regressions for both are RED on the previous lead.
  - The fix broke "a capped /6 lot whose other photo a note check finds removed keeps its estimate": its scripted server kept listing a removed photo's reading while refusing its fetch, so each pass restored it. The server hides a removed photo's observations from every batch read, using the same removal check as `fetch_evidence` (`capture/evidence-observations.ts`, `leadBatchView`; `agents/tools/brief-read.ts`, `withoutRemovedMedia`; `agents/tools/handlers.ts`, `refuseRemovedVersions`). The `removing` test helper now does the same, citing that code; all 16 tests using it pass.
  - Impact check:
    - Searched `selectedFrom`: set once per pass from `live`, recorded with the identity, and read by `selected` and now the last-read check. The check runs only before a `/6` estimate; a mismatch is one more pass, bounded by the retry budget.
    - `noteDropped` keeps readings left out for a changed or unread note out of the comparison, so they cannot cause a pass each time.
    - Searched `identityPublished`: `citedBefore` reads the cited ids from its keys at the start of the turn; it only adds readings `observe` may count as removed, and `forgetIfHidden` only forgets.
    - Searched `removing(`: 16 callers, all in scenario tests; each passes on the faithful view.

- **2026-12-07, post-merge review** (of the squash commit `a2c3fb4e` on `interactive-app`): three important lead findings and one minor tooling finding. Mitch chose to record them for follow-up rather than fix them.
  - #410 and #411 are further cases of "Check the whole plan before a write" from rounds 19 to 22: a later lot planned from a read taken before an operator edit, and a `/6` note correction landing before the estimate's last read.
  - #412 is a different class: a removal one read saw is not carried forward, so Undo before the lot is revisited leaves its identity and estimate stale.
  - #413: the known-issues check reads its own test fixtures as live TODOs, so closing #386 fails it.
- **2026-12-07, sync and archive:** `skip_specs`, so there was nothing to sync. Mitch chose how to close the two delivery boxes that were not done as written:
  - The PG and process tiers did not run on PR-A's candidate. The box now records that, the two tier tests #357 fixed, and the passing run on `interactive-app` at `f4ed883c`.
  - No review round came back clean. The box now records the rounds, the fixes, the KI entries for what was left and Mitch's decision to merge.
  - Every open item below has an open register entry. The design's open risks are covered by #389 (fewer citations) and #393 (staleness the lead is not told of); a lot left pending by a photo never restored is a chosen trade-off, not a defect.

## Open items

Open at archive, each with its entry in the register ([docs/KNOWN_ISSUES.md](../../../../docs/KNOWN_ISSUES.md)):

- [#394](https://github.com/MitchReyno/InvenTree-Importer/issues/394) (Medium): The synthetic lead can send a stand-in count over an operator edit it has not seen.
- [#393](https://github.com/MitchReyno/InvenTree-Importer/issues/393) (Low): The synthetic lead keeps an identity made stale without a notice.
- [#389](https://github.com/MitchReyno/InvenTree-Importer/issues/389) (Medium): Notes delivered after sealing cannot be cited.
- [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386) (High): `/6` proposals are kept on a lot set that has moved.
- [#387](https://github.com/MitchReyno/InvenTree-Importer/issues/387) (High): A lot's estimate can come from a removed photo or a corrected note.
- [#396](https://github.com/MitchReyno/InvenTree-Importer/issues/396) (Medium): A delivered photo removed before the synthetic lead reads it is never read after Undo.
- [#398](https://github.com/MitchReyno/InvenTree-Importer/issues/398) (Medium): The synthetic lead's sequence world models `/7` proposal currentness too narrowly.
- [#399](https://github.com/MitchReyno/InvenTree-Importer/issues/399) (Medium): The synthetic lead's sequence world does not send Undo or `/7` correction notices.
- [#400](https://github.com/MitchReyno/InvenTree-Importer/issues/400) (Medium): The synthetic lead's sequence oracle exempts more than the cases it names.
- [#401](https://github.com/MitchReyno/InvenTree-Importer/issues/401) (Low): The synthetic lead's sequence world always forms lots as asked.
- [#397](https://github.com/MitchReyno/InvenTree-Importer/issues/397) (Low): A note corrected back to its sealed text does not bring a settled synthetic lot back.
- [#395](https://github.com/MitchReyno/InvenTree-Importer/issues/395) (Medium): `App.test.tsx` cannot find the Settings back link from a batch Review route.
- [#391](https://github.com/MitchReyno/InvenTree-Importer/issues/391) (Medium): Intermittent failure in `session-effort.test.ts`.
- [#392](https://github.com/MitchReyno/InvenTree-Importer/issues/392) (Medium): Intermittent failure in `shared-vm-codex-catalog.test.ts`.
- [#410](https://github.com/MitchReyno/InvenTree-Importer/issues/410) (Medium): A later synthetic lot publishes from a batch read taken before an operator edit.
- [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411) (Medium): A `/6` note correction can slip through the synthetic lead's last estimate check.
- [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412) (Medium): A removal the synthetic lead saw is lost if Undo lands before the lot is revisited.

Closed since the post-merge review:

- #413: closing #386 failed the known-issues check on its own test fixtures. Fixed by #354, which moved the register to one file per entry.
