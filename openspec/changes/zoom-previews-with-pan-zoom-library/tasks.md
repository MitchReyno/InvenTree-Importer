# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Reuse recommendation: adopt `react-zoom-pan-pinch` 4.4.0. Keep only the wheel-ownership guard, Safari pinch, stepped image requests, button levels and the settled announcement as our own code.
- Design: [design.md](design.md) (D1–D7).
- Specs: in [photo-framing](specs/photo-framing/spec.md), one RENAMED and four MODIFIED requirements; in [capture-media](specs/capture-media/spec.md), one MODIFIED requirement.
- Change name: `zoom-previews-with-pan-zoom-library`. Item: BI-057 in [the functionality index](../../../docs/PLANNED_FUNCTIONALITY.md).

## Completion and commit ordering

- Check a box only after its work is done and verified, and stage the `tasks.md` update in the commit that delivers the work.
- Leave review, CI and merge lines unchecked until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Proof of fit | Investigation | None | Go or no-go recorded in `notes.md` against design's risk list |
| 2. `PanZoomStage` and the wheel guard | Behaviour (shared) | Task 1 go | D1–D4 and D7 through the wrapper's and guard's tests, including the seeded sequence test |
| 3. Evidence viewer | Behaviour | Task 2 | photo-framing: "Zoom in on a marking", "A pinch straight after a page scroll", "Double-click to zoom and back", "Zoom eases", every scenario of "A wheel gesture keeps one owner", "Drag to pan", "A released drag carries on", "A tall document at Fit", "Touch at Fit", "Pages change mid-drag", "Buttons after a wheel zoom", "Arrow keys in the viewer"; capture-media: "Viewer zoom", "A smooth zoom requests images by step" |
| 4. Question picture dialog | Behaviour | Task 2 | photo-framing: "Pinch on a trackpad", "Touch pinch", "A still press focuses the picture", "Arrow keys after a wheel zoom" |
| 5. Remove the custom gesture code, update docs, browser check | Refactor, docs and evidence | Tasks 3 and 4 | No reference to the removed modules; `frontend/ARCHITECTURE.md` matches the code; captures and demo recording on the PR |
| 6. Sync specs and archive | Lifecycle | PR-A merged | Change archived |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Both previews zoom and pan through the library; the custom gesture code is gone | Tasks 1–5 | The two zoom models must never mix, and removing `usePanZoom.ts` needs both surfaces switched. The proof of fit gates the PR before any deletion. | Plan merged | `main`; `feat/zoom-previews-with-pan-zoom-library`; `feat(zoom-previews-with-pan-zoom-library): zoom and pan previews with react-zoom-pan-pinch` | Frontend checks, the seeded sequence test, build size recorded, browser captures and a demo recording, local review clean, CI green |
| PR-Z | Sync the `photo-framing` and `capture-media` deltas and archive | Task 6 | Closes the change | PR-A merged | `main`; `docs/zoom-previews-with-pan-zoom-library-archive`; `docs(zoom-previews-with-pan-zoom-library): sync specs and archive` | Overlap check, strict validation, no unchecked box, review, CI green |

The plan lands first on `docs/zoom-previews-with-pan-zoom-library-plan`, as `docs(zoom-previews-with-pan-zoom-library): plan the switch to react-zoom-pan-pinch`.

## 1. Proof of fit

- **PR delivery:** PR-A.
- **Outcome:** evidence that `react-zoom-pan-pinch` 4.4.0 works in this app for every point design relies on, before any custom code is removed.
- **Scope and approach:**
  - add the dependency to `frontend/package.json`, with the lockfile;
  - wire the viewer's fitted image through a bare `TransformWrapper` on a scratch branch commit;
  - drive it in headless Chrome on the fixture pages.
- **Prerequisites:** None.
- **Acceptance:** each check below passes, or the change stops and design is revised. Record the result in `notes.md` either way.
- **TDD approach:** not test-first. This is an investigation whose evidence is a browser run; its findings become the regressions of tasks 2–4.
- **Verification:** headless Chrome scripts outside the repository, with results in `notes.md` and on the PR.
- **Risks and decisions:** if a check fails narrowly (for example, the keyboard), design names a fallback. If the core model fails (StrictMode, the guard, bounds), stop and ask Mitch.

