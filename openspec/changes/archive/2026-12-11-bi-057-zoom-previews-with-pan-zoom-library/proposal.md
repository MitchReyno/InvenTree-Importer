# Change proposal

## Problem and intended outcome

Mitch asked on 2026-12-11 to replace the custom wheel zoom and drag pan with a library, because "the custom implementation feels unpolished". The previews in question are the evidence viewer (Review › Lots, Images) and the question picture dialog. Asked what felt unpolished, he chose all four:

- **jumpy zoom:** wheel and button zooms snap instead of easing;
- **dragging feel:** a drag stops dead on release, with no momentum;
- **page scrolling:** the page and the preview fight over the wheel;
- **missing gestures:** no double-click zoom, no touch pinch or touch pan.

He also decided how a plain scroll behaves. A plain wheel or two-finger swipe over a preview **moves around** a zoomed picture, map style, and scrolls the page when there is nothing left to move. Zoom comes from a pinch, ctrl+scroll, a double-click or the buttons. This reverses the plain-wheel zoom built in `bi-047-zoom-previews-by-wheel-and-drag`. The browser can't tell a mouse wheel from a two-finger swipe, so one of the two had to give way.

The outcome: both previews pan, fling, pinch and animate through a maintained library, with eased buttons and double-click and a pinch that follows the fingers, keep the image quality and announcement rules they have now, and hand the wheel to the page whenever the preview has nothing to do with it.

## Change identity and linked items

- Change: `bi-057-zoom-previews-with-pan-zoom-library`
- Item: BI-057 — Zoom previews with a pan-and-zoom library, in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Follows BI-047 ([archived change](../2026-12-11-bi-047-zoom-previews-by-wheel-and-drag/)), whose requirements this change modifies.

## Current behavior and evidence

- **Zoom by size, pan by scrolling:**
  - `frontend/src/components/operator/EvidenceViewer.tsx` sizes the image to `fit × zoom` inside an `overflow: auto` scroller, at 1–3×;
  - `frontend/src/components/processing/QuestionFigureDialog.tsx` sizes its canvas by a `--zoom` custom property inside an `overflow: auto` stage, at 1–4×;
  - panning is native scrolling in both.
- **Custom gesture code:** `frontend/src/media/usePanZoom.ts` (532 lines) handles:

  - wheel zoom around the pointer;
  - Safari gesture events;
  - mouse drag with a 4 px threshold, pointer capture and click suppression;
  - lost releases;
  - the grab cursor.

  `media/wheel-gesture.ts` (79 lines) tracks the window's one wheel gesture. `media/zoom.ts` holds `wheelOwner`, `stepZoom`, `settle`, `anchorScroll` and `requestZoom`. The zooms are instant, and a released drag stops at once.
- **Fit by shape** (`media/photo-frame.ts`, `viewerFit`):
  - a document fits the stage's width and scrolls vertically at Fit;
  - a strip shortens the stage;
  - a portrait or landscape page shows whole.
- **Image quality:** the viewer requests the image at `fit.width × requestZoom(zoom)` (`sizes`, `needsFullResolution`), so the browser fetches a sharper source at each half step.
- **Dialog keys:** at Fit the arrow keys change picture, and zoomed they scroll the focused stage.
- **Requirements:** BI-047's four requirements in [photo-framing](../../../specs/photo-framing/spec.md) and "Media previews fit their surface" in [capture-media](../../../specs/capture-media/spec.md).

## Scope and non-goals

**In scope:**

- adopting `react-zoom-pan-pinch` in both previews, for rendering, panning, drag momentum, touch pan and pinch, and eased animation of the buttons and double-click;
- the new plain-scroll rule (pan, then hand over to the page) and pinch or ctrl+scroll zoom;
- keeping:
  - the fit sizes;
  - stepped image requests, applied when a zoom settles;
  - the zoom ranges and button levels;
  - Fit;
  - Whole photo;
  - the dialog's arrow keys;
  - the settled live announcement;
- removing the custom gesture code it replaces;
- updating the specs, architecture and tests to match.

