# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Reuse recommendation: a custom helper and hook on the existing scrollers, with no new dependency.
- Design: [design.md](design.md) (D1–D7).
- Specs: four ADDED requirements in [photo-framing](specs/photo-framing/spec.md) and a MODIFIED requirement in [capture-media](specs/capture-media/spec.md).
- Change name: `bi-047-zoom-previews-by-wheel-and-drag`. Item: BI-047 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

## Completion and commit ordering

- Check a box only after its work is done and verified, and stage the `tasks.md` update in the commit that delivers the work.
- Leave review, CI and merge lines unchecked until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                             | Type               | Prerequisites    | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------- | ------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Zoom helper and pan-zoom hook | Behaviour (shared) | None             | Through the hook's tests: wheel ownership (D2), anchoring (D3), drag (D4), settling and stepping (D5), and the sequence invariants                                                                                                                                                                                                                                                                                                                        |
| 2. Evidence viewer               | Behaviour          | Task 1           | photo-framing: "Zoom in on a marking", "A pinch straight after a page scroll", "Wheel at Fit scrolls the page", "Reading a tall document with the wheel", "Zooming out does not run on into the page", "Scrolling the page past a preview", "A sideways swipe over a zoomed photo", "Drag to pan", "A tall document at Fit", "Pages change mid-drag", "Buttons after a wheel zoom"; capture-media: "Viewer zoom", "A smooth zoom requests images by step" |
| 3. Question picture dialog       | Behaviour          | Task 1           | photo-framing: "Pinch on a trackpad", "A still press focuses the picture", "Arrow keys after a wheel zoom"                                                                                                                                                                                                                                                                                                                                                |
| 4. Sync specs and archive        | Lifecycle          | Tasks 1–3 merged | Change archived                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## PR delivery map

| Bundle | Outcome and included work                                             | Task/checklist coverage | Why this boundary is sensible                                                          | Prerequisites and merge order | Base, branch and subject                                                                                                                  | Verification and merge gates                                                              |
| ------ | --------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| PR-A   | Wheel zoom and drag pan in both previews, on a shared helper and hook | Tasks 1, 2, 3           | The hook needs its two callers to be reviewed against; both surfaces are small changes | Plan merged                   | `main`; `feat/zoom-previews-by-wheel-and-drag`; `feat(zoom-previews-by-wheel-and-drag): zoom previews with the wheel and pan by dragging` | Frontend checks, the seeded sequence test, browser captures, local review clean, CI green |
| PR-Z   | Sync the `photo-framing` and `capture-media` deltas and archive       | Task 4                  | Closes the change                                                                      | PR-A merged                   | `main`; `docs/zoom-previews-by-wheel-and-drag-archive`; `docs(zoom-previews-by-wheel-and-drag): sync specs and archive`                   | Overlap check, strict validation, no unchecked box, review, CI green                      |

The plan lands first on `docs/zoom-previews-by-wheel-and-drag-plan`, as `docs(zoom-previews-by-wheel-and-drag): plan wheel zoom and drag pan`.

## 1. Zoom helper and pan-zoom hook

- **PR delivery:** PR-A.

- **Outcome:** tested zoom rules, and a hook that turns a scroller's wheel, pointer and Safari gesture input into zoom and scroll, bound by a callback ref.

- **Scope and approach:** `frontend/src/media/zoom.ts` and `frontend/src/media/usePanZoom.ts` (D1–D5).

- **Prerequisites:** None.

- **Acceptance:** through the hook's tests:
  - every row of D2's ownership table;
  - D3's anchoring;
  - D4's drag rules;
  - D5's settling and stepping;
  - the sequence invariants in design.

- **TDD approach:** tests are written against stub exports, so they fail on behaviour, not on a missing import.

- **Verification:**
  - `zoom.test.ts`, `usePanZoom.test.tsx` and the seeded sequence test.
  - jsdom lacks layout, `setPointerCapture` and `ResizeObserver`, so the tests stub them.

- **Risks and decisions:** the browser check confirms real anchoring and wheel ownership.

- [x] 1.1 RED: add stub exports and `zoom.test.ts` with a table-driven test of `wheelOwner` over every combination of D2's inputs, wheel normalisation, the ceiling, `settle`, stepping from off-level values, anchoring with content smaller and larger than the stage, and request rounding; see it fail on behaviour.

- [x] 1.2 RED: add `usePanZoom.test.tsx` for the following, plus a seeded sequence test with the events and invariants in design; see them fail:
  - zoom with `preventDefault`;
  - each pass-through case;
  - gesture continuation;
  - a new gesture when ctrl changes mid-run (a pinch after a page flick);
  - a non-cancelable first event treated as started elsewhere;
  - a gesture started outside;
  - the anchor applied after render and discarded on another zoom change;
  - drag past the threshold;
  - a press on a scrollbar not panning;
  - a gesture kept after the pointer leaves the stage;
  - a press in an overlay scrollbar's band not panning;
  - click suppression;
  - a still press not prevented;
  - touch and pen ignored;
  - a replaced scroller rebinding and ending a drag;
  - Safari gesture events;
  - each wheel event applied once when both the scroller and the window owner listener see it;
  - composed refs running both cleanups.

