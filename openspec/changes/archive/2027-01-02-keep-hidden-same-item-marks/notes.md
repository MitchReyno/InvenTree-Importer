# Notes

## Scope and bar

In scope: every operator command that moves a region or changes a mark, and the Map's alert, as the proposal says. Non-goals: how a lot's count treats hidden regions, the agents' own commands, and the page's general message after a lost answer.

A finding blocks when an operator can reach it in normal use, with one client or two, and it loses or wrongly changes a mark or a region's lot, or leaves them unable to choose again.

## Decisions and departures

- 2027-01-02T02:30+11:00, task 1.2: the head rule (DR-1) settles a case the owner's decision leaves open, a shown region that isn't the head. It moves alone, because the operator has just parted it from the region the hidden ones are marked with.
- 2027-01-02T02:30+11:00, task 1.4: the page never took a batch whose regions changed at the same capture revision, so "choose again" would have been refused each time. DR-6 now covers it.
- 2027-01-02T02:30+11:00, task 1.3: the split check was first planned for the groups of named regions only. It now covers every region the lot shows, which is simpler and also catches an unmarked region restored meanwhile.
- 2027-01-02T02:30+11:00, task 1.2: moves, splits and merges by the operator now refuse a lot over 100 regions (DR-8). Only the lead session's commands checked this before.

## Pre-review impact check

Before round 1, 2027-01-02T02:47+11:00. Every reader of `same_item_as` was searched for (`same_item_as`, `sameItemAs`, `lotItemCount`, `readEvidenceObservations`):

- The Map, its count and `useRegionChoice` read the head the same way as a marked first region. `SameItem` compared only the region's own mark, so it now asks whether the two show as one item.
- `brief-removal.service.ts` drops a link to a hidden observation from a frozen brief, and `estimate-evidence.ts` digests the mark with the regions shown. Both already changed when a photo was deleted.
- Every place that orders two reads of a batch was listed (`isNewer` in `Batch.tsx`, `newest` in `usePreviewedCommand.ts`). A save's reply could also overwrite a later cached read of the same revision, so it uses the same rule now.

What was tried against the change:

- The first region hidden, another hidden, both hidden; the head or another region moved, marked, unmarked, suggested, split and merged; out of any lot and back.
- A photo deleted or restored before the choice, between the choice and the save, and racing the save in PostgreSQL. A choice sent again on the newest revision after a conflict. By reading only: a resend with the same key is answered from its stored reply, before this check.
- Each of four rules was removed from the server in turn, and the seeded test failed each time. With the page's rule for reads removed, the refusal and split tests fail.
- A lot filled to 100 regions by hidden ones.

## Review rounds

Round 1, 2027-01-02T02:51+11:00, Codex `gpt-6.3-astra` on `f87a15568`: two blocking, three not. All fixed.

- Blocking, pre-existing: a split parted a hidden region from the named one when that one's photo was deleted after the preview. The named regions must now be exactly those shown.
- Blocking, introduced: the Map could send a restored region in `shown` before its media read drew it. DR-6 has the rule.
- The alert for a removed mark cleared when the group's head changed. DR-7 has the rule.
- An `observation` edit could still move an existing region unchecked. The contract no longer allows it.
- The page's sequence fake moved hidden regions on a move to the same lot, which the server doesn't.

Impact check of the fixes: every sender of `kind: 'observation'` was listed, and none gives both a region and a lot. Readers of `placed` were the split only; a merge names every region of its lots, hidden ones included, so it has no such check. The batch and media reads were compared: both leave out exactly the regions on deleted photos, so a region is undrawn only while one read is behind. The lot's own list, the unassigned list and the split dialog draw from the batch alone.

Round 2, 2027-01-02T03:04+11:00, Codex `gpt-6.3-astra` on `e34a6e14f`: one blocking, four not. All fixed.

