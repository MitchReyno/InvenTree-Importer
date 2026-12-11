# Design assessment

## Context and grounding

- **Today's two previews:**
  - the evidence viewer (`components/operator/EvidenceViewer.tsx`) sizes its image to `fit × zoom` inside an `overflow: auto` scroller;
  - the question picture dialog (`components/processing/QuestionFigureDialog.tsx`) sizes its canvas by `--zoom` inside an `overflow: auto` stage.
- **Shared code:**
  - `media/usePanZoom.ts` binds the wheel, Safari pinch and drag;
  - `media/wheel-gesture.ts` tracks the window's one wheel gesture;
  - `media/zoom.ts` holds the pure rules;
  - `components/ui/pan-cursor.ts` turns the hook's `data-pan` attribute into a hand.
- **The library:** `react-zoom-pan-pinch` 4.4.0 renders a wrapper (the stage) and a content element. It pans and zooms the content with a CSS transform, within `minScale`–`maxScale`, keeping it inside the wrapper when `limitToBounds` is set. Checked in the published `dist/index.esm.js`:
  - **Wheel blocking:** the wheel-zoom and trackpad-pan handlers call `preventDefault` before working out whether anything changed. With `wheel.wheelDisabled`, a wheel without `ctrlKey` doesn't zoom and goes to trackpad panning instead.
  - **Safari:** there is no handling for Safari's `gesturestart`/`gesturechange`.
  - **Touch:** touch panning leaves the first `touchmove` uncancelled when `panning.releaseAtBounds` holds, so the browser can scroll.
- **Complexity:** moderate. One dependency, one wrapper used by two surfaces, a guard in front of it for the wheel, and a deletion of most of the custom code.

## Goals and constraints

