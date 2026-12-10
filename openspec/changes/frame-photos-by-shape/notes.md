# Implementation notes

PR-A (tasks 1 and 2) in progress.

## Changes to the plan

- **2026-12-11T04:57+11:00, PR-A:** `stripTile` takes the minimum ratio as an argument, with `CAPTURE_MIN_RATIO` (0.75) beside the 0.6 default, so Capture and figure thumbnails share one rule. The component gallery gains a "Photo frames" row of synthetic photos, so the screenshot diff shows the frames; the app's fixture pages have no lot crops, so they show no tile change.

## Unexpected challenges

- **2026-12-11T04:57+11:00, PR-A:** the `PhotoStage` tests were written just after the component rather than before it; the geometry tests and the `ItemRow` thin-region regression did fail first. In this environment the screenshot check's `header-disclosure` page fails to load its web font on the base commit as well, so that page is diffed by no run here; the other ten pages were diffed one by one.

## Decisions made during implementation

- **2026-12-11T04:38+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** Every image surface listed in the proposal is framed by the four frames; frames are sized from dimensions already on the client; Capture drag, selection and upload, viewer zoom and full-resolution loading, region editing and figure marks keep working.
  - **Non-goals.** Server, contract and decoder changes; padding around region crops; scrolling to a cited line.
  - **Blocking bar.** A real operator reaches it in normal use on a deployed surface: an image cut that must be seen whole, a layout that shifts on load or between lots, an overlay out of place, a lost interaction, or an accessibility regression. Cosmetic spacing differences from the canvas are non-blocking.

