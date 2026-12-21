# Implementation notes

PR-A (tasks 1 and 2), PR-B (task 3) and PR-C (tasks 4 and 5) merged; PR-D (tasks 6 and 7) in review.

## Changes to the plan

- **2026-12-11T04:57+11:00, PR-A:** `stripTile` takes the minimum ratio as an argument, with `CAPTURE_MIN_RATIO` (0.75) beside the 0.6 default, so Capture and figure thumbnails share one rule. The component gallery gains a "Photo frames" row of synthetic photos, so the screenshot diff shows the frames; the app's fixture pages have no lot crops, so they show no tile change.

- **2026-12-11T05:08+11:00, PR-B:** `EvidenceGrid` became a component, so it can append the row spacer; the gallery gains a "Justified rows" example with portrait, landscape, a tall receipt and a wide strip, since the Capture fixture pages hold only pending files. Each tile's caption is now two lines (name and actions; kind, clamp word and support) in every state, so captions in a row keep one height.

- **2026-12-11T05:16+11:00, PR-B code review round 1:** nothing blocking. Non-blocking points fixed: the preview's fill is a block, so a long name in a failed portrait tile keeps its ellipsis; `sizes` uses the shared `belowCondition` from `ui/media.ts` rather than copying the breakpoint rule; the actions button no longer reaches into the support line; the tests build whole evidence instead of casting; the `preview` prop says it fills a `--tile-ratio` box.

- **2026-12-11T05:16+11:00, pre-review impact check for PR-B round 2 (these fixes):** `Fill`'s children (`Image`, `Placeholder`) both size to 100% of its absolute box; `belowCondition` is used by `media` itself and `tileSizes` (searched `- 0.02`: no other copy); `CaptionActions` is used only in the name row.

- **2026-12-11T05:47+11:00, PR-B code review round 2 (b1240f18):** one blocking finding, fixed: tiles stretch to at most 1.5 times their basis, so a full row can end short of the edge, and the plan did not say so. The cap stays, because without it a portrait left alone before a wide photo grows about three times taller on a phone and `sizes` would have no bound; the requirement, a new scenario ("Lone tile before a wide one") and design D4 now say so. Non-blocking points also fixed: a test for the "Wide" caption and the centre anchor, this status line, and comments on the two `as CSSProperties` casts. Left as is: `data-evidence-card` (a test hook jsdom needs, since it cannot lay out) and the row spacer's extra 16 px line when the last row is nearly full (cosmetic).

- **2026-12-11T05:47+11:00, pre-review impact check for PR-B round 3 (these fixes):** the cap's readers are `tileSizes` (unchanged) and the tile CSS (unchanged); searched the change for `flush` and `right edge`: the requirement and the Mixed orientations scenario, which holds at 1440 px, where no row reaches the cap. The casts gained comments only.

- **2026-12-11T05:26+11:00, PR-C:** the viewer reads its fit from the scroller's width (`scrollbar-gutter: stable`) and a hidden sizer's height, and draws the stage's border as an overlay so the stage box is the fillable area; design D5 now records that, as plan review round 9 left to PR-C. The rail is one element in the viewer's grid, moved by grid areas. The rail focus test was written after the viewer it covers, so it never ran red; the other viewer and card tests did (4 viewer tests and the card test failed first). `EvidenceViewer` gained `initialVersionId` for the Images dialog. A fixture page, `evidence-viewer.html`, shows the four page shapes with a stand-in rail and the Images cards; without a media server its previews fail, so the screenshot check shows the failed state, and the browser check routes stand-in images.

- **2026-12-11T05:26+11:00, plan review round 9 points folded in:** D5 says a document scrolls only vertically and uses "fillable height"; it says what the jsdom tests and the browser check each verify; task 4.4 checks vertical-only scrolling. The impact check's missing matches (design D6's "measured surface width", proposal lines 55 and 56) are about other components and need no change.

- **2026-12-11T05:26+11:00, pre-review impact check for PR-C round 1:** callers of `EvidenceViewer` (searched `<EvidenceViewer`): `LotEvidence` (now passes the rail), `ProcessingImageCard` (dialog, `initialVersionId`), `GroupedCaptureProof` (unchanged props), the new fixture. Readers of the removed `Preview` element (searched `scroll to inspect`, `Preview`): the scroller keeps its label and `tabIndex`. `needsFullResolution` and `sizes` now take the fitted width (searched `needsFullResolution(`: the viewer only).

