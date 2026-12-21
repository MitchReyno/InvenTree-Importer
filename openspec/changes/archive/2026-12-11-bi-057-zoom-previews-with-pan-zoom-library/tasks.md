# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Reuse recommendation: adopt `react-zoom-pan-pinch` 4.4.0 for rendering, panning, momentum, touch, double-click and click suppression. Keep our own wheel rule, Safari pinch, zoom settling, buttons and keys.
- Design: [design.md](design.md): D1–D7, built on the prototype's observations O1–O16.
- Specs: one RENAMED and four MODIFIED requirements in [photo-framing](specs/photo-framing/spec.md); one MODIFIED requirement in [capture-media](specs/capture-media/spec.md).
- Change name: `bi-057-zoom-previews-with-pan-zoom-library`. Item: BI-057 in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

## Completion and commit ordering

- Check a box only after its work is done and verified, and stage the `tasks.md` update in the commit that delivers the work.
- Leave review, CI and merge lines unchecked until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                                             | Type                        | Prerequisites | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | --------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Proof of fit                                                  | Investigation               | None          | Observations O1–O16 recorded in design and `notes.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2. `PanZoomStage`, the wheel rule, the Safari pinch and settling | Behaviour (shared)          | Task 1        | D1–D3 through `zoom.test.ts`, `PanZoomStage.test.tsx` and the seeded sequence test                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3. Buttons and keys                                              | Behaviour (shared)          | Task 2        | D4 and D5 through `PanZoomStage.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4. Evidence viewer                                               | Behaviour                   | Task 3        | photo-framing: "Zoom in on a marking", "A pinch straight after a page scroll", "Double-click to zoom and back", "Zoom eases", every scenario of "A wheel gesture keeps one owner", "Drag to pan", "A released drag carries on", "A tall document at Fit", "Releasing a drag over a control", "Touch at Fit", "Pages change mid-drag", "Buttons after a wheel zoom", "Arrow keys in the viewer", "Arrow keys with nowhere to move"; capture-media: "Viewer zoom", "A smooth zoom requests images by step" |
| 5. Question picture dialog                                       | Behaviour                   | Task 3        | photo-framing: "Pinch on a trackpad", "Touch pinch", "Whole photo keeps the zoom", "A still press focuses the picture", "Arrow keys after a wheel zoom"                                                                                                                                                                                                                                                                                                                                                  |
| 6. Remove the replaced code, update docs, check in the browser   | Refactor, docs and evidence | Tasks 4 and 5 | No reference to removed modules; `frontend/ARCHITECTURE.md` matches the code; captures and demo recording on the PR                                                                                                                                                                                                                                                                                                                                                                                      |
| 7. Sync specs and archive                                        | Lifecycle                   | PR-A merged   | Change archived                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## PR delivery map

| Bundle | Outcome and included work                                                                     | Task/checklist coverage | Why this boundary is sensible                                                                              | Prerequisites and merge order | Base, branch and subject                                                                                                                         | Verification and merge gates                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan   | The plan, with the prototype's evidence                                                       | Task 1                  | The design rests on the prototype's observations, so they land with it. The prototype itself is throwaway. | None                          | `main`; `docs/zoom-previews-with-pan-zoom-library-plan`; `docs(zoom-previews-with-pan-zoom-library): plan the switch to react-zoom-pan-pinch`    | Strict validation, Markdown and format checks, local review clean, CI green                                                                                                         |
| PR-A   | Both previews zoom and pan through the library and our code; the replaced custom code is gone | Tasks 2–6               | Both previews share the new behaviour, and `usePanZoom.ts` can only be deleted once both have switched     | Plan merged                   | `main`; `feat/zoom-previews-with-pan-zoom-library`; `feat(zoom-previews-with-pan-zoom-library): zoom and pan previews with react-zoom-pan-pinch` | Frontend checks, the seeded sequence test, bundle size recorded, the production acceptance matrix in Chrome and WebKit, captures and a demo recording, local review clean, CI green |
| PR-Z   | Sync the `photo-framing` and `capture-media` deltas and archive                               | Task 7                  | Closes the change                                                                                          | PR-A merged                   | `main`; `docs/zoom-previews-with-pan-zoom-library-archive`; `docs(zoom-previews-with-pan-zoom-library): sync specs and archive`                  | Overlap check, strict validation, no pending delta, no unchecked box, review, CI green                                                                                              |

## 1. Proof of fit

- **PR delivery:** Plan.

- **Outcome:** evidence of how the library behaves in this app, with trusted input, before the design is fixed.

- **Scope and approach:**
  - a throwaway page on a local scratch branch: a bare `TransformWrapper` sized as D1 says, with a capture-phase listener in front;
  - Playwright scripts outside the repository, run in headless Chrome and WebKit.

- **Prerequisites:** None.