- **2026-12-11T04:49+11:00, plan review round 1:** an independent read-only reviewer found seven blocking findings, all fixed in the plan:
  - BI-042 had been taken on `main` (#587), so the item is now BI-044;
  - Capture's row rule moved to the grid's own children (`EvidenceDragHandle`, `UploadTile`) with a numeric fallback;
  - Capture clamps to 0.75 with 132/150 px rows, so tiles keep room for their controls, and the "Page"/"Wide" label moved to the caption;
  - the viewer's one-height rule now excepts strips;
  - MODIFIED deltas cover `capture-media` and `processing-workspace` requirements the change alters;
  - session history crops are a fixed box, not chips, with both callers' dimension sources named;
  - Processing › Images cards open the viewer in a dialog and keep their preview links.
  - Non-blocking points folded in: measuring the viewer root separately from the stage, the zoom scroller's composition, observations without media, the figure cap living in `FigureTile`, chip heights per surface, surfaces left unchanged, `frontend/ARCHITECTURE.md` updates, and reverting stray index blank lines.
- **2026-12-11T04:50+11:00, pre-review impact check for round 2:** the fixes touch only planning text. Searched the change for every renamed rule and updated each match: `fitsTile`/`chipWidth` (design D1 table, D7, verification; tasks 1.2, 2.3), `0.6` (spec Capture requirement and receipt scenario, design D1 and D4; thumbnails stay at 0.6), `BI-042` (proposal, tasks, index), `session history` (spec chip and stage requirements, design D6), `full width` (processing-workspace delta).
- **2026-12-11T04:56+11:00, plan review round 2:** five blocking findings, all fixed:
  - the narrowest Capture tile had no room for the "Document" tag and the actions button, so the tag moves to the caption, desktop rows grow to 160 px, and the clamp word is "Tall" or "Wide" by `pageShape`;
  - thumbnail limits now read 0.6–2.4 in the requirement;
  - the stage requirement excepts a document in the viewer, and history crops always use the blurred copy in a constant box;
  - the archive task names all three deltas;
  - every entry here carries a timestamp.
  - Non-blocking points folded in: the strip stage height formula, the row spacer's exclusion, Capture `sizes`, Images placeholders and the "Open on its own" wording, the rail in empty states, the `processing-workspace` delta's owning task, a thumbnail touch minimum, BI-044 status Planned, and small text fixes.

- **2026-12-11T05:02+11:00, plan review round 3:** three blocking findings, all fixed:
  - the design took the clamp word from `pageShape`, which disagrees with the 0.75–2.4 clamp; both the word and the crop anchor now come from `stripTile`'s `clamped`;
  - the stage requirement's own text now carries the document exception;
  - this file's earlier timestamps had been written ahead of the clock and now give the real times.
  - Non-blocking points folded in: compact thumbnails at 74 px high, the desktop control sizes, the question dialog's picture listed as unchanged, the task 5 map row, and a lone wide tile on a phone.

- **2026-12-11T05:02+11:00, pre-review impact check for round 3:** searched `clamped`, `pageShape` and `Tall`/`Wide` across the change for the clamp-word fix; the spec's Capture requirement still described the crop anchor by page shape, which round 4 caught.
- **2026-12-11T05:02+11:00, pre-review impact check for round 4:** searched `Document` and `kind` in the delta specs and design for the document-exception fix, and the timestamps in notes.md against `git log`.
- **2026-12-11T05:09+11:00, plan review round 4:** one blocking finding, fixed: D7 kept `coverSizes` for fitted tiles, which asks for up to nine times the width a fitted slip is drawn at, against the capture-media requirement; `lotCrops` now asks for the tile's width when it fits (already so in PR-A's code), and D7 and task 2.3 say so. Non-blocking points, all folded in: the spec's crop anchor follows the clamp; round 3's time matches its commit; these impact checks are recorded; the rail keeps one place in the tree (D5); the Images dialog opens on the card's version (D5); chip `sizes` is the chip's width (D7); `EvidenceGrid` renders its own spacer (D4); the strip's height comes from CSS, not a stale measurement (D5); task 8.3 links follow-ups for the deferred limits.
- **2026-12-11T05:07+11:00, PR-A code review round 1:** one blocking finding, fixed: `RegionChip` moved to its own file, as the frontend guidelines require one component per file. Non-blocking points also fixed: `lotCrops` asks for a tile-wide image when the tile fits its region; `viewerFit` fits a strip by height when its full width would overflow a short stage; overlays are laid only over a `contain` image; the ratio variable has a typed helper and a comment; the tile boxes are shared constants (`ITEM_ROW_THUMB`, `GLANCE_THUMB`); a failed tile image shows the `▧` placeholder; the blurred copy's overscan is tied to the blur (now 16 px, as designed); and the tests cover `src` and `sizes` on both layers, a reset after a new image, overlays, and the glance tile.
- **2026-12-11T05:07+11:00, pre-review impact check for PR-A round 2:** readers of the changed state: `lotCrops` callers (ReviewQueue, ReadyToAdd, `proposedLots` for the glance) all pass the box their tile uses, searched with `lotCrops(`; `PhotoStage` children have no caller yet (`<PhotoStage` search: ItemRow, ReadyToAdd, ProposedLotsGlance, RegionChip, gallery, none with children); `viewerFit` has no caller until PR-C.

- **2026-12-11T05:13+11:00, PR-A code review round 2:** one blocking finding, fixed: a whole-tree prettier run had rewritten the generated token files, which prettier must not touch, and four prettier-ignored fixtures; `pnpm lint:frontend`'s stale-token check failed. All six are restored, and prettier now runs only on changed files. Non-blocking points also fixed: `lotCrops`' doc comment moved back to it and says when it asks for the tile width, with a test for both cases; the tile CSS takes its size from the shared constants; a region chip shows `▧` when its image fails.
- **2026-12-11T05:13+11:00, pre-review impact check for PR-A round 3:** the CSS now interpolates `ITEM_ROW_THUMB`, `THUMB` and `GLANCE_THUMB`; searched `44px`, `34px` and `48px` in the three tile files, and the glance skeleton and grid column use the constant too.
- **2026-12-11T05:31+11:00, PR-A code review round 3 (173e2725):** nothing blocking. Non-blocking points left for PR-D's task 7, which brings `RegionChip` its callers: the chip sets its own `sizes` from its width (D7), tests for the chip's `▧` fallback and for a thin crop in a Changes row, the gallery's tile box from `ITEM_ROW_THUMB`, `ITEM_ROW_THUMB` declared beside `ItemRowProps`, and an architecture line naming `PhotoStage` and the tile rule.

