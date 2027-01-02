# Implementation notes

PR-A delivers listed preview sizes, skeletons and the larger view. Only the sync and archive (PR-Z) remains.

## Changes to the plan

- **2027-01-02T15:55+11:00, task 4 (PR-A):** the lot thumbnails in Changes' "to add" list do not open larger. Each sits in a checkbox's label, so a click on it ticks the lot. The design and the `photo-framing` delta now say so.

## Unexpected challenges

- **2027-01-02T15:55+11:00, task 3:** a retried image must keep its element, or the one that loaded is replaced by another that loads again. `pictureKey` therefore ignores `retry` as well as `size`, and `LoadingImage` keeps a failure by URL so the retry shows the skeleton.

## Decisions made during implementation

- **2027-01-02T15:55+11:00, task 2:** a history photo fits its box from its delivered dimensions. Rejected: keeping `PhotoStage`'s branch for an image of unknown size, whose percentage height did not resolve and cut off tall photos.
- **2027-01-02T15:55+11:00, task 4:** the larger view enlarges a tiny region at most four times at Fit. Rejected: always filling the stage, which shows only blur.
- **2027-01-02T15:55+11:00, task 4:** when a sharper size fails while zooming, the view keeps the size that loaded. It reports a failure only when nothing can be shown.

## Review

- **Scope:** sizes listed by every read of an image, photo-view sizes and cache, `srcset` on every surface, the skeleton, and the larger view from a page, a popover or another dialog.

- **Non-goals:** a size below 320 px, changes to how renditions are made, and larger views for images inside links or checkbox rows.

- **Blocking bar:** a fault an operator meets in normal use: a wrong, missing, cut-off or permanently loading image, a lost click or focus, or a client and server that disagree on sizes.

- **Round 1, 2027-01-02, commit 365e2f7a9 (fresh Opus 5.6 agent):** 0 blocking, 8 non-blocking, all fixed. Kept sizes no longer remount the image, question pictures keep a loaded size as the other viewers do, every surface that opens larger has a test, `sizes` covers narrow screens, and the delta and contracts guide are complete.

- **Round 2, 2027-01-02, commit fa724551c (fresh Opus 5.6 agent):** 0 blocking, 3 non-blocking. The third was a comment on `pictureKey` that claimed too much. Two were new cases of a class round 1 found: a loaded picture lost when another size of it fails. The rule was written separately in `EvidenceViewer`, `ImagePreviewDialog` and `useRetriedImage`, each with its own gaps.

- **Design change after round 2:** `LoadingImage` now owns that rule, so it holds for every image, and the three copies are gone. It also covers images that don't zoom, such as the Continue card's. `onError` now means that nothing of the picture can be shown.

- **Impact of that change:** every `onError` and `onLoad` passed to `LoadingImage` was read: `EvidenceViewer`, `ImagePreviewDialog`, `PhotoStage`, `BatchThumbnail`, `EvidenceTile`, `RegionStage` and the two users of `useRetriedImage`. Each treats an error as nothing to show. The loaded size now lasts as long as the element, so a remount forgets it. The viewer's rail move (#615) and the Capture lots glance crossing the compact width remount one that is showing a picture.

- **Round 3, 2027-01-02, commit 6b460aea5 (fresh Opus 5.6 agent):** 0 blocking, 4 non-blocking. Fixed: a picture that failed earlier shows its skeleton again on return, the delta gives the kept-picture rule to every image, and these notes are complete. Left as a limit: the rail move, below.

- **Round 4, 2027-01-02, commit 915d07be6 (fresh Opus 5.6 agent):** 0 blocking, 4 non-blocking, all fixed. Three corrected these documents and the record on #615. The other was `Pre-existing`: `RegionStage`, `PhotoStage`, `EvidenceTile` and `BatchThumbnail` remembered a failure after moving to another picture, so a picture that came back was never requested again. All four now key it with `useKeyedState`.

- **Round 5, 2027-01-02, commit 546b3ead7 (fresh Opus 5.6 agent):** 0 blocking, 1 non-blocking, fixed. `ImagePreviewDialog` was the last holder of a failure that outlived its picture, and of a zoom that did. Every `setFailed`, `failedSrc`, `failedPreview` and `useRetriedImage` in `frontend/src` has now been checked: each is keyed by its picture or cleared on selection.

- **Full CI, 2027-01-02, commit c51c85a43:** the policy tier failed because `selectFirstThumbnail` now also reads the preview's width and height, which changes its fingerprint in `table-ownership.json`. The tables, owner and removal filter are the same, so only the fingerprint was regenerated.

- **Round 6, 2027-01-02, commit c51c85a43 (fresh Opus 5.6 agent):** nothing found.

- **Merge of `main`, 2027-01-03:** the client level became 32. `main` had added `PhotoTile`, the session page's small photos, and a lower height for question pictures on a phone. `PhotoTile` now offers its listed sizes and shows the skeleton. A picture that fails still gives way to its name, as on `main`. It is a link to Capture, so it doesn't open larger. Question pictures ask for the smaller size on a phone.

- **Round 7, 2027-01-03, commit 4981f69ac (fresh Opus 5.6 agent), on the merge:** 0 blocking, 2 non-blocking, both fixed: a wrong claim here about `PhotoTile`, and no test of a question picture's width on a phone.

- **PR-Z, 2027-01-03:** [#1944](https://github.com/MitchReyno/InvenTree-Importer/pull/1944) merged as `e203c6c07`, with full CI green on its head.

- **PR-Z review, 2027-01-03, commit b2d577bf6 (fresh Opus 5.6 agent):** 1 blocking, 3 non-blocking, all fixed in the specs and in this change's delta. The blocking one: the delta said every image but a deleted file's declares its size and uses listed sizes, which is not so for the whole page behind a question picture, a delete confirmation or an observation crop. The code was right.

## Open items

- `Introduced`, a worse effect of [#615](https://github.com/MitchReyno/InvenTree-Importer/issues/615): when a resize moves the viewer's rail and the size then needed fails, the viewer says the preview couldn't be loaded instead of keeping the earlier size. It offers a retry. Fixing the remount in #615 removes it, and a second copy of the rule in the viewer would bring back the fault of round 2.

- `Pre-existing`: [#617](https://github.com/MitchReyno/InvenTree-Importer/issues/617), a question picture's blurred copy keeps the failed URL after a retry.
