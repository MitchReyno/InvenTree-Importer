# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md); reuse recommendation: custom CSS on the existing stack, no new dependency.
- Design: [design.md](design.md) (D1–D8).
- Specs: [photo-framing](specs/photo-framing/spec.md), a new capability; MODIFIED deltas for [capture-media](specs/capture-media/spec.md) and [processing-workspace](specs/processing-workspace/spec.md).
- Change name: `bi-044-frame-photos-by-shape`; item BI-044 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

## Completion and commit ordering

Check a box only after its work is done and verified, and stage the `tasks.md` update in the commit that delivers the work. Review, CI and merge lines stay unchecked until they happen. The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                                 | Type               | Prerequisites          | Acceptance                                                                                           |
| ---------------------------------------------------- | ------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------- |
| 1. Frame geometry and display components             | Behaviour (shared) | None                   | Spec: frames sized before load; stage fits over its blurred copy                                     |
| 2. Tiles keep extreme regions whole                  | Behaviour          | Task 1                 | Spec: tiles fill a fixed shape without cutting a region to a sliver                                  |
| 3. Capture justified rows                            | Behaviour          | Task 1 (geometry only) | Spec: Capture shows evidence in justified rows                                                       |
| 4. Evidence viewer by shape, with a rail             | Behaviour          | Task 1                 | Spec: the evidence viewer fits by the page's shape; Review places observations beside portrait pages |
| 5. Processing › Images cards                         | Behaviour          | Tasks 1, 4             | Spec: stage scenarios for Processing › Images; image fails; Processing › Images cards open the viewer                                           |
| 6. Bounded editor, file viewer and question pictures | Behaviour          | Task 1                 | Spec: region editor scenario; question pictures keep a bounded size; `processing-workspace` delta                                  |
| 7. Region chips beside readings                      | Behaviour          | Task 1                 | Spec: region chips take their width from the region; image arrives late                              |
| 8. Sync specs and archive                            | Lifecycle          | Tasks 1–7 merged       | Change archived                                                                                      |

## PR delivery map

| Bundle | Outcome and included work                                                                                           | Task/checklist coverage | Why this boundary is sensible                                                                    | Prerequisites and merge order | Base, branch and subject                                                                                              | Verification and merge gates                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| PR-A   | Shared geometry, `PhotoStage` and `RegionChip`, applied first to the small lot tiles                                | Tasks 1, 2              | The primitives need a real caller to review against; tiles are the smallest, lowest-risk callers | None; merges first            | `main`; `feat/frame-photos-by-shape-stage`; `feat(frame-photos-by-shape): frame tiles on a photo stage`               | Frontend checks, screenshot diff inspected, local review clean, CI green |
| PR-B   | Capture's evidence grid as justified rows                                                                           | Task 3                  | One component with its own drag, selection and upload behaviour; reviewed on its own             | PR-A merged (geometry module) | `main`; `feat/frame-photos-by-shape-capture`; `feat(frame-photos-by-shape): lay Capture out in justified rows`        | As PR-A, plus Capture browser captures at 1440 and 390 px                |
| PR-C   | The evidence viewer fits by shape with the observation rail; Processing › Images as equal stage cards               | Tasks 4, 5              | Both change the viewer and its callers together                                                  | PR-A merged                   | `main`; `feat/frame-photos-by-shape-viewer`; `feat(frame-photos-by-shape): fit the evidence viewer by shape`          | As PR-A, plus Review › Lots and Processing › Images captures             |
| PR-D   | Region editor, Capture file viewer and question pictures bounded; region chips beside readings; history crops sized | Tasks 6, 7              | The remaining surfaces, each a small box change on the shared primitives                         | PR-A merged                   | `main`; `feat/frame-photos-by-shape-surfaces`; `feat(frame-photos-by-shape): bound editors, figures and region chips` | As PR-A, plus Examine, Map and question captures                         |
| PR-Z   | Sync the three delta specs into the main specs and archive the change                                                      | Task 8                  | Closes the change after its work merges                                                          | PR-A to PR-D merged           | `main`; `docs/frame-photos-by-shape-archive`; `docs(frame-photos-by-shape): sync specs and archive`                   | Overlap check, strict validation, no unchecked box, review, CI green     |

The plan itself lands first in `docs/frame-photos-by-shape-plan` (`docs(frame-photos-by-shape): plan photo framing`).

## 1. Frame geometry and display components

- PR delivery: PR-A.

- Outcome: one tested source for shape classes, clamps, chip widths and fits, and two display components every surface can use.

- Scope and approach: `frontend/src/media/photo-frame.ts` (D1); `frontend/src/components/ui/PhotoStage.tsx` and `RegionChip.tsx` (D2), with gallery entries if the component gallery lists ui components.

- Prerequisites: None.

- Acceptance: spec "Frames are sized before the image loads", "The stage fits the whole photo over its own blurred copy".

- TDD approach: geometry tests fail first on the missing module; component tests fail first on the missing component.

- Verification: `pnpm --filter frontend exec vitest run src/media/photo-frame.test.ts src/components/ui/PhotoStage.test.tsx`, then the frontend checks.