- **2026-12-11T05:14+11:00, pre-review impact check for round 5:** searched the change for `coverSizes` (D7, task 2.3, the proposal's reuse note: consistent), `viewerFit`/`stageHeight` (D1's row and D5: D1 still had the old signature), `rail` (D5, task 4: the remount claim needed a scope), `initial` (D5 only: task 5 lacked it) and `spacer` (D4 only).
- **2026-12-11T05:14+11:00, plan review round 5:** one blocking finding, fixed: round 4's impact check was not recorded, and the earlier checks had no times. Non-blocking points folded in: the viewer measures an unshortened sizer, so a strip's stage never feeds a stale height into the fit, and D1's row has `viewerFit`'s real signature (D5); the initial-version prop and its test are in task 5; the rail's remount claim is scoped to within the viewer, with a focus test in 4.2; 4.4 checks strip and document pages; D7 says "named constants"; the capture-media size exception covers an image drawn whole in a fixed box.

- **2026-12-11T05:17+11:00, plan review round 6:** one blocking finding, fixed: the impact check of round 5's own fixes was not recorded (the entry labelled for round 5 covered round 4's fixes). Rule from now on, since rounds 5 and 6 both found this: the commit that makes a round's fixes also records the impact check of those fixes, before the next round starts. Non-blocking points folded in: D5's second sentence, the state table row and the test-stub note now name the sizer, not the stage; D5 says the sizer is out of flow with the stage's content width; the capture-media exception names both drawn-whole and cropped images in a fixed box, with the `thumb` clause tied to its example.
- **2026-12-11T05:17+11:00, pre-review impact check for round 7 (these fixes):** searched the change for `stage` with `measure`/`observe`/`clientWidth`/`clientHeight` (D5 sentences two and five, the state table, the test-stub note: all now name the sizer) and for `fixed box` (capture-media requirement only; D6's `EntryCrop` matches "drawn whole").

- **2026-12-11T05:18+11:00, plan review round 7:** one blocking finding, fixed: D5 described the sizer twice, with two different widths. Rounds 5 to 7 each found a defect in how D5 words the viewer's measurement, so the loop was not converging on that text: D5 now states the rule once (the fit reads the unshortened fillable area, excluding border and scrollbar), names the mechanism once (scroller width with a stable scrollbar gutter, sizer height), and leaves the rest to tests and the browser check. Non-blocking points folded in: the test notes in design and task 4 name the root, scroller and sizer; a classic scrollbar no longer makes a document overflow; the sizer is described once.
- **2026-12-11T05:18+11:00, pre-review impact check for round 8 (these fixes):** searched the change for `sizer`, `stage size`, `stub`, `measure` and `clientWidth`: D5 (one description now), design's test plan and stub note, task 4's TDD line, and the state table row, now "Measured scroller, sizer and root sizes". No spec text names the mechanism.

- **2026-12-11T05:21+11:00, plan review round 8:** two blocking findings, both in how D5 words the viewer's measurement (the sizer's border box against the fillable area; task 4.3 naming a different mechanism). Rounds 5 to 8 all found defects of this one class, so patching was not converging. Decision: the plan states the outcome only (the fit reads the unshortened fillable area, excluding border and scrollbar, and only a document scrolls at Fit) and leaves the mechanism to PR-C, where tests and the browser check verify it against real layout. D1's row says `stage` is that area; the state table, test plan and task 4 no longer name a mechanism; 4.4 checks that only a document scrolls at Fit, with both scrollbar kinds. Non-blocking: the stable gutter's off-centre shift is now PR-C's to settle.
- **2026-12-11T05:21+11:00, pre-review impact check for round 9 (these fixes):** searched the change for `sizer`, `scroller`, `Measured`, `stub`, `measure` and `clientWidth`. Matches: design.md D5 (rewritten), D5's zoom-scroller composition paragraph (about centring, not measurement: unchanged), the stub note, the state table row, the test plan and D1's row (all rewritten); tasks.md TDD line, 4.3 and 4.4 (rewritten); notes.md history entries (left as history). No spec text names a mechanism.

## Open items

- Chip padding is deferred (design D3).
- Documents open at the page's top, not at the cited line (design risks).
