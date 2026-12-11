# Design assessment

## Context and grounding

- **Today's two previews:**
  - the evidence viewer (`components/operator/EvidenceViewer.tsx`) sizes its image to `fit × zoom` inside an `overflow: auto` scroller;
  - the question picture dialog (`components/processing/QuestionFigureDialog.tsx`) sizes its canvas by `--zoom` inside an `overflow: auto` stage.
- **Shared code:**
  - `media/usePanZoom.ts` binds the wheel, the Safari pinch (with ctrl-wheel twin suppression, lines 343–396) and the drag;
  - `media/wheel-gesture.ts` tracks the window's one wheel gesture with a passive bubble listener;
  - `media/zoom.ts` holds the pure rules;
  - `components/ui/pan-cursor.ts` turns `data-pan` into a hand.
- **Today's Whole photo** toggles the content without changing the zoom (`QuestionFigureDialog.tsx`, `setWhole`). The browser check on #621 recorded "Whole photo keeps 200 %".
- **The library:** `react-zoom-pan-pinch` 4.4.0 renders a wrapper and a content element, and moves the content with a CSS transform. The facts this design relies on come from the published `dist/index.esm.js`:

| Area | What the library does | Where |
| --- | --- | --- |
| Wheel | Zoom (`isWheelAllowed`) rejects `deltaY === 0`. Trackpad panning (`isWheelPanningAllowed`) rejects `ctrlKey`, an active drag, and any event the wheel zoom would take. Both handlers call `preventDefault` before checking whether anything changes. With `wheel.disabled`, every plain wheel goes to panning. Shift turns a vertical delta sideways, and the pan delta is normalised by `deltaMode`. | 2046–2097, 2109–2125, 2804–2835 |
| Wheel zoom | `smooth` multiplies the step by the raw `abs(deltaY)`, without normalising `deltaMode`, and applies the scale per event rather than animating it. | 2267–2296 |
| Scale | A zoom may overshoot `minScale`/`maxScale` by `zoomAnimation.size` (0.4 by default) and bounce back. `setTransform` doesn't clamp the target it is given. | 405–414, 1010, 1418–1431, 2162–2293 |
| Wrapper size | The wrapper defaults to `fit-content` in both dimensions, and bounds are measured from it. `initialPositionX`/`initialPositionY` apply after centring and again on reset. | 3756 |
| Mouse | Panning starts on `mousedown`, follows the pointer from its first move, and uses window `mousemove`/`mouseup`. Middle- and right-button panning are options. A click is suppressed after a move beyond 5 px only when it lands inside the wrapper. | 970–983, 2650–2668, 2860–2977 |
| Touch | It listens for `touchstart`, `touchmove` and `touchend` on the wrapper, but not `touchcancel`. `releaseAtBounds` judges only the first move's dominant direction. Double-tap is timed between `touchstart`s, whatever happened between them. | 2690–2705, 2940–3087 |
| Keyboard (opt-in) | Arrows, `+`, `−` and `0`, with additive 0.25 zoom steps, on the wrapper and its descendants. It consumes arrows even when there's no room to move. | 1808–1851 |
| Double-click | `step: 1` takes scale 1 to 2, and `toggle` resets from above it. | 1087–1102, 2483–2520 |
| Size changes | A size observer re-aligns the content when the wrapper or content resizes (`handleSizeChange`). | 2030–2044 |
| Safari | No `gesturestart`/`gesturechange` handling. | No match in the file |
| Teardown | Window listeners and animations are cleaned up on unmount. | 2658–2705 |

- **Complexity:** moderate.
  - **The library owns:** rendering, panning, drag momentum, touch pan and pinch, and animation.
  - **Thin adapters own:** every input where the app needs an exact contract that the library doesn't give.

## Goals and constraints