- **Acceptance:** observations O1–O16 recorded in design, with the method in `notes.md`.

- **TDD approach:** not test-first: an investigation whose findings become task 2–5 regressions.

- **Verification:** the recorded observations.

- **Risks and decisions:** what headless input can't show is listed in design for manual checks.

- [x] 1.1 Build the prototype page and drive it with trusted wheel, mouse, keyboard and touch input in Chrome, and wheel, mouse and keyboard input in WebKit.

- [x] 1.2 Record O1–O16 in design and the method in `notes.md`, and rewrite the plan from them.

## 2. `PanZoomStage`, the wheel rule, the Safari pinch and settling

- **PR delivery:** PR-A.

- **Outcome:** one component for both previews that configures the library, owns the wheel and the Safari pinch, and reports the shown and settled zoom.

- **Scope and approach:**
  - add `react-zoom-pan-pinch@4.4.0`;
  - `frontend/src/components/ui/PanZoomStage.tsx`, exported from `#/components/ui` (D1–D3);
  - in `media/zoom.ts`: `wheelOwner` rewritten, and new `wheelZoom` and `boundedTransform`;
  - `media/wheel-gesture.ts` reused.

- **Prerequisites:** Task 1.

- **Acceptance:** D1–D3, and the state table's rows for the library transform, the shown and settled zoom, the zoom activities, the wheel gesture, the zoom holder and the Safari pinch.

- **TDD approach:** tests fail first, on behaviour:
  - the `wheelOwner` rows, `wheelZoom` for each `deltaMode`, and `boundedTransform` at both ends;
  - native events not reaching the library, and zoom and pan events prevented;
  - a page gesture that enters the stage staying the page's;
  - two wheel events before a frame adding up, and a button before that frame discarding the pending target;
  - the holder preventing outside ctrl-wheels and unbinding;
  - the edge handoff only on a new gesture;
  - Safari twins, gesture-first and wheel-first, and a twin outside the stage;
  - each D3 input's end settling once, an older input's end not settling, our `resetTransform`'s library pair not starting a new input, a toggle back to Fit settling once, `onZoomStop` settling only after the next frame, snapping, a pan not settling, and no settle after unmount;
  - `touchcancel` delivering a `touchend` to the wrapper and settling;
  - the grab and grabbing cursor;
  - `atStart`;
  - a still press focusing the stage.

- **Verification:**
  - `zoom.test.ts` and `PanZoomStage.test.tsx`, with the library stubbed at the module boundary. Each behaviour the stub models cites its O-row or source lines.
  - The adapted seeded sequence test over twenty seeds.

- **Risks and decisions:** jsdom has no layout or transforms, so movement is proven in the browser (task 6).

- [x] 2.1 RED: write the tests above; see them fail for the intended reasons.

- [x] 2.2 GREEN: add the dependency and implement `PanZoomStage` and the `zoom.ts` rules.

- [x] 2.3 Adapt the seeded sequence test, and run twenty seeds.

## 3. Buttons and keys

- **PR delivery:** PR-A.

- **Outcome:** `step` and `fit` through the stage's ref, and the stage's keys (D4, D5).

- **Scope and approach:** `PanZoomStage` and `media/zoom.ts`.

- **Prerequisites:** Task 2.

- **Acceptance:** D4 and D5.

- **TDD approach:** tests fail first:
  - `+` from 172 % targets 200 %, bounded and eased, around the centre;
  - Fit calls `resetTransform`;
  - arrows with room pan, and without room aren't handled;
  - `+`, `−` and `0` step and fit;
  - keys from descendants are ignored.

- **Verification:** `PanZoomStage.test.tsx`; the seeded test gains button and key events.

- [x] 3.1 RED: write the tests; see them fail.

- [x] 3.2 GREEN: implement `step`, `fit` and the keys.

## 4. Evidence viewer

- **PR delivery:** PR-A.

- **Outcome:** the viewer uses `PanZoomStage` and requests a sharper image once a zoom settles.

- **Scope and approach:** `components/operator/EvidenceViewer.tsx` and its test (D1, D6).
  - The `Scroller` becomes the `PanZoomStage`, and its content is the fitted image box.
  - `contentKey` is the page and retry; documents align to the top.
  - `sizes` follows the settled zoom.

- **Prerequisites:** Task 3.

- **Acceptance:** the task map's viewer scenarios.

- **TDD approach:** viewer tests fail first:
  - the props passed;
  - the label following the shown zoom;
  - `sizes` and the full-resolution choice following only the settled zoom;
  - a page change remounting;
  - the placeholder only for an error before any load; an error after a load falling back to the last loaded level;
  - Fit available after a pan at 100 %;
  - the announcement once per settle.

- **Verification:** the viewer, Images and Review tests. The existing fit, density and `needsFullResolution` tests pass unchanged.