- **2026-12-11T05:40+11:00, PR-C code review round 1:** three blocking findings, fixed.
  - **B1:** an Images card whose preview failed showed only `▧`; it now shows the file's name, as the "Image fails" scenario requires, with a test.
  - **B2:** another page or version opened at the last page's scroll offset; the scroller is now keyed on the page, so a page opens at its top, with a test that fails without the key.
  - **B3:** task 4.3's density tests were not moved onto height stubs, so the 3× case passed on a width-only fit the browser never uses. Both density tests now stub a 900 × 460 stage with a 4:1 page that the browser also fits 900 px wide.
  - **Departure:** the width-only fit for a viewer with no height stays, for a viewer not laid out yet (in a closed panel); the comment says so.
  - **Non-blocking points also fixed:** the scroller is keyed on the rail's layout too, so a stage the rail narrows is measured again before it paints; the two-column layout spans the notice and the rest across both columns instead of template rows, so an empty one leaves no gap; the scroller has `role="group"` for its label; a card with no preview names its state in its button; the blurred copy loads the same image as the main one at zoom 1.
  - **Non-blocking point declined:** an Images dialog for a file with no ready version keeps the viewer's general empty message; the card already shows the state.
  - **Non-blocking point decided:** the scrollbar gutter stays one-sided (`stable`): `both-edges` would narrow every stage on both sides to centre a page only while a classic scrollbar shows.
  - **Correction:** task 4.4's classic-scrollbar check was not exercised (see Unexpected challenges); the task now says so and it is an open item.

- **2026-12-11T05:40+11:00, pre-review impact check for PR-C round 2 (these fixes):**
  - **Scroller key:** the measuring callback ref re-attaches to the new element. Searched `data-viewer-scroller` and `scroll to inspect`: only the viewer and its tests. The viewer has no key handlers (searched `onKeyDown`), and page and version change through controls outside the scroller, so the remount drops no focus. A remount on crossing 560 px also resets the scroll; that happens only on a resize.
  - **Blurred copy:** searched `PhotoBackdrop`: only `PhotoStage` and the viewer.
  - **Grid:** `Notice` and `Rest` are styled only by the viewer.
  - **Card name:** searched the tests and fixtures for card buttons by name: only `Open Saved packet`, which has a preview.

- **2026-12-11T05:52+11:00, PR-C code review round 2 (e21103bb):** two blocking findings, fixed.
  - **F1:** Images cards used the tile rule, so a portrait photo was cropped to fill the 4:3 card. The card is a stage (D2): it now always fits the whole photo, and its test expects `contain` for the portrait crop. The fixture's cards were shot again.
  - **F2:** the viewer's `data-rail` value and the test's `stubLayout` getter nested ternaries; both are named or written as `if` returns. Searched the change's added lines for nested ternaries: the two left are the empty message and the image source choice, which predate this change.
  - **Non-blocking points also fixed:** a card with no ready page shows its name and state, as D5 says; the stage area clips the sizer, so a strip's shorter stage adds no scrollable space below it.

- **2026-12-11T05:52+11:00, pre-review impact check for PR-C round 3 (these fixes):**
  - **Card fit:** `tileFit` is still read by the lot tiles (searched `tileFit(`: `ItemRow`, `ReadyToAdd`, `ProposedLotsGlance`, `proposed-lots.ts` and the gallery); `CARD_STAGE` now only sets the card's ratio.
  - **Clip:** the stage's border overlay and the scroller's focus ring sit inside the stage, which already clips.
  - **`data-rail`:** read only by the viewer tests.

- **2026-12-11T05:58+11:00, PR-C code review round 3 (24e00001):** one blocking finding, fixed: the image area's keyboard focus ring was invisible. The scroller fills the stage, which clips, so the global ring drawn outside it never showed; the round-2 impact check had wrongly called this safe. The scroller now draws its ring inset, with a test that fails without it.
  - **Also fixed:** the card test checks the dialog's version picker and zoom, and both exact-preview links.
  - **Accepted, not fixed:** `LotObservations` moves from beside the loading message into the viewer's rail when the first media read lands, so it remounts once and loses a half-chosen move target or focus. That needs an interaction during the first load. The scroller also remounts, losing focus and scroll, when a resize moves the rail across 560 px.

- **2026-12-11T05:58+11:00, pre-review impact check for PR-C round 4 (these fixes):** searched the stack's added lines for `tabIndex` and `overflow: hidden|clip`. Two focusable elements fill a clipping box: the scroller, now ringed inset, and Capture's tile preview, which already draws its ring inset with `::after`. The Images card's button clips its own content only, so its outside ring shows.