- Risks and decisions: overlays inside the fitted rectangle need the stage to know the image's ratio; callers pass it.

- [x] 1.1 Confirm the dimension sources (pages, regions, figures) and the token names for the stage ground.

- [x] 1.2 RED: add `photo-frame.test.ts` covering shape boundaries, clamps, `tileFit`, `chipFrame`, `fitBox` and `viewerFit`, and a `PhotoStage` test for the foreground, the `aria-hidden` copy and failure; run them and see them fail.

- [x] 1.3 GREEN: implement `photo-frame.ts`, `PhotoStage` and `RegionChip`; run the tests.

- [x] 1.4 Run the frontend checks and record the results.

## 2. Tiles keep extreme regions whole

- PR delivery: PR-A.

- Outcome: the lot queue, Changes rows and the Capture glance fill their tiles, but a region more than twice off the tile's shape fits whole on the blurred copy.

- Scope and approach: `processing/proposed-lots.ts` `lotCrops` callers, `ui/ItemRow.tsx`, `changes/ReadyToAdd.tsx`, `capture/ProposedLotsGlance.tsx` (D7).

- Prerequisites: Task 1.

- Acceptance: spec "Tiles fill a fixed shape" scenarios.

- TDD approach: a test rendering a lot with a 300 × 2100 region expects the fitted stage; it fails on today's cover image.

- Verification: the touched components' tests, the frontend checks and the screenshot diff.

- Risks and decisions: `ItemRow` is shared; its thumb prop must accept the stage without changing other callers.

- [x] 2.1 Baseline: record the screenshot baseline on the base commit.

- [x] 2.2 RED: add the thin-region tile regression; see it fail.

- [x] 2.3 GREEN: render tiles through `PhotoStage` with `tileFit`, and have `lotCrops` ask for the tile's width when the tile fits its crop; run the tests.

- [x] 2.4 Inspect the screenshot diff and attach the changed shots to the PR.

## 3. Capture justified rows

- PR delivery: PR-B.

- Outcome: Capture's grids lay whole photos in rows of one height, with clamped, labelled extremes.

- Scope and approach: paths under `frontend/src/components/`: `ui/EvidenceTile.tsx` (`EvidenceGrid`, `EvidenceTile`), `media/EvidenceDragHandle.tsx` (sets the ratio on the grid child), `media/EvidenceGroupPanel.tsx` (computes it), `media/EvidenceFileTile.tsx` (passes the clamp to the caption) and `media/UploadTile.tsx` (keeps 4:3) (D4). The kind tag moves to the caption, and `EvidenceFileTile`'s `sizes` follows the tile width.

- Prerequisites: Task 1's geometry.

- Acceptance: spec "Capture shows evidence in justified rows" scenarios.

- TDD approach: tests expect the drag card's ratio property, the "Tall" and "Wide" captions, the kind tag in the caption, and 4:3 without a page; they fail before the change. Row layout is checked in a browser, since jsdom does not lay out.

- Verification: Capture, drag, selection and removal tests; browser captures at 1440, 1024, 720 and 390 px.

- Risks and decisions: row breaks at awkward widths (design risks).

- [x] 3.1 Baseline: record the screenshot baseline; capture today's Capture page.

- [x] 3.2 RED: add the ratio, label and fallback regressions; see them fail.

- [x] 3.3 GREEN: implement the rows and the spacer; run Capture tests.

- [x] 3.4 Check rows in the browser at the four widths, light and dark, including that the narrowest tile's handle and checkbox do not overlap and its actions button is whole; attach captures.

## 4. Evidence viewer by shape, with a rail

- PR delivery: PR-C.

- Outcome: the viewer shows the whole page at Fit in a stage of constant height, documents at fit-width, strips at full width, and Review › Lots places observations beside portrait pages in wide columns.

- Scope and approach: `operator/EvidenceViewer.tsx`, `operator/LotEvidence.tsx` (D5).

- Prerequisites: Task 1.

- Acceptance: spec "The evidence viewer fits by the page's shape" and "Review places observations beside portrait pages" scenarios; the `capture-media` delta's viewer density scenarios.

- TDD approach: with stubbed measured sizes, tests expect the rail beside a portrait page at 680 px and below at 480 px or for a landscape page, and the image's rendered size to equal the fitted size at zoom 1; they fail today.

- Verification: viewer and Review tests, existing full-resolution tests, browser captures.

- Risks and decisions: `needsFullResolution` now receives the fitted width.

- [x] 4.1 Baseline: screenshot baseline; existing viewer tests pass.

- [x] 4.2 RED: add rail placement and fit regressions, and one that focus stays in `LotObservations` across a portrait to landscape page change; see them fail.

- [x] 4.3 GREEN: implement fit by shape and the rail slot; pass `LotObservations` from `LotEvidence`, keeping it on its own when media is missing; measure the unshortened fillable area for the fit (D5); update existing viewer tests with height stubs and the rewritten density case; run the tests.

- [x] 4.4 Check Review › Lots in the browser with portrait, landscape, strip and document pages, including that only the document scrolls at Fit, and only vertically, with overlay scrollbars (classic scrollbars could not be shown headless; an open item); attach captures.

