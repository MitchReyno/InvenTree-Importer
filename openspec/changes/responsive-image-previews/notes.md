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

- **Round 2, 2027-01-02, commit fa724551c (fresh Opus 5.6 agent):** 0 blocking, 3 non-blocking. Two were new cases of a class round 1 found: a loaded picture lost when another size of it fails. The rule was written separately in `EvidenceViewer`, `ImagePreviewDialog` and `useRetriedImage`, each with its own gaps.

- **Design change after round 2:** `LoadingImage` now owns that rule, so it holds for every image, and the three copies are gone. It also covers images that don't zoom, such as the Continue card's. `onError` now means that nothing of the picture can be shown.

## Open items

- `Pre-existing`: [#617](https://github.com/MitchReyno/InvenTree-Importer/issues/617), a question picture's blurred copy keeps the failed URL after a retry.