- [ ] 1.1 Add `react-zoom-pan-pinch@4.4.0`, then record the `pnpm build` bundle size before and after.
- [ ] 1.2 Check the library in the app:
  - [ ] 1.2.1 it mounts and unmounts cleanly under React 19 StrictMode, with no console errors;
  - [ ] 1.2.2 a document taller than the stage pans vertically at scale 1 and starts at its top;
  - [ ] 1.2.3 a capture-phase listener that stops propagation keeps a wheel event from the library, and the page scrolls;
  - [ ] 1.2.4 with `wheel.wheelDisabled`, a plain wheel pans and a ctrl-wheel zooms around the pointer, eased;
  - [ ] 1.2.5 keyboard panning works on a focused wrapper;
  - [ ] 1.2.6 with `releaseAtBounds`, a touch drag (Chrome's touch emulation) at Fit scrolls the page;
  - [ ] 1.2.7 `onTransform` and `onZoomStop` report the scale during and after an eased zoom;
  - [ ] 1.2.8 a double-click toggles from scale 1 to exactly 2 and back, eased;
  - [ ] 1.2.9 changing the wrapper's `key` mid-drag ends the drag, with no movement carried onto the new content.
- [ ] 1.3 Record go or no-go in `notes.md`. On no-go, stop and revise the plan with Mitch.

## 2. `PanZoomStage` and the wheel guard

- **PR delivery:** PR-A.
- **Outcome:** one wrapper for both previews. It:
  - configures the library;
  - reports the shown and settled zoom;
  - steps and fits with animation;
  - guards wheel ownership;
  - handles Safari's pinch;
  - swaps in a sharper image without a gap.
- **Scope and approach:**
  - `frontend/src/media/PanZoomStage.tsx` (D1, D3);
  - `media/zoom.ts`'s simplified `wheelOwner` (D2);
  - the guard and window holder, reusing `media/wheel-gesture.ts` (D2);
  - Safari pinch (D7);
  - `media/useLoadedSource.ts` (D4).
- **Prerequisites:** Task 1 go.
- **Acceptance:** design D1–D4 and D7, and the state table's invariants.
- **TDD approach:** tests fail first on behaviour:
  - `wheelOwner` table rows;
  - the guard stopping native events and passing owned ones;
  - the holder preventing owned events outside the stage and unbinding 200 ms after the last moving event;
  - the settled zoom changing once per gesture;
  - `step` and `fit` calling the library;
  - a preload that fails keeping the current source.
- **Verification:**
  - `zoom.test.ts` and `PanZoomStage.test.tsx`, with the library stubbed at the module boundary and the stub citing the 4.4.0 code it models;
  - the adapted seeded sequence test, rerun over twenty seeds.
- **Risks and decisions:** jsdom has no layout or transforms, so movement is proven in the browser (task 5).

- [ ] 2.1 RED: rewrite `zoom.test.ts`'s ownership table for design D2's rows, and add the wrapper, guard, holder, settled-zoom and loaded-source tests. See them fail for the intended reasons.
- [ ] 2.2 GREEN: implement `wheelOwner`, `PanZoomStage`, the guard and holder, the Safari pinch and `useLoadedSource`.
- [ ] 2.3 Adapt the seeded sequence test to the guard: still events, ctrl changes, pointer exits and `contentKey` changes, with the invariants from design's verification strategy. Run twenty seeds.

## 3. Evidence viewer

- **PR delivery:** PR-A.
- **Outcome:** the viewer:
  - zooms by a pinch, ctrl+scroll, a double-click or the buttons, eased;
  - pans by a plain scroll, a drag with momentum, touch or the keys;
  - hands the wheel to the page when it can't move;
  - requests a sharper image once a zoom settles.
- **Scope and approach:** `components/operator/EvidenceViewer.tsx` and its test (D1, D3–D6). The `Scroller` becomes the `PanZoomStage`, and its content is the fitted image box. `contentKey` is the page and retry; `initialAlign` is top for documents.
- **Prerequisites:** Task 2.
- **Acceptance:** the task map's viewer scenarios.
- **TDD approach:** viewer tests fail first:
  - the props passed;
  - the label and buttons following a reported scale;
  - `sizes` changing only on the settled zoom;
  - a page change resetting;
  - the stage disabled on a failed image.
- **Verification:**
  - the viewer and Images tests;
  - the existing density and `needsFullResolution` tests still pass.
- **Risks and decisions:** the rail, fit and strip rules must not change. Their tests stay as they are.

- [ ] 3.1 RED: update the viewer tests to the new model; see them fail.
- [ ] 3.2 GREEN: wire `PanZoomStage`, the stepped buttons, the settled `requestZoom` and the label ("Evidence image; pinch or ctrl+scroll to zoom, scroll or drag to move").
- [ ] 3.3 Run the viewer, Images and Review tests.

## 4. Question picture dialog

- **PR delivery:** PR-A.
- **Outcome:** the dialog:
  - zooms and pans as the viewer does, from 1× to 4×;
  - keeps its arrow keys changing picture at Fit and panning when zoomed;
  - keeps Whole photo resetting the zoom.
- **Scope and approach:** `components/processing/QuestionFigureDialog.tsx` and its test (D1, D3, D5, D6). The `Canvas` keeps its fitted size and drops `--zoom`. Keyboard panning is on only above Fit.
- **Prerequisites:** Task 2.
- **Acceptance:** the task map's dialog scenarios.
- **TDD approach:** dialog tests fail first:
  - the arrow keys at Fit changing picture, and above Fit not;
  - the stage's tab stop only above Fit;
  - Whole photo resetting through `contentKey`;
  - the rounded label from a reported scale.
- **Verification:** the processing tests.
- **Risks and decisions:** the dialog's focus order must not change.

- [ ] 4.1 RED: update the dialog tests; see them fail.
- [ ] 4.2 GREEN: wire `PanZoomStage`, the stepped buttons and the keyboard flag; remove `--zoom`.
- [ ] 4.3 Run the processing tests.

## 5. Remove the custom gesture code, update docs, browser check

- **PR delivery:** PR-A.
- **Outcome:** no custom drag, anchoring or wheel-zoom code remains; the docs describe the library model; the browser evidence is on the PR.
- **Scope and approach:**
  - delete `media/usePanZoom.ts` and its test, `components/ui/pan-cursor.ts` and its export, and `anchorScroll`;
  - update `frontend/ARCHITECTURE.md`'s viewer and dialog paragraphs.
- **Prerequisites:** Tasks 3 and 4.
- **Acceptance:** no import of a removed module; the docs match the code; every browser check below passes.
- **TDD approach:** a deletion. The existing suite and the unused-code check prove nothing still depends on the removed code.
- **Verification:**
  - `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm test:unused`, `pnpm format:check`, `pnpm test:frontend` and `pnpm build`;
  - headless Chrome on the fixture pages;
  - a demo recording with the `demo-record` skill (1920 × 1080, silent, title and end cards).
- **Risks and decisions:** the build size from task 1.1 is recorded in the PR.

- [ ] 5.1 Delete the replaced modules and exports, then run the checks above.
- [ ] 5.2 Update `frontend/ARCHITECTURE.md` for both previews.
- [ ] 5.3 Check in the browser and attach captures:
  - eased zoom;
  - momentum;
  - double-click;
  - wheel pan with the page handover at an edge;
  - a page scroll passing over a preview;
  - a ctrl-wheel at Fit not zooming the page;
  - a tall document;
  - the arrow keys in both previews;
  - Whole photo;
  - a touch drag at Fit;
  - a touch pinch;
  - a sharper image swapping in without a blank frame.
- [ ] 5.4 Record the demo and attach it to the PR.
- [ ] 5.5 List the manual checks in the PR: a real trackpad, Safari's pinch, a phone or tablet, and a pen.

## 6. Sync specs and archive

- **PR delivery:** PR-Z.
- **Outcome:** the `photo-framing` and `capture-media` deltas are merged into the main specs, every box is checked, and the change is archived.
- **Prerequisites:** PR-A merged.
- **Verification:** `pnpm openspec:overlap --change zoom-previews-with-pan-zoom-library`, strict validation, and no unchecked box.

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked, checking only work already done.
- [ ] 6.2 Run the overlap check, then sync the `photo-framing` and `capture-media` deltas.
- [ ] 6.3 Record final open items in `notes.md`, archive the change, and update the index link and BI-057's status.

## Delivery evidence and lifecycle follow-up

- **Each PR records:** the reviewed SHA, the review rounds, the checks and the CI results.
- **Evidence:** browser captures and the demo recording are attached to the PR, not committed.
- **BI-057's status:**
  1. Planned once this plan merges;
  2. In progress while PR-A is built;
  3. In review while it is reviewed;
  4. Done once it merges with its evidence.
