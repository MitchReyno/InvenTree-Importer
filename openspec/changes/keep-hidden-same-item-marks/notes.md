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

Before round 1, 2027-01-02T02:50+11:00. Every reader of `same_item_as` was searched for (`same_item_as`, `sameItemAs`, `lotItemCount`, `readEvidenceObservations`):

- The Map, its count and `useRegionChoice` read the head the same way as a marked first region. `SameItem` compared only the region's own mark, so it now asks whether the two show as one item.
- `brief-removal.service.ts` drops a link to a hidden observation from a frozen brief, and `estimate-evidence.ts` digests the mark with the regions shown. Both already changed when a photo was deleted.
- Every place that orders two reads of a batch was listed (`isNewer` in `Batch.tsx`, `newest` in `usePreviewedCommand.ts`). A save's reply could also overwrite a later cached read of the same revision, so it uses the same rule now.

What was tried against the change:

- The first region hidden, another hidden, both hidden; the head or another region moved, marked, unmarked, suggested, split and merged; out of any lot and back.
- A photo deleted or restored before the choice, between the choice and the save, and racing the save in PostgreSQL. A choice sent again on the newest revision after a conflict. By reading only: a resend with the same key is answered from its stored reply, before this check.
- Each of four rules was removed from the server in turn, and the seeded test failed each time. With the page's rule for reads removed, the refusal and split tests fail.
- A lot filled to 100 regions by hidden ones.

## Review rounds

Round 1, 2027-01-02T03:15+11:00, Codex `gpt-6.3-astra` on `f87a15568`: two blocking, three not. All fixed.

- Blocking, pre-existing: a split parted a hidden region from the named one when that one's photo was deleted after the preview. The named regions must now be exactly those shown.
- Blocking, introduced: the Map could send a restored region in `shown` before its media read drew it. DR-6 has the rule.
- The alert for a removed mark cleared when the group's head changed. DR-7 has the rule.
- An `observation` edit could still move an existing region unchecked. The contract no longer allows it.
- The page's sequence fake moved hidden regions on a move to the same lot, which the server doesn't.

Impact check of the fixes: every sender of `kind: 'observation'` was listed, and none gives both a region and a lot. Readers of `placed` were the split only; a merge names every region of its lots, hidden ones included, so it has no such check. The batch and media reads were compared: both leave out exactly the regions on deleted photos, so a region is undrawn only while one read is behind. The lot's own list, the unassigned list and the split dialog draw from the batch alone.

Round 2, 2027-01-02T04:10+11:00, Codex `gpt-6.3-astra` on `e34a6e14f`: one blocking, four not. All fixed.

- Blocking, pre-existing: the lists of observations moved a marked region without saying that it was marked. This is round 1's second finding again, so the shared rule was written down instead of patching the one list: what a command sends as shown is shown at the control that sends it. The owner's coordinator agreed to the added line. It is tested at every sender (the Map, both lists' moves and suggestions) and at the split dialog, which ends marks without sending what was shown.
- A command that failed after the batch showed its change still raised the Map's alert. DR-7 has the rule.
- The page's fake didn't raise the batch's revision for a mark that changes nothing. One fixture put a deleted and a visible region on one photo, and another put regions outside their photo.

Impact check of the fixes: the senders of `shown` were listed by searching for `shownRegion(` and for every edit kind that takes it. `ObservationMove` is used only by the two lists. A merge parts nothing. `SearchablePicker`'s new `describedBy` is added to its status line, and no other caller passes it.

Own pass before round 3: taking the line away from each of its seven controls in turn failed a test each time. Taking an agent's revised reading keeps the region's ID, lot and mark, so it needs no line. A pair parted in the split dialog and put together again loses the line. A region with no mark, or whose only pair is on a deleted photo, shows none.
