# Change proposal

## Problem and intended outcome

The app's two zoomable image previews zoom only by their − and + buttons and pan only by scrollbars or arrow keys. Inspecting a part marking means clicking + several times, then hunting for the marking with the scrollbars, then doing it again for the next one. An operator expects a zoomable picture to zoom under the wheel and to move by dragging.

The outcome: over a zoomable preview, the scroll wheel or a trackpad pinch zooms in and out around the pointer, and dragging the picture pans it. The buttons, Fit, keyboard panning and the image quality rules keep working.

Mitch asked for this on 2026-12-11: "make the live image previews which have zoom controls, zoomable via scroll and able to pan around by dragging".

## Change identity and linked items

- Change: `bi-047-zoom-previews-by-wheel-and-drag`
- Item: BI-047 — Zoom previews with the wheel and pan by dragging, in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

## Current behavior and evidence

Two previews have zoom controls (searched `Zoom in` and `zoom` across `frontend/src`):

- **The evidence viewer** (`components/operator/EvidenceViewer.tsx`): Review › Lots and the Processing › Images dialog.
  - Zoom is a number from 1 to 3 in steps of 0.5, set by − and + buttons and Fit.
  - The image is sized `fit.width × zoom` by `fit.height × zoom` inside a focusable `Scroller` with `overflow: auto`.
  - The image's `sizes` and the switch to the full-resolution page follow `fit.width × zoom` (capture-media "Viewer zoom" scenarios).
  - The wheel scrolls the scroller when it overflows, as with a tall document at Fit, and the page otherwise. Dragging does nothing.
- **The question picture dialog** (`components/processing/QuestionFigureDialog.tsx`):
  - Zoom levels are 100, 150, 200, 300 and 400 %, from − and + and Fit.
  - The `Canvas` is sized in CSS from the stage height, the picture's ratio and the zoom, inside a `Stage` with `overflow: auto`.
  - A zoomed stage is focusable, and the arrow keys scroll it. The dialog's own Left and Right step between pictures only when the stage isn't focused at zoom.
  - The wheel scrolls the zoomed stage. Dragging does nothing.
- Other surfaces mention zoom only as a `cursor: zoom-in` on tiles that open one of these two (`EvidenceTile`, `FigureTile`, `ProcessingImageCard`), and as `zoomText` in `processing/question-figures.ts`, which describes figure layout for the agent and is unaffected.
- No code in the frontend handles `wheel` today. The only drags are the region editor's and crop dialog's handles (react-moveable, in `RegionStage` and `RotatedCropSelection`) and Capture's evidence drag and drop (dnd-kit); none pans an image.

## Scope and non-goals

In scope:

- The evidence viewer and the question picture dialog:
  - The wheel or a trackpad pinch zooms continuously around the pointer, within each surface's existing range.
  - A primary-button mouse drag pans when the picture overflows.
- − and + step to the next fixed level from any zoom, and the shown percentage rounds.
- The viewer's requested image size and full-resolution switch follow zoom rounded up to its 0.5 steps, so a smooth zoom doesn't keep changing the request.
- A shared, tested zoom helper and hook both surfaces use.

Non-goals:

- **Touch pinch-zoom, one-finger pan and pen drag.** Touch and pen keep their native behaviour. A touch gesture layer is a separate decision, because it competes with page scrolling and the browser's own zoom.
- **Other images.** Tiles, chips, the region editor (which has its own drag handles) and Capture rows have no zoom.
- **Settings:** no new setting, and no change to zoom ranges or stage sizes.

## Reuse and dependency assessment

Checked on 2026-12-11 with `npm view` and against `frontend/package.json`. No gesture or zoom package is installed; `react-moveable` 0.56.0 is installed for the region editor's and crop dialog's handles.

| Option                                                                                                         | Fit                                                                                                                                                                                                                   | Pros                                                                               | Cons                                                                                                                                         | Verdict    |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| Custom hook on the existing scrollers                                                                          | Full: zooms the same sized image the viewer already requests by size, keeps native scrollbars, keyboard scrolling and the density rules                                                                               | Small (a pure helper and one hook); no dependency; both surfaces keep their layout | The pointer anchoring and wheel normalisation are ours to test                                                                               | **Chosen** |
| [react-zoom-pan-pinch](https://www.npmjs.com/package/react-zoom-pan-pinch) 4.4.0 (MIT, updated 2026-11-19)     | Partial: zooms with a CSS `transform: scale`, so the image is not re-requested at the zoomed size and native scrollbars and keyboard scrolling stop working; overlays and the 100–400 % levels would need its own API | Handles wheel, pinch, touch and inertia                                            | Replaces both surfaces' scroll model and the capture-media density rule; a transform-scaled image is blurry until a larger one is swapped in | Rejected   |
| [@use-gesture/react](https://www.npmjs.com/package/@use-gesture/react) 10.3.1 (MIT, last published 2024-03-21) | Partial: normalises wheel and drag events, but the zoom, anchoring and scrolling would still be ours                                                                                                                  | Mature event normalisation                                                         | A dependency for about 40 lines of event code; no release for over two years                                                                 | Rejected   |
| [@panzoom/panzoom](https://www.npmjs.com/package/@panzoom/panzoom) 4.6.2 (MIT, updated 2026-04-02)             | Partial: transform-based like react-zoom-pan-pinch, framework-free                                                                                                                                                    | Small                                                                              | Same transform and scrollbar trade-offs, plus manual React integration                                                                       | Rejected   |

A custom hook is justified: both surfaces already zoom by laying the image out larger in a native scroller, which is what keeps scrollbars, keyboard panning and resolution switching working. The new behaviour is input on top of that model, not a new rendering model.

## Capabilities and impact

- **Modified capabilities:**
  - `photo-framing` gains four requirements (wheel zoom, wheel gesture ownership, drag pan, stepped buttons) that cover both previews.
  - `capture-media`'s "Media previews fit their surface" now bases the viewer's image request on the zoom rounded up to a 0.5 step.
- **Frontend only:** two components, a new helper and hook under `frontend/src/media/`, and their tests.
- **Unchanged:** no contract, server or persisted state changes.

## Risks and open decisions

- **Wheel ownership.** Design D2 settles who owns a wheel gesture in one table:

  - a pinch or ctrl-wheel that starts over the stage zooms the preview;
  - a gesture that started elsewhere keeps scrolling;
  - at Fit, a plain wheel first scrolls a tall document, then zooms in forward and scrolls the page backward;
  - above Fit, it zooms.

  Mitch's request names scroll-to-zoom directly.
- None needs a decision from Mitch before implementation. The slow-wheel trade-off (design risks) is raised with him in the PR.