- **Goal:** meet the photo-framing and capture-media deltas ([proposal](proposal.md)), including Mitch's four polish points and his plain-scroll decision.
- **Unchanged:**
  - the fit sizes (`viewerFit`, the dialog's stage height and ratio);
  - the zoom ranges and button levels;
  - Fit;
  - Whole photo keeping the zoom;
  - the rail;
  - one announcement per settled zoom.

## Decisions and alternatives

### D1. `components/ui/PanZoomStage.tsx`, with pure rules in `media/`

`PanZoomStage` is the one component both previews use. It renders the stage element, which is labelled, has an explicit `tabIndex` and holds the adapters' listeners. Inside the stage it renders `TransformWrapper` and `TransformComponent`.

- **Sizes:**
  - the wrapper fills the stage (`wrapperStyle`: `width: 100%`, `height: 100%`), so the hit area and the bounds are the stage, margins included;
  - the content is the fitted box (`fit.width × fit.height`), and its child fills it.
- **Alignment:** `initialPositionY` is `'top'` for a document and centred otherwise. The library applies it after centring and again on reset.
- **Scale:** `minScale` and `maxScale` come from the range. `zoomAnimation.size: 0` turns off overshoot, so the transform never leaves the range.
- **Fitting and bounds:** `limitToBounds` and `centerZoomedOut` are on.
- **Wheel:** `wheel.disabled: true` with `trackPadPanning` enabled, so every plain wheel pans (D2).
- **Panning:** `allowMiddleClickPan` and `allowRightClickPan` are off. `velocityAnimation` stays at the defaults, tuned only if the browser check finds it off.
- **Turned off in the library:** `doubleClick` (D5) and `keyboard` (D6). Touch pinch stays on.
- **Remounting:** a `contentKey` (another page, a retry, another picture) keys the wrapper, so new content remounts it. Remounting ends any drag, momentum or animation, since the library follows a drag with window listeners and its unmount cleans them up.
- **Whole photo** is not a new `contentKey`. Its content resizes, and the library re-aligns at the same scale.
- **What it exposes:** `step(direction)` and `fit()` (D4). It also reports the shown and settled zoom (D3).

**Where the code lives:**

- **Pure rules in `media/zoom.ts`:** `wheelOwner`, `wheelZoom` (normalised by `deltaMode`), `stepZoom`, `settle`, `requestZoom` and `boundedTransform`.
- **Adapters:** hooks in `media/`.
- **The component:** under `components/`, as the frontend guidelines require.

**Rejected:**

- **Using the library directly in each surface:** it duplicates every adapter.
- **Driving the library's scale from React state on every frame:** it fights the library's own animation.

### D2. The wheel adapter owns every wheel event over the stage

A capture-phase, non-passive `wheel` listener on the stage element runs before the library's listeners on the wrapper. It handles each wheel event in four steps.

**1. Track first.** It calls `startsGesture(event)` from `media/wheel-gesture.ts` before anything else, so the tracker sees the event even when the adapter then stops it. The tracker caches the answer per event, so the window's bubble listener agrees with it.

**2. Choose an owner** on a gesture's first moving event, with `wheelOwner`:

| Gesture starts... | Owner |
| --- | --- |
| outside the stage, on a control laid over it, with alt or meta, or with a first event that isn't cancelable | native |
| with ctrl (a trackpad pinch or ctrl+scroll) | zoom |
| plain, when the content can move in the library's direction for that delta (Shift turns vertical sideways, as the library does) | pan |
| plain, otherwise | native |

"Can move" is read from the content's and the stage's rectangles, with half a pixel of tolerance. A diagonal delta pans if the content can move along either of its components.

**3. Act on the owner**, for this event and every later event of the gesture:

- **Native:** `stopPropagation`, never `preventDefault`. The library never sees the event, and the page scrolls.
- **Zoom:** `preventDefault` and `stopPropagation`. The adapter applies `wheelZoom(scale, deltaY normalised by deltaMode)` around the pointer through `boundedTransform` and an unanimated `setTransform`. Sideways and zero-`deltaY` ctrl events are prevented and change nothing.
- **Pan:** `preventDefault`, then the event goes on to the library's trackpad panning. Reaching an edge mid-gesture stops the picture, and the page doesn't scroll until a new gesture.
- **Either preview owner** also refreshes the window holder. Its non-passive window listener prevents this gesture's events outside the stage. It is removed 200 ms after the last moving event, the same gap that ends a gesture.

**4. Still events** (zero on both axes) never choose an owner, as in BI-047.

**Rejected:**

- **Letting the library zoom on ctrl-wheel:** it doesn't normalise `deltaMode`, and its `smooth` step depends on the device. Our `wheelZoom` already normalises. Owning the zoom also keeps one owner per gesture alongside the Safari twins (D7).
- **Toggling the library's `disabled` flags from state:** the flags apply a render late, so a gesture's first event would go to the wrong owner.

### D3. A zoom lifecycle decides when a zoom has settled

The library owns the transform. `PanZoomStage` reports two values:

- **The shown zoom:** the library's scale, from `onTransform`, coalesced to one update per animation frame. It drives the percentage label and the buttons' disabled state.
- **The settled zoom:** set by an explicit lifecycle, not by a quiet period. One zoom is in progress at a time:

| Zoom input | Starts | Settles |
| --- | --- | --- |
| Ctrl-wheel | The wheel adapter's zoom gesture starts | The gesture's ownership expires, 200 ms after its last moving event |
| Touch pinch | `onPinchStart` | `onPinchStop`, or `touchcancel` (D8) |
| Safari pinch | `gesturestart` | `gestureend`, or unmount |
| Buttons, keys, double-click, double-tap | The animated `setTransform` or `resetTransform` call | The call's promise resolves; a newer zoom supersedes it |

**Rules:**

- **Movement isn't zoom:** a pan, a fling or a resize alignment changes the transform without starting a zoom, so it never moves the settled zoom.
- **Snapping at the ends:** when a zoom settles within half a percentage point of an end, `settle` snaps the library's transform to that end through `setTransform`. The settled value, the label and the actual transform then agree, so the dialog's Fit behaviour (D6) never acts on a transform that is still slightly above Fit.
- **Readers:**
  - the viewer's `requestZoom(settled)` (D9);
  - the dialog's tab stop and keys (D6);
  - the live announcement. It reads the settled zoom directly instead of through `useSettledZoom`'s 500 ms timer, so there is one announcement policy.
- **Remounts:** a `contentKey` change discards any pending settle.

### D4. Buttons step to bounded targets

- **`step(direction)`** moves to `stepZoom(settled, levels, direction)` around the stage's centre.
- **`fit()`** calls `resetTransform`.
- **Bounds:** `setTransform` doesn't clamp, so `boundedTransform(scale, anchor, stage, content)` works out the position that keeps the anchor point still and clamps it into bounds. The pure function is tested at both ends and for centred content.
- **Animation:** both ease over 200 ms (`zoomAnimation.animationTime`).

### D5. Double-click and double-tap toggle Fit and 200 %

The library's `doubleClick` is off, because its touch double-tap times `touchstart`s regardless of what happened between them (D8). Our adapter takes its place:

- **Mouse:** the adapter listens for `dblclick` on the stage.
- **Touch:** a double-tap is two taps within 300 ms. Each tap is a contact that is the only finger down, ends within 250 ms and moves less than 10 px.

From Fit, either one eases to 200 % around the point; from any zoom above Fit, it eases back to Fit. Both use D4's bounded transform.

**Rejected: one level per double-click.** Going from 100 % to 150 % gains too little for the gesture, and map and photo viewers toggle.

### D6. The keyboard is ours

The library's keyboard is off. It consumes arrows when there's no room to move, steps by an additive 0.25 rather than our levels, and decides its tab stop from mutable setup during render.

- **Tab stop:** the stage's `tabIndex` is explicit:
  - `0` in the viewer;
  - in the dialog, `0` above Fit and `-1` at Fit, read from the settled zoom.
- **Arrows**, on the focused stage only (not its descendants or the toolbar):
  - with room to move, they pan 10 % of the stage through a bounded, animated `setTransform`;
  - with no room, they do nothing and aren't prevented, so the page scrolls in the viewer, and at Fit in the dialog its existing handler changes picture.
- **`+` and `−`** call `step`, and **`0`** calls `fit`, using the app's levels.
- **Focus:** a still press focuses the stage (D8).

### D7. The Safari pinch stays ours, with twin suppression

The library has no `gesturestart`/`gesturechange` handling, so the adapter keeps BI-047's behaviour:

- **`gesturestart`** over the stage records the starting scale and is prevented.
- **`gesturechange`** zooms by the change in scale around the pinch through `boundedTransform`, without animation.
- **Twins:** while a Safari pinch is active, the wheel adapter prevents the ctrl-wheel twins and stops them before the library, so one gesture never zooms twice.
- **Ending:** `gestureend`, the preview becoming disabled, a `contentKey` change or an unmount ends the pinch and settles it (D3).

### D8. Mouse and touch: what the library owns, and our adapters

**Mouse.** The library owns primary-button drags, momentum and following the pointer. Our adapter guarantees the rest:

- **No browser image drag:** the image is `draggable={false}`.
- **No text selection:** the stage's content has `user-select: none`.
- **Still press:** a press released within 5 px of where it started acts as an ordinary press and focuses the stage. The library's `mousedown` `preventDefault` would otherwise stop the focus.
- **Jitter:** the library follows the pointer from the first pixel, so jitter under 5 px moves the picture by that much. This is accepted: it's how map viewers feel, and it never suppresses a click.
- **Clicks after a drag:** after a drag beyond 5 px, a capture-phase window `click` listener suppresses the next click anywhere within 300 ms. This covers a release over an adjacent control, which the library misses.
- **Other buttons:** right and middle buttons never pan.
- **Cursor:** `grab` while the content overflows, and `grabbing` while dragging, from the library's panning callbacks.

**Touch.** The library owns one-finger pan with momentum, and the two-finger pinch. A touch adapter on the stage decides each touch sequence on its first `touchmove`, as the wheel adapter does:

- **Native:** when the content can't move along either component of the movement (as at Fit), the adapter stops the sequence's events before the library without cancelling them, so the page scrolls.
- **Preview:** otherwise the library takes the sequence. A second finger always makes it the preview's.
- **`touchcancel`:** ends the library's pan by delivering a `touchend` to the wrapper with no touches, settles any pinch (D3) and clears the adapter's state.

`releaseAtBounds` is not used.

### D9. A sharper image commits only for its own request

`media/useLoadedSource.ts` takes the request for the current page, retry and settled step: either the `srcSet` and `sizes` for `fit.width × requestZoom(settled)`, or the full-resolution URL when `needsFullResolution` says so.

- **Generations:** each request gets a generation number. A new page or retry starts a new sequence, and the image is keyed by both.
- **Preload:** the hook preloads with an `Image()` and `decode()`.
- **Commit:** only the latest generation commits, and it commits the exact URL the preload decoded (`currentSrc`). An older completion that arrives out of order is dropped.
- **Failure:** a failed preload keeps the shown source and reports nothing, because the image already shown is still valid.
- **First load:** a page's first source has nothing to keep, so it renders directly, with the usual `onError`.

### D10. What stays custom, and what goes

**Stays:**

- `zoom.ts`: `wheelOwner`, `wheelZoom`, `stepZoom`, `settle`, `requestZoom` and `boundedTransform`;
- `wheel-gesture.ts`;
- the wheel, touch, keyboard, double-click and Safari adapters;
- `useLoadedSource`.

**Deleted:**

- `usePanZoom.ts`;
- `anchorScroll` and the anchor effect;
- `components/ui/pan-cursor.ts`;
- `useSettledZoom.ts`, replaced by D3's lifecycle.

## State, authority and failure behavior

No server, contract or stored state changes. Client state:

| State | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Library transform | What the stage shows | The library (pan, drag, fling, touch pinch, alignment) and the adapters' bounded `setTransform` | A `contentKey` remount | The browser; `onTransform` | Scale within the range, with no overshoot; position within bounds when the content overflows, centred when it doesn't |
| Shown zoom | The latest scale | `onTransform`, once per frame | The remount | The label and the buttons | Equals the library's scale as of the last frame |
| Zoom in progress | Which zoom input is running (D3) | The start of a zoom input | Its settle event; a newer zoom; the remount | D3 | At most one at a time |
| Settled zoom | The zoom after its input ended, snapped at the ends | D3's settle events | Reset to 1 on the remount | `requestZoom`, the dialog's tab stop and keys, the announcement | Equals the actual transform's scale once settled |
| Gesture owner and timing | As in BI-047, now with `native`, `zoom` and `pan` | A gesture's first moving event, observed before any stop | A new gesture; a late still event | The wheel adapter; the holder | One owner per gesture; native events never reach the library; preview events are always prevented |
| Window holder | The non-passive window listener for a preview-owned gesture | Each preview-owned moving event | 200 ms after the last moving event; unmount | Events outside the stage | Bound only while a preview owns a gesture |
| Touch owner | `native` or `preview` for the current touch sequence | The first `touchmove`, or a second finger | `touchend` with no touches left; `touchcancel`; unmount | The touch adapter | Native sequences never reach the library |
| Tap record | The last tap's time and point | A qualifying tap (D5) | The next touch that isn't a tap; 300 ms passing | The double-tap adapter | A double-tap needs two qualifying taps |
| Safari pinch | The scale at `gesturestart` | `gesturestart` over the stage | `gestureend`; disabled; the remount; unmount | `gesturechange`; the twin rule | Zooms only while enabled; one zoom path per gesture |
| Drag moved | Whether the library's drag passed 5 px | The library's panning callbacks | 300 ms after release | The click suppressor; still-press focus | A suppressed click always follows a real drag |
| Image request generation | The latest requested source for the page and retry | A settled zoom crossing a step; a new page or retry | Superseded | `useLoadedSource` | Only the latest generation commits; once loaded, the shown image is never blank |

**Failure behavior:**

- **A missing or failed image:** the viewer disables `PanZoomStage`, so the adapters return early, the wheel and touch pass through, and the placeholder shows.
- **A library error before mount:** the adapters ignore events until the content is laid out.

## Verification strategy

- **Pure rules (`zoom.ts`):**
  - table tests for `wheelOwner` over the D2 rows, including Shift, diagonals, zero deltas and modifiers;
  - `wheelZoom` for each `deltaMode`;
  - `boundedTransform` at both ends, centred and anchored;
  - the existing `stepZoom`, `settle` and `requestZoom` tests.
- **Adapters, in jsdom.** The library is stubbed at the module boundary with a recorder for `setTransform`, `resetTransform` and the events that reach the wrapper. Each behaviour the stub models cites the lines in the table above. The tests cover:
  - **Wheel:**
    - native events reaching the tracker but not the library;
    - preview events always prevented, including ctrl at Fit both ways and sideways or zero-`deltaY` ctrl;
    - the holder preventing events outside the stage, then unbinding;
    - the edge handoff happening only on a new gesture;
    - native scroll entering and leaving the stage;
    - preview ownership going out and back.
  - **Touch:**
    - native or preview decided by the first move, including diagonals, a second finger and `touchcancel`;
    - a swipe then a tap not counting as a double-tap.
  - **Safari:** the twins.
  - **Keys:** with and without room, and the dialog's tab stop.
  - **Mouse:**
    - click suppression after a drag released outside the stage;
    - a still press focusing the stage.
- **Seeded sequence test:** BI-047's test, adapted.
  - **Generated events:** wheels (plain, ctrl, Shift, still and sideways), pointer moves across the stage edge, touches, Safari gestures, button presses and `contentKey` changes, with events injected between the adapter's steps.
  - **Invariants:**
    - one owner per gesture;
    - native events never reach the library;
    - preview events are always prevented;
    - the holder is bound only while a preview owns a gesture;
    - the settled zoom equals the stub's scale after each settle;
    - at most one zoom is in progress.
  - **Seeds:** twenty.
- **Lifecycle and image source:**
  - a pause inside one wheel gesture doesn't settle it;
  - a pan straight after a zoom doesn't move the settled zoom;
  - preload completions out of order commit only the latest;
  - a page changes during a decode;
  - a failed preload keeps the shown source;
  - a real candidate change: 100 % to 250 % at a device pixel ratio of 3 on a 345 px fit.
- **Surfaces, in jsdom:**
  - the props passed;
  - the label following the shown zoom;
  - `sizes` and the full-resolution choice following only the settled zoom;
  - the dialog's arrow keys at Fit changing picture;
  - Whole photo keeping the zoom, the marks setting and focus, in both directions.
- **Real library, in headless Chrome on the fixture pages** (captures and a demo recording on the PR):
  - the wrapper and content rectangles, a document's top alignment, and the margins;
  - eased buttons and double-click;
  - momentum;
  - the wheel pan handover;
  - a page scroll passing a preview;
  - ctrl-wheel at Fit;
  - the keys;
  - Whole photo;
  - touch with Chrome's emulation: Fit scroll, pan, diagonal, pinch, double-tap, and a swipe then a tap;
  - the sharper image swapping in.
- **Safari:** in Playwright's WebKit, with `gesture*` events dispatched and interleaved with ctrl-wheel twins. This is a gate in task 1.
- **Manual on real hardware** (listed in the PR):
  - a trackpad pinch and two-finger pan;
  - Safari's real pinch;
  - a phone or tablet;
  - a pen.

## Migration, rollout and recovery

- **No migration:** zoom is local and never stored.
- **Rollout:** one PR, so the two models never mix.
- **Rollback:** revert that PR, which also removes the dependency.

## Risks and open decisions

- **Risk: the library's behaviour differs from my reading of its source.** Task 1 proves fit before anything is deleted. If the core model fails (StrictMode, wrapper sizing, the capture adapters keeping events from the library, or bounded `setTransform`), the change stops and this design is revised with Mitch.
- **Risk: no native scrollbars while zoomed.** Accepted with the library.
- **Risk: jitter under 5 px moves the picture** (D8). Accepted.
- **Risk: the bundle grows.** Measured in task 1 and recorded in the PR.
- **Accepted from BI-047:** the two clocks for one gesture gap.
- **Deferred limit: pen input** follows the library's mouse handling and gets a manual check only.
