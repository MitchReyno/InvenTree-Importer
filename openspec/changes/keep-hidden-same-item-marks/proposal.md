# Change proposal

## Problem and intended outcome

A region can be marked the same physical item as another. When one of them is on a deleted photo, Review hides it but it keeps its mark. Moving or marking the region that still shows can then end or change that mark without saying so ([#1711](https://github.com/MitchReyno/InvenTree-Importer/issues/1711)). Another client can also restore the photo between the operator's choice and the save, so a region they never saw is affected.

The Map also keeps saying that a region could not be moved or marked after the batch shows that it was ([#1712](https://github.com/MitchReyno/InvenTree-Importer/issues/1712)).

A same-item mark should never change or end without the operator having seen what it affects.

## Change identity and linked items

- Canonical change name: `keep-hidden-same-item-marks`.
- Related: #1710, which made the page drop a choice once its regions change. #1720, which is about the words for another refusal after a photo is deleted.

## Current behavior and evidence

- `dropBrokenSameItems` in `intake-server/src/capture/evidence-observations.service.ts` ends every mark whose two regions are no longer in one lot, including one on a deleted photo.
- `readEvidenceObservations` leaves out a mark whose first region is on a deleted photo, so two regions that still show look unrelated although both are marked the same item as it.
- Deleting and restoring a photo raises only the media revision, so the capture edit's revision check does not notice it.
- `moveRegion` and `markSameItem` in `frontend/src/components/review/ReviewMapStage.tsx` set an alert that only the next Map command clears.

## Scope and non-goals

In scope: every operator command that moves a region or changes a mark. These are a region's move, an accepted suggestion, "Same item as…" and "Not the same item", and a lot split or merge. Also the Map's alert after a move or mark.

Out of scope: how a lot's count treats regions on deleted photos, the agents' own commands, and the page's general message after a save whose answer was lost.

## Reuse and dependency assessment

External packages don't apply. The page's existing comparison of a region's lot and group (`regionPlace`) is moved to contracts, and the server makes the same comparison.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `review-workspace`: what moving and marking do to regions on deleted photos, when they are refused, and when the Map's alert ends.

## Impact and dependencies

Contracts, intake server and frontend. Moves and marks now carry what the operator was shown, so the client level rises by one. No migration, and no stored row changes meaning.

## Open decisions and assumptions

The owner decided on #1711 that a region whose photo is deleted moves along and keeps its mark, and that a marked region that shows stays behind, as before.