- Blocking, pre-existing: the lists of observations moved a marked region without saying that it was marked. This is round 1's second finding again, so the shared rule was written down instead of patching the one list: what a command sends as shown is shown at the control that sends it. The owner's coordinator agreed to the added line. It is tested at every sender (the Map, both lists' moves and suggestions) and at the split dialog, which ends marks without sending what was shown.
- A command that failed after the batch showed its change still raised the Map's alert. DR-7 has the rule.
- The page's fake didn't raise the batch's revision for a mark that changes nothing. One fixture put a deleted and a visible region on one photo, and another put regions outside their photo.

Impact check of the fixes: the senders of `shown` were listed by searching for `shownRegion(` and for every edit kind that takes it. `ObservationMove` is used only by the two lists. A merge parts nothing. `SearchablePicker`'s new `describedBy` is added to its status line, and no other caller passes it.

Own pass before round 3: taking the line away from each of its seven controls in turn failed a test each time. Taking an agent's revised reading keeps the region's ID, lot and mark, so it needs no line. A pair parted in the split dialog and put together again loses the line. A region with no mark, or whose only pair is on a deleted photo, shows none.

Round 3, 2027-01-02T03:27+11:00, Codex `gpt-6.3-astra` on `b618901ad`: two blocking, four not. All fixed.

- Both blocking findings, pre-existing, were the rule of rounds 1 and 2 again: the offer to finish a new lot's move didn't say which mark it ends, and two pairs with the same reading were described by the same name. The coordinator agreed to one hook that owns what is sent and what is said (DR-6) rather than two more patches.
- Introduced: the split dialog kept its line after the new lot a region was sent to was removed, and the page's fake raised the revision for a mark of a region with itself.
- Pre-existing: a page fixture's regions didn't fit its photo, and the fixture page kept marks between lots.

Impact check of the fixes: every reader of `shownRegion`, `observationNames` and the Map's `label` was listed by search. Numbering every repeated name changes the first of them from "Reel" to "Reel (1)" in the lists and the split dialog. Working through the split also found that two regions part when the one both are marked with goes elsewhere, which the line now says.

The coordinator set the bar for round 4: it blocks only on a mark or a region really being lost, or changed unseen, in normal use. What is left of this class after that is filed as pre-existing.

Round 4, 2027-01-02T03:54+11:00, Codex `gpt-6.3-astra` on `cf196bc90`: one blocking by its own count, two not.

- Pre-existing, Medium, left open as #1851: accepting a suggested region doesn't say which lot it leaves. It is the same rule once more, for the lot rather than the mark. The coordinator had decided that what was left of this class after round 4 is filed, because the change is already better than `main` without it.
- Introduced, fixed: a page test's second move got no answer, so it never showed that choosing again saves.
- Pre-existing, fixed: the fixture page gave a new observation another one's mark.

Round 5, 2027-01-02T04:03+11:00, Codex `gpt-6.3-astra` on `138a62b68`: none blocking, three Low, all fixed.

- Introduced: a page test's batches didn't list the lot's observations on the lot.
- Pre-existing: the fixture page gave a new observation an agent's session, and the photo fake answered for photos it wasn't asked about.

`main` then took client level 24 (#1845), so this change's is 25. It also made a delete carry the effect it was confirmed with, so the sequence test's delete does, and confirms again when a racing save changed it.

Round 6, 2027-01-02T04:30+11:00, Codex `gpt-6.3-astra` on `1cef3532e`: none blocking, three Low, all fixed.

- Introduced: the choice's sequence test expected a refused choice to be told for ever, though the page drops it once the region is where it asked. About one sequence in 15,000 failed on correct code.
- Introduced: a page test's marked regions weren't edited, and its lot had no set version.
- Pre-existing: the fixture page kept the old revision of what it moved or marked. A mark now also asks for the lot to be looked at again, as on the server.

Round 7, 2027-01-02T04:43+11:00, Codex `gpt-6.3-astra` on `33e7c56d4`: none blocking, four Low, all fixed.

- Introduced, in round 6's fix: the fixtures gave a lot's set version the batch's revision. It is the lot's own count of regions joining or leaving.
- Pre-existing: a new lot on the fixture page copied the first lot's regions, a page test's move for a new lot didn't move the region, and its photos lacked required fields.

Rounds 4 to 7 all found fixtures cast past the contract. That test file's batches and photos are now built by one helper each, which the contract checks.

Round 8, 2027-01-02T04:57+11:00, Codex `gpt-6.3-astra` on `429d3ae33`: none blocking, three Low, all fixed.

- Introduced: a page test's new lot had a note older than the batch it was added to, and the fixture page's IDs ran out of digits at its 40th lot.
- Pre-existing: that page test's first region was in an operator's lot without the operator having put it there.

Round 9, 2027-01-02T05:05+11:00, Codex `gpt-6.3-astra` on `554b36d2e`: none blocking, one Low, fixed. Introduced: the fixtures said an operator's own lot was edited by the operator, which the server says only of an agent's.

`main` then took client level 25 too (#1854), so this change's is 26.

The full integration run on `554b36d2e` found one test that still corrected a region and placed it in a lot in one edit, which an edit no longer does. The page never sent that. The test now only corrects it.

Round 10, 2027-01-02T05:25+11:00, Codex `gpt-6.3-astra` on `bb89513cd`, the head that merged in #1843: none blocking, one Low, introduced and fixed in the archive's pull request. A page test's photo read left out the deleted photo, which the server lists apart.

Archive, round 1, 2027-01-02, Codex `gpt-6.3-astra` on `1b056cc31`: none blocking, two Low, both introduced and fixed: the page test's deleted photo cited no server code, and this record was missing.

- **Impact check:** the overlap check, links to the change's old path, and each synced requirement against the merged code.
- **Tried:** a stale batch revision, which is refused before the region check and also drops the choice, and a photo's ID, label and preview before and after it is restored.

Archive, round 2, 2027-01-02, same reviewer on `a2ebe60e6`: one blocking, introduced and fixed. The requirement on saying which mark a move ends also took in "Not the same item", which removes the mark itself and doesn't name the other region to a screen reader. It now covers moves, as decided and built.

- **Impact check:** each control the requirement lists against the components that render `SameItemNote` or pass its `describedBy`.

Archive, round 3, 2027-01-02, same reviewer on `4e888c3f7`: no findings. CI then refused the archive's Done without its merged pull request and acceptance, which the metadata now names.

## Open items

- Pre-existing: #1851, accepting a suggested region doesn't say which lot it leaves.
