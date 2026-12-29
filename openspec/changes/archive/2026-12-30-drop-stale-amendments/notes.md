# Implementation notes

PR-A ([#1587](https://github.com/MitchReyno/InvenTree-Importer/pull/1587)) delivered the drop, its notices and the brief entry. PR-Z syncs the specs and archives the change.

## Changes to the plan

None.

## Decisions made during implementation

- **2026-12-29T18:23+11:00, task 1 (Mitch's decision, 2026-12-29):** drop a stale amendment, and tell each agent that may propose the next identity of the drop, the stale value and why. The alternative was to keep the hold and wake Research to replace the amendment.
- **2026-12-29T18:23+11:00, task 1:** the value is given in the brief, with the item pointing to it, so deleted evidence is withheld in one place at every read (DA-3).

## Unexpected challenges

- **2026-12-29T18:23+11:00, task 1:** the lead's waiting item made an idle lead show as waiting for value notices to settle. `noticesSettling` now counts only value notices.

## Review findings

- **Round 1 (`9aa9b7e95`), Introduced and fixed:** the brief followed an amendment only one output deep to deleted evidence; an observation that only left the lot was told as deleted evidence; a note replaced under both the amendment and Examine's identity started a search; a fixture, a pinned count and the design's account of a search in flight were wrong. Following outputs at any depth also fixes [#1526](https://github.com/MitchReyno/InvenTree-Importer/issues/1526) (Pre-existing).

- **Round 2 (`c3cd463a8`), Introduced and fixed:** an amendment on a set of observations could be given after one of them moved and its photo was deleted. As this was the second round to find a way past the check, the rule was reversed: an amendment's value is given only when everything behind it can be checked, and the entry says when it isn't. The coordinator agreed this on 2026-12-29, over keeping each amendment's observations. Also fixed: the wording for changed observations, and a list carried over between two operator corrections with one revision. Not changed: Check again still searches when Examine's identity rests on a replaced note, as it did before, because the operator asked for it.

- **Round 3 (`d90bac6be`):** a pinned amendment citing a message was given while its dropped entry was withheld (Pre-existing, fixed: once it is stale both follow one rule). Restoring deleted evidence turned the reason into changed observations (Introduced, fixed: the item says it was one or the other). A test used an amendment the contract refuses (Introduced, fixed). An unread merge notice quotes the amendment's summary (Pre-existing, #1592).

- **Round 4 (`988ff8848`), nothing blocking, all Introduced and fixed:** a set that gained an observation since could be called deleted evidence instead of unchecked; an amendment giving only match notes was told with no field, so `match_notes` is now one; the removal test used amendments resting on facts, which publishing refuses.

- **Round 5 (`d0d30e7f1`), nothing blocking, both fixed:** an observation that joined an identity's lot after it was published counted as evidence behind it (Pre-existing check, now used by this change); what the identity kept decides instead. The tests staled an amendment on its own by hand; they now answer a question about Research's work, which is how an operator does it.

- **Round 6 (`0bbd4958c`), nothing blocking, both fixed:** an amendment citing a set that still held a photo deleted before it was published was told as deleted. Now only evidence an output names, or that an identity kept, counts as known to be deleted; a lot's present set only makes it unchecked. A test listed a field its amendment didn't give.

- **Round 7 (`5bbe6680b`), Introduced and fixed:** a drop while another amendment's question was open, with InvenTree unavailable, left a question that could be neither answered nor checked again. Check again now waits only for a question asked of the identity the lot has now. Processing shows each dropped amendment's lot and why it went stale.

- **Merge with `revalidate-stale-lots-in-session` PR-B:** the revision now counts what the identity says, so a drop that adds nothing to it keeps the revision and Research's match notes, and still searches again. An identical identity from Examine stores nothing even while an amendment is stale: storing it dropped every amendment with nobody told, and Match drops the stale one alone.

- **Round 8 (`513cbdcc3`), both Introduced and fixed, both from a drop that keeps the revision:** a session that had finished with the dropped amendment pinned was left as it was, and could take no further turn; it now starts again. A replacement waiting to be applied is still applied then, while the spec said it is always superseded; the spec now says superseded only when the identity changes, as the revision counts what the identity says. Shared rule: an unchanged revision no longer means the same amendments, so whatever depends on which amendments there are compares pins or the search generation. Every reader of `identity_revision` was checked against it: queueing, claims, Start and replacement take pins from the current identity, validation and approval compare the search generation, and only finished work was missed (round 9 found a second path to it).

- **Round 9 (`ed94c75a0`), Introduced and fixed:** recovering a failed group still counted work pinned to a dropped amendment as finished, when the drop was settled between the failure and the recovery. This was round 8's cause again, so the rule moved into `finishedIn` (`lot-work.service.ts`), the one check for finished work. The coordinator agreed this on 2026-12-30, over advancing the identity revision at every drop, which would lose Research's match notes and finished output each time.
  - **Readers of `finishedIn`** (search: `git grep finishedIn`): Match's settlement of a kept outcome, for ready work and for work already under the outcome (`reconcileOutcomeStages`); recovery of a failed group (`settleFailedGroup`); and a group whose turn ended with a lot still held (`retainHeldLotWaits`). All follow the rule now.
  - **Paths that decide "finished" without it** (search: `'ready'` and `'finished'` in `agents/session` and `processing`): a turn that ends makes its job `ready` (`session-transition.service.ts`, `turn-claim.service.ts`), and the step counts and Match's waiting counts read that state (`steps.ts`, `match/work.service.ts`). Match's settlement of the drop corrects that state in the transaction that keeps the outcome. `selectInForceLotProposal` is read only by `finishedIn`; `selectLotProposals` and `selectCurrentLotProposals` ask whether an output still holds, which a drop at a kept revision doesn't change.
  - **It ends:** the new attempt is pinned to the identity as it is, so each drop restarts a stage once. A rerun that fails keeps the limit on retries: requeued once, then Failed until Start fresh. A lot whose group had already failed once therefore reads Failed when the drop comes before the recovery.

- **Round 10 (`ab7d84f2d`):** nothing against `finishedIn`. A waiting amendment reached before the drop is superseded, while round 8's scenario promised it is always applied (Introduced by the spec; the behaviour is Pre-existing). The coordinator chose on 2026-12-30 to correct the spec rather than keep such work waiting: Research is told and publishes again, so nothing is lost. Also fixed: the tests end a turn through `setSessionState`, and a test type has a name.

- **Merge with #1602 (work an operator's correction still covers):** it keeps work only while the correction is unchanged, and a drop counts as a change, so an amendment waiting to be dropped would have stopped the lot's work and staled its outputs whenever Examine named the lot again (Introduced by the merge, fixed: `correctedIdentity` says separately whether the operator's own word changed). Work pinned to the dropped amendment is kept only until the search, which starts it again through `finishedIn`. Two tests cover the order, for a session that began with the amendment and for the one that gave it, and `intake/dropped-finished-work` now also runs on a corrected lot, with Examine naming it at any point and both sessions told of the drop.

- **Round 11 (`6d86b6b74`):** a drop's notice has no reader when Research finished the lot and its group then failed. The coordinator chose on 2026-12-30, from Mitch's decision that every agent that may propose a new identity hears of the drop, to let it wait until Research starts again, if that session gets the drop before it can publish. It didn't when Match started it for a new identity: only an unread notice said so (Introduced, fixed: the brief now lists a drop also under an earlier identity). That no notice reaches such a lot is Pre-existing, shown by a test on `main` at `c657c5e95` with a count correction (#1604). Check again's refusal before the sweep is Pre-existing, by reading (#1605).
  - **Readers checked** (search: `git grep droppedAmendments`, `git grep dropped_amendment`): only the brief calls it, for Examine and Research. Its entries all pass `withoutRemovedMedia` on every read, so a value from deleted evidence stays withheld.
  - **Sequences:** each random case now drops its database before the next, so a deep run no longer fills the shared test server.

- **Round 12 (`cbd29eaf5`), both Introduced and fixed:** when Examine named a corrected lot between Check again dropping an amendment and that search settling, work that began with the amendment no longer counted as resting on the correction, and its outputs and the other amendment were marked stale. `workRestsOn` now also takes amendments the lot's searches have carried on its current identity. Only `onLeadIdentity` reads it (search: `git grep workRestsOn`). The random sequence now also checks that no output or amendment that nothing changed goes stale. The main spec still said every other notice wakes a session, which the lead's context-only item doesn't; the delta says so.

- **Round 13 (`8406cbe3d`), all Introduced and fixed:** a batch's first Examine lead, created after the operator had replaced a corrected lot's identifiers, wasn't given a drop told only to Research. The list was tied to who had been told, as in round 11, so it no longer is: a brief lists every drop of its lots that any session was told of. Deleting evidence later changed the reason a drop was listed with; the reason told now stays. Processing showed only the amendment's summary, and now adds the MPN and manufacturer.

- **Merge with #1606 (answer notices):** no interaction. An amendment's evidence never includes a quantity, and an answer's notices are separate items from a drop's.

- **Round 14 (`49f7f8677`):** nothing meets the bar; two others. Fixed (Introduced, a test only): the queue test for finished work kept an identity in Match that its case didn't have, so it missed a rule that ignores the amendments the identity still holds. Declined: `finishedIn` doesn't ask whether a departed pin rests on a moved Match outcome. Publishing refuses an amendment that rests on the lot's `research/1` or `images/1` (`restsOnLotOutput`), so none can.

- **Round 15 (`796c09224`):** nothing meets the bar. Two claims in round 14's note said too much and are corrected above.

- **CI on `796c09224`, Introduced and fixed:** a brief asked for the lead's job, its lots' Research jobs and what they were told in three statements, which took the browser's reads over their query limit. `toldStale` now finds the jobs itself, in one joined read listed in `table-ownership.json`. The unit tests also ran too little of `stale-amendments.service.ts`, so telling the sessions has one now.
  - **Readers of `toldStale`** (search: `git grep -i toldStale`): only `droppedAmendments`.

- **Round 16 (`a967ed385`):** nothing meets the bar; three others, all Introduced and fixed. A Research brief also looked up the drops the lead was told of for other lots, before leaving them out. A test gave an amendment that cites no observation the reason of one that left the lot. Processing said evidence "left the lot" when it was deleted; the shared wording in `examine-fields.ts` now covers both, as the server's does. A feature test now opens a session's brief with one amendment given and one withheld.

- **Round 17 (`9113933e6`):** nothing meets the bar; two others, both Introduced, in test fixtures only and fixed in PR-Z. The feature test's brief counted no entry in its Match section though it held two, and a match-notes test put an amendment under a lot its proposal didn't name.

- **Merge with #1611, #1614 and #1617:** no interaction. The patch was unchanged by `git range-diff`.

- **PR-Z round 1 (`daf3c391f`), all Introduced and fixed:** the sentence added while syncing, that a replaced identity tells no drop, also covered an identity from Examine that replaces nothing because the operator's correction stands. The spec put the unread notice in the brief, and it is in the inbox. The two fixtures were still briefs the server can't give: one had no Match entry or values, the other listed another lot in a Research brief. How a brief names a lot, written twice, is now one function with its own test.

- **PR-Z round 2 (`9310fb112`), in the spec, Introduced and fixed:** the scenario for a waiting amendment didn't say that the drop has to change what the identity says. The next scenario covers a drop that doesn't. Four more were in the feature test's brief, all fixed: Match's generation and merged fields, the values' references, the time it was queued, and a photo's second observation. As both rounds found ways that one hand-written brief differs from the server's, the coordinator narrowed the bar for a fixture on 2026-12-30: it blocks only if it breaks the contract, counts its sections wrongly or could hide a display defect.

- **PR-Z round 3 (`b1acda8da`), Introduced and fixed:** the answer scenario said the lead stays idle without saying that Examine's work didn't rely on the question. Every new scenario was then checked for a missing condition: two more assumed that only the amendment went stale, and now say so.

- **PR-Z round 4 (`f6f7ef1e1`), Introduced and fixed:** two promises in `processing-match` now say that the new match has to let Research run, and one scenario that the waiting amendment itself stays current.

## Open items

All are in merged behaviour, none was introduced by this change, and each issue owns its fix.

- [#1604](https://github.com/MitchReyno/InvenTree-Importer/issues/1604) (Medium, Pre-existing): a notice to a finished lot whose group then failed goes unread.
- [#1605](https://github.com/MitchReyno/InvenTree-Importer/issues/1605) (Low, Pre-existing): Check again is refused while a stale amendment waits for the sweep beside another's question.
- [#1592](https://github.com/MitchReyno/InvenTree-Importer/issues/1592) (Low, Pre-existing): an unread identity notice still quotes an output whose photo was deleted.
- [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525) (Pre-existing): a set's earlier observations aren't kept, so the brief withholds some amendments whose evidence is still there. `link-proposal-sources` records a set's version, not its members, so it doesn't lift this.
- [#1589](https://github.com/MitchReyno/InvenTree-Importer/issues/1589) (Low, Pre-existing): a lot's label and Match keys can still give a brief what was read from a deleted photo.
- [#1584](https://github.com/MitchReyno/InvenTree-Importer/issues/1584) (Medium, Pre-existing): an amendment that opened a match question instead of being merged can go stale, and the question then can't be answered until Check again.