- [x] 1.3 GREEN: implement the helper and the hook; run the tests.

## 2. Evidence viewer

- **PR delivery:** PR-A.

- **Outcome:** the viewer:
  - zooms with the wheel or a pinch around the pointer;
  - pans by dragging, with no native image drag;
  - steps its buttons from any zoom and settles at the ends;
  - requests images at the stepped zoom;
  - keeps working across page changes and rail moves.

- **Scope and approach:** `components/operator/EvidenceViewer.tsx` and its test (D1–D7). The hook's callback ref is composed with `measureScroller`, the image gets `draggable={false}`, and the scroller's label is reworded.

- **Prerequisites:** Task 1.

- **Acceptance:** the task map's viewer scenarios.

- **TDD approach:** viewer tests that fail first:
  - a wheel zoom changing the image size;
  - the wheel still working after a page change (drag on a replaced scroller is covered by the hook test);
  - - from 1.72 giving 2;
  - a rounded percentage;
  - 100.3 % settling to Fit;
  - `sizes` following the stepped zoom;
  - `draggable={false}`.

- **Verification:** viewer tests; a browser check on the evidence-viewer fixture with captures.

- **Risks and decisions:** the existing density and 3× tests must still pass; the capture-media delta restates "Viewer zoom".

- [x] 2.1 RED: add the viewer regressions; see them fail.

- [x] 2.2 GREEN: wire the hook, the stepped buttons, settling, the stepped request, `draggable={false}` and the label; run the viewer and Images tests.

- [x] 2.3 Update the viewer's description in `frontend/ARCHITECTURE.md` (wheel and pinch zoom, drag pan, and `media/zoom.ts` and `media/usePanZoom.ts`).

- [x] 2.4 Check the viewer in the browser, and attach captures:
  - wheel zoom around a point on both axes;
  - drag pan with no ghost image;
  - page scroll at Fit;
  - a tall document read by the wheel and by dragging;
  - a ctrl-wheel at Fit not zooming the page;
  - a page scroll passing over the viewer;
  - no text selection highlight while dragging.

## 3. Question picture dialog

- **PR delivery:** PR-A.

- **Outcome:** the dialog:
  - zooms with the wheel or a pinch around the pointer;
  - pans by dragging;
  - steps its buttons from any zoom and settles at the ends;
  - keeps its arrow keys and focus behaviour.

- **Scope and approach:** `components/processing/QuestionFigureDialog.tsx` and its test (D1–D5, D7). The `Canvas` zoom moves to an inline CSS custom property, and the stage label is rounded.

- **Prerequisites:** Task 1.

- **Acceptance:** the task map's dialog scenarios.

- **TDD approach:** dialog tests that fail first:
  - a `ctrlKey` wheel zooming and being prevented at Fit in both directions;
  - - from an off-level zoom;
  - a still press focusing the stage;
  - arrow keys panning at 172 % and stepping pictures after Fit;
  - a rounded label.

- **Verification:** dialog tests; a browser check on a four-picture question with captures.

- **Risks and decisions:** the stage stays focusable only when zoomed, as now.

- [x] 3.1 RED: add the dialog regressions; see them fail.

- [x] 3.2 GREEN: wire the hook, the stepped buttons, settling and the inline zoom variable; run the processing tests.

- [x] 3.3 Update the dialog's description in `frontend/ARCHITECTURE.md` (wheel and pinch zoom and drag pan).

- [x] 3.4 Check the dialog in the browser, and attach captures:

  - wheel and ctrl-wheel;
  - switching to Whole photo while zoomed;
  - drag;
  - arrow keys.

  Record the manual checks in the PR: a real trackpad (pinch speed, a pinch straight after a page scroll), Safari's gesture events, macOS overlay scrollbars, and pen input.

## 4. Sync specs and archive

- **PR delivery:** PR-Z.

- **Outcome:** the `photo-framing` and `capture-media` deltas are merged into the main specs, every box is checked and the change is archived.

- **Prerequisites:** PR-A merged.

- **Verification:** `pnpm openspec:overlap --change bi-047-zoom-previews-by-wheel-and-drag`, strict validation, no unchecked box.

- [x] 4.1 Reconcile `tasks.md` so every box outside this task is checked, checking only work already done.

- [x] 4.2 Run the overlap check, then sync the `photo-framing` and `capture-media` deltas.

- [x] 4.3 Record final open items in `notes.md`, archive the change, and update the index link and BI-047's status.

## Delivery evidence and lifecycle follow-up

- **Each PR records:** the reviewed SHA, the review rounds, the checks and the CI results.
- **Captures:** browser captures are attached to the PR, not committed.
- **BI-047's status:** In progress while PR-A is built, In review while it is reviewed, then Done once it merges with captures showing the scenarios.