- **Goal:** meet the photo-framing and capture-media deltas, including Mitch's four polish points and his plain-scroll decision ([proposal](proposal.md)).
- **What stays unchanged:**
  - the fit sizes (`viewerFit`, the dialog's stage height and ratio);
  - the zoom ranges and button levels;
  - Fit and Whole photo;
  - the rail;
  - the settled announcement.
- **No new layout rules:** the content box stays the fitted box, and the library only scales it.

## Decisions and alternatives

### D1. One wrapper, `media/PanZoomStage.tsx`, around the library

`PanZoomStage` renders `TransformWrapper` and `TransformComponent`, with the fitted box as its content.

**What it takes:**

- the range;
- the levels;
- whether the content is laid out (`disabled` while it isn't);
- a `contentKey`, which keys the library's wrapper, so new content (another page, a retry, another picture, Whole photo) remounts it. That ends any drag, momentum or animation, since the library follows a drag with window listeners;
- an `initialAlign` (`'top'` for a document, `'center'` otherwise);
- a `keyboard` flag;
- an `onZoom` callback.

**Library settings:**

- `minScale` and `maxScale` from the range;
- `limitToBounds`, `centerZoomedOut` and `centerOnInit`;
- `wheel.wheelDisabled` (plain wheels pan, D2);
- trackpad panning on;
- `panning.releaseAtBounds`;
- `panning.suppressClickAfterPan`;
- `doubleClick` in `toggle` mode, with a step to the next level (D5);
- `smooth` wheel zoom, so a pinch or ctrl+scroll changes the scale in proportion to its delta. The library sets the scale per wheel event rather than animating it; only its `zoomIn`, `zoomOut`, `setTransform`, `resetTransform` and double-click animate;
- `velocityAnimation` and `zoomAnimation` at the library's defaults, tuned only if the browser check finds them off;
- `keyboard` opt-in (D6).

**What it returns:**

- a handle with `step(direction)` and `fit()`, which animate through the library's `setTransform` (around the stage's centre) and `resetTransform`;
- the shown zoom, reported through `onZoom`.

**Rejected alternatives:**

- **Using the library directly in each surface:** the guard, the settled zoom and the levels would be duplicated.
- **Controlling the library's scale from React state on every frame:** it fights the library's own animation and re-renders on each frame.

### D2. A wheel guard in front of the library keeps one owner per gesture

The library would take every wheel event over the stage and block the page. A capture-phase `wheel` listener on the stage's outer element runs before the library's listener on its wrapper.

**On a gesture's first event**, it asks `wheelOwner`, now simplified to these rows:

| Gesture starts... | Owner |
| --- | --- |
| elsewhere, or with alt or meta | native |
| with ctrl (a trackpad pinch or ctrl+scroll) | preview: the library zooms |
| plain, and the content can move that way | preview: the library pans |
| plain, otherwise | native |

"Can move that way" is read fresh from the content's and the wrapper's rectangles (half a pixel of tolerance), so the guard never depends on the library's internals.

**What each owner means:**

- **Native:** the guard stops the event from reaching the library (`stopPropagation`, never `preventDefault`), so the page scrolls.
- **Preview:** the event passes on to the library. While the preview owns a gesture, a non-passive window listener prevents the gesture's events outside the stage, so a pan or zoom never runs on into the page. It is released 200 ms after the last moving event, as now.

**What it keeps from BI-047:** `media/wheel-gesture.ts` (gesture timing, the per-event cache, still events, a `ctrlKey` change) and its seeded sequence test.

**Rejected alternatives:**

- **Toggling the library's `wheel.disabled` and `trackPadPanning.disabled` by state:** the toggle lands a render late, so a gesture's first event goes to the wrong owner.
- **`panning.releaseAtBounds`:** it covers only drags and touch, not wheel panning.

### D3. Zoom state: the library owns the transform, and the surfaces mirror its scale

- **The shown zoom:** the library owns scale and position. `PanZoomStage` reports the scale through `onTransform`, coalesced to one update per animation frame, so the label, the buttons' disabled state and the dialog's tab stop follow it.
- **The settled zoom** is the scale after no transform change for 150 ms. It drives:
  - the viewer's `requestZoom(settled)` (`sizes` and `needsFullResolution`);
  - the live announcement through `useSettledZoom`.
- **`settle`** snaps a reported scale within half a percentage point of an end, so the buttons and the dialog's tab stop see exact ends.
- **Rejected:** requesting images from the shown scale. That refetches on every frame of an eased zoom.

### D4. A sharper image swaps in without a gap

The `<img>` keeps its `key`; only `sizes` (or the full-resolution `src`) changes once the zoom settles. To avoid a blank frame, `PanZoomStage`'s content shows the current source until the new one has decoded: a `media/useLoadedSource.ts` hook preloads the new `srcSet`/`sizes` with an `Image()` and `decode()`, then swaps. A failed preload keeps the current source and reports no error, because the image already shown is still valid.

### D5. Double-click toggles between Fit and 200 %

A double-click at the pointer eases from Fit to 200 %. How `doubleClick.step` maps to a scale isn't verified yet, so task 1 checks it. If the library can't land on 200 % exactly, `PanZoomStage` handles `dblclick` itself through `zoomToElement`/`setTransform`., a level both previews have, and from any zoom above Fit back to Fit. The library's `doubleClick` runs in `toggle` mode, with its `step` set so one step from scale 1 lands on 2. The stage's content has `user-select: none`, so a double-click never selects text.

- **Rejected: zooming one level per double-click.** Going from 100 % to 150 % gives too little gain to be worth the gesture, and a toggle is what map and photo viewers do.

### D6. The keyboard

- **The viewer:** it enables the library's keyboard panning on its focusable stage, so arrow keys pan a zoomed or tall page. This replaces native keyboard scrolling.
- **The dialog:** it enables keyboard panning only above Fit. At Fit its existing `handleKeyDown` changes picture. A still press focuses the stage, as now.
- **Fallback:** if the library's keyboard handling proves unworkable (task 1), `PanZoomStage` pans on the arrow keys itself through `setTransform`.

### D7. What stays custom

- **`zoom.ts`:** `wheelOwner` (D2 rows), `stepZoom`, `settle` and `requestZoom`.
- **`wheel-gesture.ts`.**
- **Safari pinch handling** (`gesturestart` and `gesturechange` prevented, with zoom through the library's `setTransform` around the pinch), which the library lacks.
- **`useSettledZoom`.**
- **Deleted:**
  - `usePanZoom.ts`;
  - `anchorScroll` and the anchor effect;
  - drag, pointer capture and click suppression;
  - `components/ui/pan-cursor.ts`, replaced by `cursor: grab`/`grabbing` on the wrapper by its panning state (the library adds no cursor).

## State, authority and failure behavior

No server, contract or stored state changes. Client state:

| State | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Library transform (scale, x, y) | What the stage shows | The library: pinch, ctrl+scroll, wheel pan, drag, momentum, double-click, keys, and `step`/`fit` | A `contentKey` change remounts the wrapper (new page, retry, picture, Whole photo) | The browser; `onTransform` | Scale within the range; content within bounds when it overflows, centred when it doesn't |
| Shown zoom | The latest reported scale, settled at the ends | `onTransform`, once per frame | Reset to 1 with the transform | Label, buttons, the dialog's tab stop and keyboard flag | Equals the library's scale as of the last frame |
| Settled zoom | The shown zoom after 150 ms without change | A timer in `PanZoomStage` | Superseded | `requestZoom`, `useSettledZoom` | Changes at most once per gesture or animation |
| Loaded source | The image source actually shown | `useLoadedSource` after a preload decodes | A new page or retry (`key` change) | `<img>` | Never blank while a sharper source loads |
| Gesture owner and timing | As in BI-047, in `wheel-gesture.ts` | First moving event of a gesture | A new gesture; a late still event | The D2 guard, the window holder | One owner per gesture |
| Window holder | The non-passive window listener for an owned gesture | Preview-owned events | 200 ms after the last moving event; unmount | Events outside the stage | Bound only while a preview owns a gesture |
| Safari pinch | Scale at `gesturestart` | `gesturestart` over the stage | `gestureend`; disabled | `gesturechange` | Zooms only while enabled |

**Failure behavior:**

- **A missing or failed image:** the viewer disables `PanZoomStage`, so the wheel and touch pass through to the page and the placeholder shows, as now.
- **The library throwing** ("Component not mounted"): this only happens if it handles an event before mounting. The guard ignores events while the content isn't laid out.

## Verification strategy

- **Pure rules (`zoom.ts`):** table tests for the new `wheelOwner` rows; the existing `stepZoom`, `settle` and `requestZoom` tests.
- **Guard and holder:** the existing seeded sequence test is adapted to the D2 rows. It injects still events, ctrl changes, pointer exits and `contentKey` changes, and checks:
  - one owner per gesture;
  - native events never reach the library;
  - owned events outside the stage are prevented;
  - the holder unbinds.
  The library is stubbed with a recorder at the module boundary, and the stub's behaviour cites the 4.4.0 source it models (wrapper `wheel` listener; `preventDefault` when it handles an event).
- **Surface tests (jsdom):**
  - `EvidenceViewer` and `QuestionFigureDialog` with the library stubbed: the props passed (range, `wheelDisabled`, `releaseAtBounds`, the keyboard flag);
  - the label and the buttons following a reported scale;
  - `sizes` changing only on the settled zoom;
  - the dialog's arrow keys changing picture at Fit;
  - Whole photo resetting via `contentKey`.
- **The real library in a browser** (headless Chrome on the fixture pages, captures and a demo recording on the PR):
  - eased zoom and buttons (frames sampled during the 300 ms);
  - momentum after a fling;
  - double-click both ways;
  - wheel pans and hands over to the page at an edge;
  - a page scroll passing over a preview;
  - a pinch (ctrl-wheel) never zooming the page;
  - a tall document;
  - Whole photo;
  - the arrow keys;
  - a touch drag at Fit scrolling the page;
  - a touch pinch, using Chrome's touch emulation;
  - a sharper image swapping in without a blank frame.
- **Manual on real hardware** (listed in the PR):
  - a trackpad (pinch, two-finger pan);
  - Safari's pinch;
  - a phone or tablet (pinch, pan, page scroll at Fit);
  - a pen.

## Migration, rollout and recovery

- **No migration:** zoom is local to each preview and never stored.
- **Rollout:** the switch ships as one PR, so the old and new models never mix.
- **Rollback:** revert that PR, which also removes the dependency.

## Risks and open decisions

- **Risk: the library's behaviour differs from its source reading.** Task 1 proves fit in the app before anything is deleted. It covers:
  - React 19 StrictMode;
  - a tall document panning at scale 1;
  - the capture guard keeping events from the library;
  - keyboard panning;
  - `releaseAtBounds` for touch;
  - the bundle size after build.

  If any fails, the change stops and this design is revised.
- **Risk: no native scrollbars while zoomed.** Accepted with the library. The cursor, drag, wheel pan and keys are the ways to move.
- **Risk: the bundle grows.** It is measured in task 1 (`pnpm build` output before and after) and recorded in the PR.
- **Accepted from BI-047:** the two clocks for one gesture gap (event timestamps against the holder's timer).
- **Deferred limit: pen input** follows the library's mouse handling, and is not tested beyond a manual check.