- **2026-12-11T06:05+11:00, PR-C code review round 4 (324df2bd):** one blocking finding, fixed. It is the same class as round 3's: the inset accent ring was half covered by the stage's border overlay and is about 1.6:1 on the dark stage.
  - **The loop was not converging case by case,** so the fix follows the rule both cases share instead: a focus ring on a photo surface is drawn inside the surface, above everything on it, in photo-fg between photo-stage bands. This is how Capture's tile preview already drew its ring.
  - **One helper:** `photoFocusRing` (`components/ui/photo-focus.ts`) holds the rule, and both the tile preview and the viewer use it. The viewer's stage draws it on its own overlay while the scroller has keyboard focus (`:has(...:focus-visible)`), and the scroller draws no outline.
  - **The test checks the rule:** the stage's ring is photo-fg with photo-stage bands, and the scroller's own outline is none. It fails without the ring.
  - **Also fixed:** the two accepted limits from round 3 are deferred limits under design.md's risks.

- **2026-12-11T06:05+11:00, pre-review impact check for PR-C round 5 (these fixes):**
  - **`photoFocusRing` readers:** `EvidenceTile` (the same rules as before, moved) and the viewer's stage.
  - **Other focusable elements on the photo stage colour,** searched in the stack for focusable elements with `photoStage` grounds. The Images card's button and `FigureTile`'s button draw the global accent ring outside themselves, on the card's surface, where accent passes; nothing covers or clips it. Figure thumbnails draw theirs outside on the strip.
  - **Overlay:** the stage's `::after` is the only thing painted over the scroller, and it is now the ring.

- **2026-12-11T06:11+11:00, PR-C code review round 5 (ee660e05):** nothing blocking. The reviewer rendered the ring focused in Chrome in both themes on every shape and zoomed, and confirmed the test fails without it. Left as non-blocking: a browser without `:has()` would show no ring on the image area, but the app already relies on `:has()` for focus (`Button`), and a non-null assertion in the ring test.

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

- Headless Chrome kept overlay scrollbars even with `--hide-scrollbars=false`, so the classic-scrollbar check in 4.4 was not exercised in the browser; the stable gutter is what keeps a document's fit inside the scroller there.

- **2026-12-11T06:13+11:00, PR-D implemented (tasks 6 and 7):**
  - **Red step:** the nine new regressions each fail against PR-C's source:
    - Review and unassigned chip widths;
    - the chip's own `sizes` and fallback;
    - the history crop box;
    - `PhotoStage` with an image of unknown size;
    - thumbnail ratios and the tall-picture cap;
    - the region editor's tall page;
    - the Capture viewer's contain stage.
  - **Departure, history crops:** they have no size, so `PhotoStage` now takes an image without dimensions and fits it with `object-fit` across the whole box, with no overlays (D6).
  - **Departure, region editor:** it keeps its marks on the page by sizing the surface from `--page-ratio` within the band, instead of a measured fit.
  - **Departure, backdrop order:** a question picture's blurred copy follows the picture, so the picture stays the card's first image for readers and tests. The badges sit above it.
  - **Deferred PR-A nits, done:** the gallery's tile box uses `ITEM_ROW_THUMB`, which is now declared beside `ItemRowProps`.
  - **Screenshot diff:** against a fresh PR-C baseline, the processing, components and batch-capture pages are unchanged.
  - **Browser, on the batch-capture fixture with `?agents` and stand-in images:**
    - Review chips are 87 × 64 px (a 300 × 220 region);
    - Examine chips are 76 × 56 px;
    - the region editor shows a 4:3 page whole, centred over its copy, with marks on the page;
    - the four-picture question's thumbnails share 56 px (74 px on compact) with clamped widths, and its picture is capped at 320 px;
    - session-history crops are 240 × 160 boxes fitted whole.

- **2026-12-11T06:16+11:00, pre-review impact check for PR-D round 1:**
  - `<PhotoStage` callers: ItemRow, ReadyToAdd, ProposedLotsGlance, RegionChip, ProcessingImageCard, MediaEvidenceCard, the two history crops and the gallery. Only the history crops pass an image without dimensions, and every other caller still passes width and height, so the new unsized branch reaches nothing else.
  - `<RegionChip` callers: Examine, `LotObservations`, `UnassignedObservations` and the gallery.
  - `observationImage(` outside the chip: none.
  - `EntryCrop`: its two callers only.
  - The thin crop in a Changes row is covered by `ItemRow.test` (contain on a slip).