**Non-goals:**

- changing the fit rules, the stage sizes or the rail;
- zooming the small previews (tiles, chips, thumbnails), which have no zoom today;
- a minimap or custom scrollbars.

**Compatibility:**

- the previews lose native scrollbars while zoomed, because the library pans with a CSS transform. The arrow keys pan through our own key handling (design D5), which replaces native keyboard scrolling.
- No server, contract or stored state changes.

## Reuse and dependency assessment

Checked on 2026-12-11. The versions and publish dates come from `npm view`. The props and the wheel and pointer handling come from reading the published 4.4.0 `dist/index.d.ts` and `dist/index.esm.js`.

| Option and relevant version                                                      | Goal fit and strengths                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Limitations, risks and total adoption cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Primary evidence and date checked                                                                                                                                                                                                                       | Unknowns / proof of fit                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`react-zoom-pan-pinch` 4.4.0** (MIT, no runtime dependencies, peer `react: *`) | Meets all four complaints:<ul><li>eased zoom (`zoomAnimation`, animated `zoomIn`/`zoomOut`/`setTransform`);</li><li>drag momentum (`velocityAnimation`);</li><li>touch pinch and pan;</li><li>double-click (`doubleClick.mode`);</li><li>trackpad panning (`trackPadPanning`);</li><li>keyboard panning (`keyboard`, opt-in).</li></ul>The design uses its rendering, panning, momentum, touch, double-click and click suppression, and replaces its wheel zoom and keyboard with our own (design's observations O1–O16). It also has `fitOnInit`, `limitToBounds`, `suppressClickAfterPan` and `onZoomStop`/`onWheelStop`/`onPinchStop`/`onTransform` reporting the scale. It's React-specific and recently maintained (published 2026-11-19). | <ul><li>**Wheel blocking:** it prevents the browser's default on every wheel event it handles, even at its smallest scale (`handleWheelZoom` and `onWheelPanning` call `preventDefault` before checking for change), so on its own it blocks page scrolling over a preview. A guard must decide first.</li><li>**Mouse versus trackpad:** it tells them apart only by `ctrlKey`.</li><li>**No native scrollbars**, because it pans with a transform.</li><li>**Mouse events, not pointer events:** pen input is untested.</li><li>**Bundle:** about 190 kB of unminified ESM before tree-shaking and minification.</li></ul> | [npm](https://www.npmjs.com/package/react-zoom-pan-pinch), [repository](https://github.com/BetterTyped/react-zoom-pan-pinch); 4.4.0 `index.d.ts` (`ReactZoomPanPinchProps`) and `index.esm.js` (`isWheelAllowed`, `handleWheelZoom`, `onWheelPanning`). | Prototyped on a scratch page with the app's stack (task 1), with trusted input in headless Chrome and WebKit: design's O1–O16. It mounts cleanly under StrictMode, fills the stage, pans a tall document, hands Fit wheels and touches to the page, and eases a double-click. Its own ctrl-wheel zoom and keyboard don't fit (O5, O12). |
| `@panzoom/panzoom` 4.6.2                                                         | Framework-free transform pan and zoom with pinch; maintained (2026-04-02).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | No React bindings, so we would write the wrapper, the state sync and the callbacks ourselves. No momentum or double-click. The same transform trade-off.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | [npm](https://www.npmjs.com/package/@panzoom/panzoom)                                                                                                                                                                                                   | Not pursued: less of the polish asked for, and more glue.                                                                                                                                                                                                                                                                               |
| `@use-gesture/react` 10.3.1                                                      | Gesture recognition only (drag, pinch, wheel) on our existing scrollers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | No zoom model, animation or momentum, so most of the polish stays custom. Last published 2024-03-21.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | [npm](https://www.npmjs.com/package/@use-gesture/react)                                                                                                                                                                                                 | Not pursued: it doesn't remove the custom feel.                                                                                                                                                                                                                                                                                         |
| PhotoSwipe 5.4.4                                                                 | A polished full-screen lightbox with zoom and pan.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | A lightbox only: it could replace the dialog but not the viewer embedded in Review. Last published 2024-05-24.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | [npm](https://www.npmjs.com/package/photoswipe)                                                                                                                                                                                                         | Not pursued: it would leave two zoom models.                                                                                                                                                                                                                                                                                            |
| Keep and polish the custom code                                                  | Native scrollbars stay; no dependency.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | We would hand-build easing, momentum, touch and double-click: more of the same code that reads as unpolished, with a long event-ordering test burden.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | BI-047's review rounds (archived `notes.md`)                                                                                                                                                                                                            | Rejected by Mitch.                                                                                                                                                                                                                                                                                                                      |

**Recommendation:** adopt `react-zoom-pan-pinch`. It is the only candidate that supplies all four missing qualities in React.

We keep a little code of our own, only where the prototype showed the library doesn't fit (design D2–D5):

- **Who owns a wheel gesture:** the library would block page scrolling over a preview and can't hand a gesture over at an edge. We keep `wheelOwner` (rewritten for the new plain-scroll rule) and `media/wheel-gesture.ts`, as a capture-phase listener in front of the library.
- **Ctrl-wheel zoom:** the library's jumps from 100 % to 300 % in two mouse-wheel notches (O5). Ours is proportional and alike for a wheel and a trackpad.
- **The Safari pinch**, with ctrl-wheel twin suppression: the library has none.
- **The keys:** the library's consume arrows at Fit (O12), which would stop the dialog's arrows changing picture.
- **When a zoom has settled**, which drives the stepped image requests (`requestZoom`) and the live announcement.
- **Button levels** (`stepZoom`, `settle`) and bounded targets for the library's `setTransform`.

The library's own touch handling, double-click and double-tap, and click suppression are used as they are (decided by Mitch: prototype first, then trim). The browser already keeps the shown image until a sharper one decodes (O15), so there is no preloader.

What is removed: `usePanZoom.ts`'s scroll-based zoom, anchoring, pointer-capture drag and cursor; `components/ui/pan-cursor.ts`; and `useSettledZoom.ts`.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `photo-framing`: the four zoomable-preview requirements change:
  - **plain scroll pans** and hands over to the page;
  - **pinch or ctrl+scroll zooms**, following the gesture;
  - **drag** gains momentum, with no native scrollbars;
  - **double-click, double-tap and touch** are added;
  - **buttons and keys** animate, and the keys hand over to the page when there's nowhere to move;
  - **Whole photo** keeps the zoom, as now, now stated.
- `capture-media`: "Media previews fit their surface" changes when the viewer requests a sharper image: once a zoom settles rather than during it.

## Impact and dependencies

- **Frontend only:**
  - `EvidenceViewer.tsx` and `QuestionFigureDialog.tsx` and their tests;
  - a new `components/ui/PanZoomStage.tsx`;
  - `media/` (a reworked `zoom.ts`; `usePanZoom.ts` and `useSettledZoom.ts` deleted);
  - `components/ui/pan-cursor.ts`, deleted;
  - `frontend/ARCHITECTURE.md`;
  - a new runtime dependency in `frontend/package.json` and `pnpm-lock.yaml`.
- **Delivery:** depends on BI-047, merged in #621 and archived in #622.
- No backend, intake-server or contract changes.

## Open decisions and assumptions

- **Decided by Mitch:** a plain scroll pans; zooming is by pinch, ctrl+scroll, double-click or the buttons.
- **Assumptions:**
  - Losing native scrollbars while zoomed is acceptable, since Mitch chose a library knowing it zooms by transform.
  - A double-click or double-tap toggles between Fit and 200 % at the pointer, through the library (design D1).
  - Touch is tested with Chrome's touch emulation, and on a real phone or tablet manually.
  - Pen input follows the library's mouse handling.
- **Proof of fit:** done before the plan landed (task 1, design O1–O16). What headless input can't show (real trackpads, Safari, touch hardware, pen) is checked by hand in PR-A.