- [x] 4.5 Update the evidence viewer's description in `frontend/ARCHITECTURE.md`.

## 5. Processing › Images cards

- PR delivery: PR-C.

- Outcome: Processing › Images shows each file as an equal card with a 4:3 stage.

- Scope and approach: `processing/ProcessingImages.tsx` and its viewer use (D5).

- Prerequisites: Tasks 1 and 4.

- Acceptance: spec stage scenarios for Processing › Images, "Open a Processing › Images card" and "Image fails"; `capture-media` "Open on its own".

- TDD approach: a test expects one stage per file with the file name and the per-version preview links, and that opening it shows a dialog with the viewer's version choice, on the card's version when that is a ready crop; it fails while each file embeds a viewer.

- Verification: Processing tests, browser captures.

- Risks and decisions: check for behaviour depending on the per-file version picker (design risk).

- [x] 5.1 Confirm which per-file controls tests depend on.

- [x] 5.2 RED: add the card regression; see it fail.

- [x] 5.3 GREEN: implement the cards, an initial-version prop on `EvidenceViewer`, and the viewer dialog; run the tests.

- [x] 5.4 Check Processing › Images in the browser; attach captures.

## 6. Bounded editor, file viewer and question pictures

- PR delivery: PR-D.

- Outcome: the region editor and question pictures are capped in height with overlays aligned; the Capture file viewer has a fixed stage; figure thumbnails share one height.

- Scope and approach: `review/RegionStage.tsx`, `media/MediaEvidenceCard.tsx`, `processing/FigureTile.tsx` (the card cap), `processing/FigureThumbnails.tsx` (D6). `FigurePicture` and `FigureMarks` keep their geometry.

- Prerequisites: Task 1.

- Acceptance: spec region editor scenario; "Question pictures keep a bounded size"; the `processing-workspace` delta's "Tall picture alone".

- TDD approach: tests expect the thumbnails' shared height and clamped widths and the editor's capped width style; they fail today. Overlay alignment is checked in the browser.

- Verification: region editor, figure and Capture viewer tests; browser captures of Examine, Map and a question.

- Risks and decisions: marks and outlines must keep their coordinates.

- [x] 6.1 Baseline: screenshot baseline; existing tests pass.

- [x] 6.2 RED: add the thumbnail and cap regressions; see them fail.

- [x] 6.3 GREEN: implement the caps and stages; run the tests.

- [x] 6.4 Check outlines and marks in the browser on portrait and landscape photos; attach captures.

- [x] 6.5 Update the question pictures' description ("One picture fills the card") in `frontend/ARCHITECTURE.md`.

## 7. Region chips beside readings

- PR delivery: PR-D.

- Outcome: Examine, Review observations, unassigned observations and session history show region chips with widths from the region, and history crops reserve their box.

- Scope and approach: `processing/ExamineView.tsx`, `operator/LotObservations.tsx`, `operator/UnassignedObservations.tsx`, `processing/history-styles.ts` and its two callers, `processing/ObservationReading.tsx` and `processing/PhotoViewDetails.tsx`, plus `PhotoStage` accepting an image without dimensions (D6, D7). Chips are 56 px in Examine and 64 px in Review.

- Prerequisites: Task 1.

- Acceptance: spec "Region chips take their width from the region"; "Image arrives late" and "Crop of unknown shape"; `capture-media` narrow-region scenario.

- TDD approach: tests expect a 96 px chip for a 3:2 region at 64 px and a fitted 192 px chip for a slip line, and history crops in a constant 240 × 160 box on a blurred copy; they fail today.

- Verification: touched component tests and browser captures.

- Risks and decisions: chip text must wrap below in narrow columns.

- [x] 7.1 RED: add the chip width and history size regressions; see them fail.

- [x] 7.2 GREEN: render chips and sized history crops; run the tests.

- [x] 7.3 Check Examine and Review in the browser; attach captures.

## 8. Sync specs and archive

- PR delivery: PR-Z.

- Outcome: the delta spec is merged into the main specs, every box is checked, and the change is archived.

- Prerequisites: PR-A to PR-D merged.

- Verification: `pnpm openspec:overlap --change bi-044-frame-photos-by-shape`, strict validation of the change and main specs, and no unchecked box in `tasks.md`.

- [x] 8.1 Reconcile `tasks.md` so every box outside this task is checked, checking only work already done.

- [x] 8.2 Run the overlap check, then sync the three deltas: `photo-framing` (new), `capture-media` and `processing-workspace`.

- [x] 8.3 Record final open items in `notes.md`, linking a follow-up backlog item for each deferred limit still unbuilt (chip padding, the cited line); archive the change and update the index link and BI-044's status.

## Delivery evidence and lifecycle follow-up

Each PR records the reviewed SHA, the review rounds, the checks and CI results, and attaches screenshots and browser captures rather than committing them. BI-044 is In progress while PRs land and moves to Done once PR-A to PR-D have merged and the captures show the spec's scenarios. Deferred limits (chip padding, opening at the cited line) are listed in each PR body and in `notes.md`.