- **2026-12-11T06:28+11:00, PR-D code review round 1 (96c3e214):** four blocking findings, fixed:
  - Examine's reading had a zero basis, so on a phone it squeezed beside a wide chip and overlapped the lot pill. It now wraps below (`flex: 1 1 14rem`); checked at 390 px with a 168 px chip.
  - A question picture's z-indexes competed at the page root and painted over the condensed phone header. The picture's button now isolates its stack.
  - A failed history crop left an empty box. It now shows `▧` and "The crop couldn’t be loaded", with a test.
  - The thumbnails copied the strip clamp. They now use `clampRatio`, and one `ratioStyle` helper sets every inline ratio variable.
  - The reviewer also checked the region editor in the browser at 4:3, portrait, tall document and 10:1 pages: outlines stay on the page, which completes 6.4's shapes.
  - **Left as non-blocking:**
    - After a question picture retries, its blurred copy keeps the first URL, so the bands show flat. This is low priority and is deferred to the PR body.
    - Four thumbnails scroll on a phone strip, by design.
    - Layout caps are checked in the browser rather than by jsdom tests.
    - The chip borders follow the shared chip.

- **2026-12-11T06:28+11:00, pre-review impact check for PR-D round 2:**
  - `z-index` added in this PR: FigureTile only (searched the diff), and now isolated.
  - `as string]` ratio casts: FigureThumbnails, FigureTile, RegionStage and PhotoStage all use `ratioStyle`.
  - `<PhotoStage` without dimensions: the two history crops, both with the fallback.
  - Rows with a chip and a reading: Examine fixed; Review's two lists already wrap.

- **2026-12-11T06:36+11:00, PR-D code review round 2 (af101a8b):** one blocking finding, fixed. `ratioStyle` was imported by deep path in three files, against the import-path rule ("other code imports from the barrels"). It and `photoFocusRing` are now exported from `#/components/ui`, and the viewer's deep `photo-focus` import from PR-C uses the barrel too. All four round-1 fixes were confirmed in the browser. Non-blocking points, also fixed:
  - The architecture line now names the Images cards and Changes rows.
  - Round 1's impact check missed that `ObservationReading` also renders in a formed lot's history (`LotDetails`), which gets the same box. That is in scope.

- **2026-12-11T06:36+11:00, pre-review impact check for PR-D round 3:** searched `#/components/ui/` outside `ui/`, `forms/`, `context/` and fixtures; no matches remain.

- **2026-12-11T06:42+11:00, PR-D code review round 3 (ba21ac02):** nothing blocking. Round 2's barrel fix was confirmed, along with the browser checks at 1440 and 390 px.
  - **Non-blocking, fixed here:** a failed region chip dropped its alt text. Its `▧` fallback now has `role="img"` and the chip's name, with the test updated.
  - **Non-blocking, left:** the "couldn't be loaded" placeholder is styled three times (Capture's file viewer, history crops and the region editor). It could become one `components/ui` fallback. Low priority.

- **2026-12-11T06:42+11:00, pre-review impact check for PR-D round 4:**
  - `<RegionChip` callers: Examine, `LotObservations`, `UnassignedObservations` and the gallery. They all pass `alt`, so each fallback is named.
  - Tests that query images after a chip fails: `RegionChip.test` only, now updated. The `ui`, `operator` and `processing` suites pass (701 tests).

- **2026-12-11T06:44+11:00, PR-D code review round 4 (c677f78f):** nothing blocking and no findings. Every caller names the chip's fallback, and the range-diff since round 3 shows only the chip fix, its test and these notes.

- **2026-12-11T07:00+11:00, PR-Z review round 1 (fc01b4d5):** one blocking finding, fixed: archive PRs are named `docs(<change>): sync specs and archive`. Also fixed:
  - the index links in the archived proposal and tasks now account for the archive's extra folder;
  - BI-045 and BI-046 say their prerequisite is satisfied, and BI-045 is sized M;
  - \#614 and #615 are linked as related.
    The reviewer confirmed that the synced requirements match the deltas exactly.

## Open items

All four PRs merged: #603, #609, #610 and #612.

- **Chip padding (design D3):** not built. Follow-up BI-045 (`bi-045-pad-region-chips`).
- **Opening a document at the cited line (design risks):** not built. Follow-up BI-046 (`bi-046-open-evidence-at-cited-observation`).
- **#614:** Review's observation list remounts when the lot's media first loads (`TODO(#614)` in `LotEvidence.tsx`).
- **#615:** the evidence viewer's image area remounts when the rail changes side (`TODO(#615)` in `EvidenceViewer.tsx`).
- **#616:** the viewer's fit with classic scrollbars is unchecked in a browser.
- **#617:** a question picture's blurred copy keeps the failed URL after a retry (`TODO(#617)` in `FigureTile.tsx`).
- **Repeated photo fallback:** recorded in `docs/tech-debt.md` under "Other findings".
- **Not filed:**
  - Phone question strips scroll sideways with four thumbnails, by design.
  - A browser without `:has()` shows no ring on the viewer's image area. The app already requires `:has()` for focus rings.
