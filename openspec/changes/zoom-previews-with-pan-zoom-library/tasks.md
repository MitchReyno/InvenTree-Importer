# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Reuse recommendation: adopt `react-zoom-pan-pinch` 4.4.0 for rendering, panning, momentum, touch and animation, with thin adapters of our own where the app needs an exact contract.
- Design: [design.md](design.md) (D1–D10, with the library source table).
- Specs: one RENAMED and four MODIFIED requirements in [photo-framing](specs/photo-framing/spec.md); one MODIFIED requirement in [capture-media](specs/capture-media/spec.md).
- Change name: `zoom-previews-with-pan-zoom-library`. Item: BI-057 in [the functionality index](../../../docs/PLANNED_FUNCTIONALITY.md).

## Completion and commit ordering

- Check a box only after its work is done and verified, and stage the `tasks.md` update in the commit that delivers the work.
- Leave review, CI and merge lines unchecked until they happen.
- The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Proof of fit | Investigation | None | Go or no-go recorded in `notes.md`, against design's risk list |
| 2. `PanZoomStage`, the wheel adapter and the zoom lifecycle | Behaviour (shared) | Task 1 go | D1–D4 and D10 through the component's and adapters' tests, including the seeded sequence test |
| 3. Mouse, touch, keyboard, double-click and Safari adapters | Behaviour (shared) | Task 2 | D5–D8 through the adapters' tests |
| 4. A stale-safe sharper image | Behaviour (shared) | Task 2 | D9 through `useLoadedSource`'s tests |
| 5. Evidence viewer | Behaviour | Tasks 3 and 4 | photo-framing: "Zoom in on a marking", "A pinch straight after a page scroll", "Double-click to zoom and back", "Zoom eases", every scenario of "A wheel gesture keeps one owner", "Drag to pan", "A released drag carries on", "A tall document at Fit", "Releasing a drag over a control", "Touch at Fit", "Pages change mid-drag", "Buttons after a wheel zoom", "Arrow keys in the viewer", "Arrow keys with nowhere to move"; capture-media: "Viewer zoom", "A smooth zoom requests images by step" |
| 6. Question picture dialog | Behaviour | Task 3 | photo-framing: "Pinch on a trackpad", "Touch pinch", "Whole photo keeps the zoom", "A still press focuses the picture", "Arrow keys after a wheel zoom" |
| 7. Remove the replaced code, update docs, check in the browser | Refactor, docs and evidence | Tasks 5 and 6 | No reference to removed modules; `frontend/ARCHITECTURE.md` matches the code; captures and demo recording on the PR |
| 8. Sync specs and archive | Lifecycle | PR-A merged | Change archived |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Both previews zoom and pan through the library and our adapters; the replaced custom code is gone | Tasks 1–7 | The two zoom models must never mix, and removing `usePanZoom.ts` needs both surfaces switched. Task 1's prototype is throwaway; its results and the dependency land in PR-A | Plan merged | `main`; `feat/zoom-previews-with-pan-zoom-library`; `feat(zoom-previews-with-pan-zoom-library): zoom and pan previews with react-zoom-pan-pinch` | Frontend checks, the seeded sequence test, build size recorded, browser and WebKit checks, captures and a demo recording, local review clean, CI green |
| PR-Z | Sync the `photo-framing` and `capture-media` deltas and archive | Task 8 | Closes the change | PR-A merged | `main`; `docs/zoom-previews-with-pan-zoom-library-archive`; `docs(zoom-previews-with-pan-zoom-library): sync specs and archive` | Overlap check, strict validation, no pending delta, no unchecked box, review, CI green |

The plan lands first on `docs/zoom-previews-with-pan-zoom-library-plan`, as `docs(zoom-previews-with-pan-zoom-library): plan the switch to react-zoom-pan-pinch`.

## 1. Proof of fit

- **PR delivery:** PR-A.
- **Outcome:** evidence that the library works in this app for every point design relies on, before any custom code is removed.
- **Scope and approach:**
  - Add the dependency to `frontend/package.json` and the lockfile. That commit stays in PR-A.
  - Build a throwaway prototype on a local scratch branch: the viewer's fitted image inside a bare `TransformWrapper` sized as D1 says, with a capture-phase listener in front.
  - Drive it in headless Chrome and Playwright's WebKit on the fixture pages.
  - The prototype is not merged. Its results go in `notes.md` and on the PR.
