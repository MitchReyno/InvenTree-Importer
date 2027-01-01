# Design

"Shown" means on a photo that is not deleted. "Hidden" means on a deleted photo.

## DR-1: A group has one head, and hidden regions stay with it

Marks are stored flat: each names its group's first region. The **head** of a group is its first region when that is shown, and otherwise its oldest shown region. Every rule uses the head:

| The operator…          | The head                                                         | Another shown region              |
| ---------------------- | ---------------------------------------------------------------- | --------------------------------- |
| moves it               | Hidden regions go with it. Shown ones stay, and their marks end. | Only it moves, and its mark ends. |
| marks it the same as…  | Its whole group joins the other group.                           | Only it joins the other group.    |
| says it isn't the same | Nothing: no mark is shown on it.                                 | Its mark ends.                    |

For shown regions this is what happened before. A hidden region is never left alone: it stays in the head's lot and group.

Moving hidden regions with any shown member was rejected. They would have to be marked again under the region that left, although the operator separated that region from the one they name.

## DR-2: The page shows the head

When the first region is hidden, the read names the head in `same_item_as` instead of leaving the mark out. Otherwise two shown regions of one item look unrelated, and moving one ends a mark the operator can't see. It also counts that item once, as the mark says.

## DR-3: Out of any lot

A head moved out of any lot takes its hidden regions too, and they keep their marks. So a mark now also holds while both regions are in no lot. Two shown regions can't get there together, because only one moves at a time. The Map offers "Not the same item" there too, for a pair whose photo is restored later.

## DR-4: A move or mark says what was shown

`observation_move` and `observation_same_item` require `shown`: the region's lot, and the shown regions of its group, itself included. A mark also requires the same of the other region. Accepting a suggested lot sends it too.

The server reads the group in the write's transaction, under the batch's lock, which deleting and restoring a photo also take. When the lot or the set of shown regions differs, it refuses with 409 `region_changed` and nothing is applied. A hidden region isn't compared, since the operator couldn't have seen it.

Revisions are not sent. Any capture edit raises the batch's revision, which is checked first, so only photos can change a group without being noticed.

Sending the media revision was rejected. It would refuse a move after every upload and crop.

An `observation` edit could also move an existing region, without saying what was shown. The page never did, so the contract now takes a lot only for a new region.

## DR-5: Splits

A split names the regions each new lot takes. Hidden regions follow their head, and one marked with no shown region stays on the lot that was split, as before. The regions named must be exactly those the lot shows. One that isn't named was restored meanwhile, and one named that no longer shows was deleted, so its head is not known. The split is refused as `region_changed`, and the dialog reads the lot again and asks where each goes, as it does when the lot's regions changed. A split that names no region leaves them all on the lot, as before. No contract field is needed. A merge moves every region of its lots, so no mark ends.

## DR-6: What the operator sees

After `region_changed` the page says that the region or its photos changed, and reads the batch again. The choice is then dropped by the rule #1710 added.

The page used to take a read only at a higher capture revision, which deleting or restoring a photo doesn't raise. It would then never show the restored region, and every new choice would be refused again. So it also takes a read at the same revision whose regions differ, made after a later event. A split, merge or bulk edit compares its reads the same way.

The Map draws a region from two reads, the batch and the media, which can land apart. Until the media read has every region of a group, the Map offers no move or mark of it, because the operator can't see all it would affect.

Every control that moves a region says which mark that ends, and is described by it: the Map on both regions of a pair; the two lists of observations, the split dialog and the Map's offer to finish a new lot's move with "Same item as X. Moving it ends that." The lists never said that a region was marked, so a mark could end from there unseen. Regions on deleted photos go along, so they aren't named.

`useShownRegions` is the only source of `shown`. It gives a control what to send, the names to say and the id that describes it together, and nothing at all while a region of the group isn't on the page. A policy test refuses any other reader of what the batch shows of a region, apart from the module that only compares. Patching each control was rejected: three reviews in a row each found another control that sent what it had not said.

Names come from `distinctNames`, which numbers every region whose reading repeats, so two pairs of identical bags can be told apart. The Map numbers the regions it draws, and the lists number the whole batch. A lot made from a region takes the reading without the number.

In a split, two regions stay one item only in the new lot of the region their marks name. The dialog works out where each goes with the function that builds the command.

## DR-7: The Map's alert

The alert keeps what its command asked for. Once the batch shows that, the alert is cleared for good, so it does not return if the region changes later. That holds from when the command was sent, so a command that fails after the batch showed its change raises no alert. A removed mark shows once a region it was marked with shows apart from it. Being shown alone, or as the head, can also come from a deleted photo.

## DR-8: A lot's limit counts hidden regions

An operator's move, split or merge can now carry regions that don't show, so each checks the limit of 100 regions a lot, hidden ones included. Otherwise restoring a photo could put a lot over what the batch's contract allows.

## State

| Field                                       | Meaning                                         | Set by          | Cleared by                                                                         | Read by                                      | Invariant                                             |
| ------------------------------------------- | ----------------------------------------------- | --------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------- |
| `capture_evidence_observation.same_item_as` | The first region of the group showing this item | "Same item as…" | "Not the same item", and any command that leaves the two regions in different lots | The snapshot, the lot's count and every move | Flat, and both regions are in one lot or both in none |

No field is added.

## Verification strategy

Core flow `review-map`: `intake-server/src/capture/evidence-observations.integration.test.ts` already moves and marks regions, and now sends what was shown. A seeded PostgreSQL test has two clients move, mark, unmark, delete and restore, with events between a choice and its save. It checks after every step that hidden regions stay with their head and that no mark ends unseen. The page's seeded test follows the same server rules.