- **Risks and decisions:** the rail, fit and strip rules don't change.

- [x] 4.1 RED: update the viewer tests; see them fail.

- [x] 4.2 GREEN: wire `PanZoomStage`, the buttons, the settled request, the announcement and the label ("Evidence image; pinch or ctrl+scroll to zoom, scroll or drag to move").

- [x] 4.3 Run the viewer, Images and Review tests.

## 5. Question picture dialog

- **PR delivery:** PR-A.

- **Outcome:** the dialog zooms and pans as the viewer does, from 1× to 4×. Its arrow keys change picture at Fit and pan above it, and Whole photo keeps the zoom.

- **Scope and approach:** `components/processing/QuestionFigureDialog.tsx` and its test.
  - The `Canvas` keeps its fitted size and drops `--zoom`.
  - `contentKey` is the picture; Whole photo resizes the content without a new key.
  - The tab stop comes from the shown zoom.

- **Prerequisites:** Task 3.

- **Acceptance:** the task map's dialog scenarios.

- **TDD approach:** dialog tests fail first:
  - arrows at Fit change picture; above Fit the stage pans with room, and without room the dialog prevents them and does nothing;
  - the tab stop follows the shown zoom, set only above Fit;
  - Whole photo keeps the zoom, the marks setting and focus, both ways;
  - the label is rounded from the shown zoom.

- **Verification:** the processing tests.

- **Risks and decisions:** the dialog's focus order doesn't change.

- [x] 5.1 RED: update the dialog tests; see them fail.

- [x] 5.2 GREEN: wire `PanZoomStage`, the buttons and the tab stop; remove `--zoom`.

- [x] 5.3 Run the processing tests.

## 6. Remove the replaced code, update docs, check in the browser

- **PR delivery:** PR-A.

- **Outcome:** no replaced code remains; the docs describe the new model; the browser evidence is on the PR.

- **Scope and approach:**
  - delete `media/usePanZoom.ts` and its test, `media/useSettledZoom.ts` and its test, `components/ui/pan-cursor.ts` and its export, and `anchorScroll`;
  - update `frontend/ARCHITECTURE.md`'s viewer and dialog paragraphs.

- **Prerequisites:** Tasks 4 and 5.

- **Acceptance:** no import of a removed module; the docs match the code; every browser check below passes.

- **TDD approach:** a deletion. The suite and the unused-code check prove nothing still depends on the removed code.

- **Verification:**
  - `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm format:check`, `pnpm test:frontend` and `pnpm build`, with the bundle size against `main`;
  - headless Chrome and WebKit on the fixture pages;
  - a demo recording with the `demo-record` skill (1920 × 1080, silent, title and end cards).

- [x] 6.1 Delete the replaced modules and exports, then run the checks above and record the bundle size.

- [x] 6.2 Update `frontend/ARCHITECTURE.md` for both previews.

- [x] 6.3 Run design's production acceptance matrix in headless Chrome and WebKit for Review › Lots, the Processing Images viewer and the question dialog, fix any failure, and attach captures.

- [x] 6.4 Record the demo and attach it to the PR.

- [x] 6.5 List the manual checks in the PR: a trackpad pinch and two-finger pan, a pinch straight after a page scroll, Safari's real pinch, a phone or tablet, and a pen.

## 7. Sync specs and archive

- **PR delivery:** PR-Z.

- **Outcome:** the `photo-framing` and `capture-media` deltas are merged into the main specs, every box is checked, and the change is archived.

- **Prerequisites:** PR-A merged.

- **Verification:**
  - `pnpm openspec:overlap --change bi-057-zoom-previews-with-pan-zoom-library`;
  - strict validation;
  - the archive output shows both deltas applied, and no delta remains pending;
  - no unchecked box.

- [x] 7.1 Reconcile `tasks.md` so every box outside this task is checked, checking only work already done.

- [x] 7.2 Run the overlap check, then sync the `photo-framing` and `capture-media` deltas. Confirm from the output that the RENAMED requirement and every MODIFIED one applied. If the sync is refused or conflicts, stop and resolve it before archiving.

- [x] 7.3 Record final open items in `notes.md`, archive the change, update the index link, and set BI-057 to Done with its evidence.

## Delivery evidence and lifecycle follow-up

- **Each PR records:** the reviewed SHA, the review rounds, the checks and the CI results.
- **Evidence:** browser captures and the demo recording are attached to the PR, not committed.
- **BI-057's status:**

  | Status      | Set when                               | Set in              |
  | ----------- | -------------------------------------- | ------------------- |
  | Planned     | —                                      | The plan PR         |
  | In progress | Implementation starts                  | PR-A's first commit |
  | In review   | —                                      | PR-A, before review |
  | Done        | Once PR-A has merged with its evidence | PR-Z (7.3)          |