- **Prerequisites:** None.
- **Acceptance:** each check below passes, or the change stops and the design is revised with Mitch. Record the result in `notes.md` either way.
- **TDD approach:** not test-first. This is an investigation whose evidence is a browser run; its findings become the regressions of tasks 2–6.
- **Verification:** browser scripts kept outside the repository, with results in `notes.md` and on the PR.
- **Risks and decisions:** a narrow failure follows the fallback that design names. A failure of the core model (StrictMode, wrapper sizing, the capture adapters, bounded `setTransform`) stops the change.

- [ ] 1.1 Add `react-zoom-pan-pinch@4.4.0`, and record the `pnpm build` bundle size before and after.
- [ ] 1.2 Check in the prototype:
  - [ ] 1.2.1 it mounts and unmounts cleanly under React 19 StrictMode, with no console errors;
  - [ ] 1.2.2 with the wrapper at the stage's size, a portrait photo's hit area is the whole stage, and a document taller than the stage starts at its top and pans vertically at scale 1;
  - [ ] 1.2.3 a capture-phase listener on the stage that stops propagation keeps wheel and touch events from the library, and the page scrolls;
  - [ ] 1.2.4 with `wheel.disabled`, a plain wheel pans through `trackPadPanning`, for both pixel-mode and line-mode (`deltaMode` 1) events;
  - [ ] 1.2.5 an unanimated `setTransform` from the adapter zooms around a point, and with `zoomAnimation.size: 0` the scale never leaves the range;
  - [ ] 1.2.6 an animated `setTransform` and `resetTransform` ease, and their promises resolve when the animation ends;
  - [ ] 1.2.7 `onTransform` reports each frame, and `onPinchStart`/`onPinchStop` fire for a touch pinch (Chrome's touch emulation);
  - [ ] 1.2.8 delivering a `touchend` with no touches after a `touchcancel` ends the library's touch pan;
  - [ ] 1.2.9 changing the wrapper's `key` mid-drag ends the drag, with no movement carried onto the new content;
  - [ ] 1.2.10 in WebKit, dispatched `gesturestart`/`gesturechange` events interleaved with ctrl-wheel twins zoom once per change;
  - [ ] 1.2.11 the library renders in jsdom when stubbed at the module boundary, for the unit tests.
- [ ] 1.3 Record go or no-go in `notes.md`. On no-go, stop and revise the plan with Mitch.

## 2. `PanZoomStage`, the wheel adapter and the zoom lifecycle

- **PR delivery:** PR-A.
- **Outcome:** one component for both previews. It:
  - sizes and configures the library;
  - owns every wheel event over the stage;
  - reports the shown and settled zoom from an explicit lifecycle;
  - steps and fits to bounded targets.
- **Scope and approach:**
  - `frontend/src/components/ui/PanZoomStage.tsx`, exported from `#/components/ui` (D1, D3, D4);
  - in `media/zoom.ts`: `wheelOwner` rewritten, `wheelZoom` normalised by `deltaMode`, `boundedTransform` (D2, D4);
  - the wheel adapter and window holder as a hook in `media/`, reusing `media/wheel-gesture.ts` (D2).
- **Prerequisites:** Task 1 go.
- **Acceptance:** design D1–D4, and the state table's rows for the transform, the shown and settled zoom, the zoom in progress, the gesture owner and the holder.
- **TDD approach:** tests fail first, on behaviour:
  - the `wheelOwner` rows, including Shift, diagonals, zero deltas and modifiers;
  - `wheelZoom` for each `deltaMode`;
  - `boundedTransform` at both ends;
  - native events reaching the tracker but not the library;
  - preview events always prevented, including ctrl at Fit both ways and sideways or zero-`deltaY` ctrl;
  - the holder preventing outside events, then unbinding;
  - the edge handoff only on a new gesture;
  - a pause inside one wheel gesture not settling it;
  - a pan after a zoom not moving the settled zoom;
  - the snap at the ends;
  - `step` and `fit` calling bounded, animated transforms.
- **Verification:**
  - `zoom.test.ts` and `PanZoomStage.test.tsx`, with the library stubbed at the module boundary. The stub cites the design table's lines for each behaviour it models.
  - The adapted seeded sequence test over twenty seeds, with design's generated events and invariants.
- **Risks and decisions:** jsdom has no layout or transforms. Movement is proven in the browser (task 7).

- [ ] 2.1 RED: write the tests above; see them fail for the intended reasons.
- [ ] 2.2 GREEN: implement `PanZoomStage`, the `zoom.ts` rules and the wheel adapter, and wire the lifecycle.
- [ ] 2.3 Adapt the seeded sequence test, and run twenty seeds.

## 3. Mouse, touch, keyboard, double-click and Safari adapters

- **PR delivery:** PR-A.
- **Outcome:** each input the library doesn't handle to the app's contract has an adapter (D5–D8), mounted by `PanZoomStage`.
- **Scope and approach:** hooks in `media/` for:
  - touch ownership and `touchcancel`;
  - double-click and double-tap;
  - the keys;
  - click suppression and still-press focus;
  - the Safari pinch with twin suppression.

  Their state follows the design's state table.
- **Prerequisites:** Task 2.
- **Acceptance:** design D5–D8, and the state table's rows for the touch owner, the tap record, the Safari pinch and drag-moved.
- **TDD approach:** tests fail first:
  - **Touch:** native or preview decided by the first move, including diagonals, a second finger and `touchcancel`.
  - **Double-tap:** rejected after a swipe followed by a tap, and accepted for two qualifying taps.
  - **Double-click:** toggles Fit and 200 %.
  - **Keys:**
    - arrows with and without room, and not prevented when there's no room;
    - `+`, `−` and `0` by the app's levels;
    - keys from a descendant or the toolbar ignored.
  - **Clicks and focus:** a click after a drag, released outside the stage, is suppressed; a still press focuses the stage; right and middle presses don't pan.
  - **Safari:** twins don't double-zoom; disabled mid-pinch stops it.
- **Verification:** the adapters' tests; the seeded test gains touch, Safari and key events.
- **Risks and decisions:** jitter under 5 px is accepted (D8).

- [ ] 3.1 RED: write the adapter tests; see them fail.
- [ ] 3.2 GREEN: implement the adapters and mount them in `PanZoomStage`.
- [ ] 3.3 Extend the seeded test's generator with touch, Safari and key events, and rerun twenty seeds.

## 4. A stale-safe sharper image

- **PR delivery:** PR-A.
- **Outcome:** a sharper source swaps in only for its own request, with no blank frame (D9).
- **Scope and approach:** `frontend/src/media/useLoadedSource.ts`.
- **Prerequisites:** Task 2.
- **Acceptance:** design D9; capture-media "A smooth zoom requests images by step".
- **TDD approach:** tests fail first:
  - out-of-order completions commit only the latest;
  - a page change during a decode drops the old result;
  - a failure keeps the shown source;
  - the committed URL is the preload's `currentSrc`;
  - a page's first source renders directly.
- **Verification:** `useLoadedSource.test.tsx`, with `Image` stubbed.
- **Risks and decisions:** a failed preload is silent by design.

- [ ] 4.1 RED: write the tests; see them fail.
- [ ] 4.2 GREEN: implement `useLoadedSource`.

## 5. Evidence viewer

- **PR delivery:** PR-A.
- **Outcome:** the viewer uses `PanZoomStage`. It zooms, pans and hands over to the page as the deltas say, and requests a sharper image once a zoom settles.
- **Scope and approach:** `components/operator/EvidenceViewer.tsx` and its test (D1, D3, D9).
  - The `Scroller` becomes the `PanZoomStage`, and its content is the fitted image box.
  - `contentKey` is the page and retry; documents align to the top.
  - The image source comes from `useLoadedSource`.
- **Prerequisites:** Tasks 3 and 4.
- **Acceptance:** the task map's viewer scenarios.
- **TDD approach:** viewer tests fail first:
  - the props passed;
  - the label following the shown zoom;
  - `sizes` and the full-resolution choice following only the settled zoom;
  - a page change remounting;
  - the stage disabled on a failed image.
- **Verification:** the viewer, Images and Review tests. The existing fit, density and `needsFullResolution` tests still pass unchanged.
- **Risks and decisions:** the rail, fit and strip rules don't change.

- [ ] 5.1 RED: update the viewer tests; see them fail.
- [ ] 5.2 GREEN: wire `PanZoomStage`, the stepped buttons, the settled request through `useLoadedSource`, the announcement and the label ("Evidence image; pinch or ctrl+scroll to zoom, scroll or drag to move").
- [ ] 5.3 Run the viewer, Images and Review tests.

## 6. Question picture dialog

- **PR delivery:** PR-A.
- **Outcome:** the dialog zooms and pans as the viewer does, from 1× to 4×. Its arrow keys change picture at Fit and pan above it, and Whole photo keeps the zoom.
- **Scope and approach:** `components/processing/QuestionFigureDialog.tsx` and its test (D1, D3, D6).
  - The `Canvas` keeps its fitted size and drops `--zoom`.
  - `contentKey` is the picture; Whole photo resizes the content without a new key.
  - The tab stop comes from the settled zoom.
- **Prerequisites:** Task 3.
- **Acceptance:** the task map's dialog scenarios.
- **TDD approach:** dialog tests fail first:
  - arrows at Fit change picture, and above Fit pan;
  - the tab stop is set only above Fit;
  - Whole photo keeps the zoom, the marks setting and focus, both ways;
  - the label is rounded from the shown zoom.
- **Verification:** the processing tests.
- **Risks and decisions:** the dialog's focus order doesn't change.

- [ ] 6.1 RED: update the dialog tests; see them fail.
- [ ] 6.2 GREEN: wire `PanZoomStage`, the stepped buttons and the tab stop; remove `--zoom`.
- [ ] 6.3 Run the processing tests.

## 7. Remove the replaced code, update docs, check in the browser

- **PR delivery:** PR-A.
- **Outcome:** no replaced code remains; the docs describe the new model; the browser evidence is on the PR.
- **Scope and approach:**
  - delete `media/usePanZoom.ts` and its test, `media/useSettledZoom.ts` and its test, `components/ui/pan-cursor.ts` and its export, and `anchorScroll`;
  - update `frontend/ARCHITECTURE.md`'s viewer and dialog paragraphs.
- **Prerequisites:** Tasks 5 and 6.
- **Acceptance:** no import of a removed module; the docs match the code; every browser check below passes.
- **TDD approach:** a deletion. The suite and the unused-code check prove nothing still depends on the removed code.
- **Verification:**
  - `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm test:unused`, `pnpm format:check`, `pnpm test:frontend` and `pnpm build`;
  - headless Chrome and WebKit on the fixture pages;
  - a demo recording with the `demo-record` skill (1920 × 1080, silent, title and end cards).
- **Risks and decisions:** the bundle size from 1.1 is recorded in the PR.

- [ ] 7.1 Delete the replaced modules and exports, then run the checks above.
- [ ] 7.2 Update `frontend/ARCHITECTURE.md` for both previews.
- [ ] 7.3 Check in the browser and attach captures, covering design's browser list:
  - the wrapper and content rectangles and a document's top alignment;
  - eased buttons and double-click;
  - momentum;
  - the wheel pan handover;
  - a page scroll passing a preview;
  - ctrl-wheel at Fit;
  - the keys in both previews;
  - Whole photo;
  - touch: Fit scroll, pan, diagonal, pinch, double-tap, and a swipe then a tap;
  - a release over a control;
  - the sharper image swapping in.
- [ ] 7.4 Record the demo and attach it to the PR.
- [ ] 7.5 List the manual checks in the PR: a trackpad pinch and two-finger pan, Safari's real pinch, a phone or tablet, and a pen.

## 8. Sync specs and archive

- **PR delivery:** PR-Z.
- **Outcome:** the `photo-framing` and `capture-media` deltas are merged into the main specs, every box is checked, and the change is archived.
- **Prerequisites:** PR-A merged.
- **Verification:**
  - `pnpm openspec:overlap --change zoom-previews-with-pan-zoom-library`;
  - strict validation;
  - the archive output shows both deltas applied, and no delta remains pending;
  - no unchecked box.

- [ ] 8.1 Reconcile `tasks.md` so every box outside this task is checked, checking only work already done.
- [ ] 8.2 Run the overlap check, then sync the `photo-framing` and `capture-media` deltas. Confirm from the output that the RENAMED requirement and every MODIFIED one applied. If the sync is refused or conflicts, stop and resolve it before archiving.
- [ ] 8.3 Record final open items in `notes.md`, archive the change, update the index link, and set BI-057 to Done with its evidence.

## Delivery evidence and lifecycle follow-up

- **Each PR records:** the reviewed SHA, the review rounds, the checks and the CI results.
- **Evidence:** browser captures and the demo recording are attached to the PR, not committed.
- **BI-057's status:**

  | Status | Set when | Set in |
  | --- | --- | --- |
  | Planned | — | This plan's PR |
  | In progress | Implementation starts | PR-A's first commit |
  | In review | — | PR-A, before review |
  | Done | Once PR-A has merged with its evidence | PR-Z (8.3) |
