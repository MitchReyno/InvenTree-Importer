# Design assessment

## Context and grounding

- **Today's two previews:**
  - the evidence viewer (`components/operator/EvidenceViewer.tsx`) sizes its image to `fit × zoom` inside an `overflow: auto` scroller;
  - the question picture dialog (`components/processing/QuestionFigureDialog.tsx`) sizes its canvas by `--zoom` inside an `overflow: auto` stage.
- **Shared code:**
  - `media/usePanZoom.ts` binds the wheel, the Safari pinch (with ctrl-wheel twin suppression) and the drag;
  - `media/wheel-gesture.ts` tracks the window's one wheel gesture;
  - `media/zoom.ts` holds the pure rules;
  - `media/useSettledZoom.ts` settles the zoom after 500 ms of quiet;
  - `components/ui/pan-cursor.ts` turns `data-pan` into a hand.
- **Today's Whole photo** toggles the content without changing the zoom (`setWhole`).
- **The library:** `react-zoom-pan-pinch` 4.4.0 renders a wrapper and a content element, and moves the content with a CSS transform.
- **How this design was reached.** Two plan reviews found that a design built from a reading of the library's source kept missing cases where our code meets the library. Mitch chose to prototype first, then trim. A throwaway page (a `TransformWrapper` with a capture-phase listener in front) was driven with trusted input in headless Chrome and Playwright's WebKit. This design is built on what it observed, below. The scripts and results are outside the repository; the results are in `notes.md` and go on the PR.

### Observed in the prototype

Each row was run in Chrome and, unless marked, in WebKit, with the stage 500 × 400 and the page scrolled to 400 px.

| # | Check | Observed | Design consequence |
| --- | --- | --- | --- |
| O1 | Mount under React 19 StrictMode | No console errors in either browser | Usable as is |
| O2 | Wrapper sized `100%` of the stage | Wrapper 500 × 400 for every shape. A 300 × 400 portrait is centred (left 100). A landscape is centred vertically (top 12.5). A document with `initialPositionY: 'top'` starts at its top. | D1's sizing |
| O3 | Plain wheel at Fit, our listener stopping propagation | The page scrolled (400 → 520) | Native events are stopped before the library |
| O4 | Plain wheel over a tall document | It panned inside (top 0 → −300, then −890 at the bottom bound) and the page stayed. A new gesture at the bottom scrolled the page (400 → 500). | `trackPadPanning` pans; D2 hands over on a new gesture |
| O5 | The library's own ctrl-wheel zoom | Two mouse-wheel notches went from 100 % to the 300 % maximum | The library's wheel zoom is too coarse: ctrl-wheel stays ours (D2) |
| O6 | Pointer leaving the stage mid-gesture | The later events targeted the page and scrolled it (400 → 580); our stage listener never saw them | An event belongs to the element it targets; no window holder for panning (D2) |
| O7 | Library double-click (`toggle`, `step: 1`) | 100 % → 200 % at the pointer, eased over 14 frames; a second double-click eased back to Fit (Chrome) | Use the library's double-click |
| O8 | A drag inside the stage, released over a button outside it | The click landed on the elements' common ancestor, not the button; the next deliberate click worked. A drag released inside the stage had its click suppressed. (Chrome) | No click suppressor of our own |
| O9 | An instant (`0` ms) `setTransform` during a running animation | The animation's next frame overwrote it (final scale 2, not 3) | Our transforms use a 1 ms animation, which does cancel (O10) |
| O10 | A 1 ms animated `setTransform` during a running animation | It cancelled the running one, whose promise resolved early at 1.09; the final scale was 3 | D3 and D4 |
| O11 | A mouse press during an animated zoom | The animation stopped and its promise resolved at the scale reached (1.4) (Chrome) | A settled zoom is the scale read when its input ends (D3) |
| O12 | The library's keyboard | It listens on its own wrapper and the wrapper's eligible descendants (`dist/index.esm.js` 1808–1859). `+` steps by 0.25. An arrow at Fit or at an edge is consumed, so the page doesn't scroll. | Keys stay ours (D5): the dialog's arrows must change picture at Fit |
| O13 | Touch, one finger up over a Fit photo (Chrome's touch emulation) | Without `releaseAtBounds` the library took it and the page stayed. With it, the page scrolled (400 → 599). The library's pan start and stop came in pairs either way. | Use `releaseAtBounds` |
| O14 | Touch pinch | It zoomed to the maximum, with `onPinchStart` and `onPinchStop` (Chrome) | Settle on `onPinchStop` |
| O15 | Changing an `img`'s `src`, or only its `sizes`, to a slower, larger image | Both browsers kept painting the old picture until the new one decoded, then swapped it | No preloader: the browser's own swap is flash-free |
| O16 | Library callbacks for its double-click | `onZoomStart` when it starts; `onZoomStop` from a timer once its animation time has passed (`dist/index.esm.js` 2457–2466, 2483–2520). A toggle back to Fit goes through the reset path, which fires its own `onZoomStart`/`onZoomStop` pair (2470–2475, 1298–1299, 1107–1124), and so does our `resetTransform`. | D3 |

Not observable headless, so checked by hand and listed in the PR:
- a real trackpad's pinch and two-finger pan;
- whether a pinch straight after a page scroll is cancelable;
- Safari's real pinch;
- a phone or tablet;
- a pen.

- **Complexity:** small to moderate.
  - **The library owns:** rendering, panning, drag momentum, touch pan and pinch, the double-click and double-tap, and click suppression.
  - **We keep:**
    - the wheel rule (D2);
    - the Safari pinch (D2);
    - when a zoom has settled (D3);
    - the buttons and keys (D4, D5);
    - the stepped image request (D6).

## Goals and constraints

- **Goal:** meet the photo-framing and capture-media deltas ([proposal](proposal.md)), including Mitch's four polish points and his plain-scroll decision.
- **Unchanged:**
  - the fit sizes (`viewerFit`, the dialog's stage height and ratio);
  - the zoom ranges and button levels;
  - Whole photo keeping the zoom;
  - the rail;
  - one announcement per settled zoom.

## Decisions and alternatives

### D1. `components/ui/PanZoomStage.tsx`

`PanZoomStage` is the one component both previews use. It renders the stage element, which is labelled, has a `tabIndex` and holds our listeners. Inside the stage it renders `TransformWrapper` and `TransformComponent`.

| Setting | Value | Why |
| --- | --- | --- |
| `wrapperStyle` | `width: 100%; height: 100%` | The hit area and bounds are the stage (O2) |
| Content | The fitted box, `fit.width × fit.height` | As today |
| `centerOnInit`, `centerZoomedOut`, `limitToBounds` | On | Centred when smaller than the stage, bounded when larger (O2) |
| `initialPositionY` | `'top'` for a document | A document starts at its top (O2); reset returns there |
| `minScale`, `maxScale` | The preview's range | |
| `zoomAnimation.size` | `0` | No overshoot past the range |
| `wheel.disabled`, `trackPadPanning` | On, on | Plain wheels pan; ctrl-wheel is ours (O4, O5) |
| `panning` | Primary button only; `releaseAtBounds` on for touch only: the controller keeps the last press's kind, from capture-phase `touchstart` (on) and `mousedown` (off) listeners that run before the library sees the press, and writes it to `instance.setup.panning.releaseAtBounds` then and after every render, since the library rebuilds its setup from props (2612, 3378) and the prop is one flag for both | Touch at Fit scrolls the page (O13); a mouse drag along an edge whose first move heads into it still pans |
| `doubleClick` | `mode: 'toggle'`, `step: 1` | Fit ↔ 200 %, eased (O7) |
| `keyboard` | Off | Keys are ours (O12) |
| `pinch` | On | Touch pinch (O14) |
| `velocityAnimation` | Defaults | Tuned only if the browser check finds it off |

- **Remounting:** a `contentKey` (another page, a retry, another picture) keys the wrapper, so new content remounts it, which ends any drag or animation. Whole photo changes the content's size without a new key, so it keeps the zoom; the library re-aligns on a size change.
- **The picture:** `draggable={false}` and `user-select: none`, so a drag never starts the browser's image drag.
- **Cursor:** the library has no grab cursor of its own (its cursor rules belong to its minimap). The stage shows `grab` while the picture can move and `grabbing` while the library's `isPanning` says a drag is under way, read again on its pan callbacks, a pinch start, a touch cancel and the frame after a window blur, replacing `pan-cursor.ts`. It reads the flag rather than pairing callbacks: the library ends a pan without `onPanningStop` when a pinch starts or the window blurs (3110–3118), and a wheel pan fires a start but never a stop.
- **Fit area:** the stage has no scrollbar, so its full width is the fit area. Today's viewer measures inside a reserved scrollbar gutter; on systems with classic scrollbars the fitted picture grows by that gutter. This is intended: there is no scrollbar to make room for.
- **Focus:** the library prevents the default on `mousedown`, which also stops focus. A still press therefore focuses the stage itself (`focus({ preventScroll: true })`), so the keys work after a click.
- **Interface:** `PanZoomStage` takes the range, the fit, the `contentKey`, `alignTop`, `disabled`, the label, and `onZoom(shown, atStart)` and `onSettle(settled)`. `atStart` says the transform is the starting placement. It exposes `step(direction)` and `fit()` through a ref.
- **Touch cancel:** the library doesn't listen for `touchcancel` (`dist/index.esm.js` 2699–2705). The stage does: it delivers a `touchend` with no touches to the library's wrapper, so the library ends any pan or pinch, and D3 treats it as the touch pinch's end. PR-A proves this with CDP touch input.

### D2. The wheel rule and the Safari pinch are ours

A non-passive, capture-phase `wheel` listener on the stage sees every wheel event aimed at the stage before the library does. `media/wheel-gesture.ts` tracks the window's gestures from a capture-phase window listener, so it sees every event before any handler can stop it: a moving event starts a new gesture after a 200 ms gap or when `ctrlKey` changes, and a still event (both deltas 0) never starts one. A gesture's origin is where its first moving event was aimed. A gesture that began outside the stage stays the page's when later events reach the stage: the stage listener stops them before the library, and doesn't prevent them.

A ctrl+wheel, Safari pinch, button step, Fit or arrow key while a drag is under way moves nothing, though wheel and key events the picture could use are still kept from the page, and a frame zoom a drag start overtakes is dropped. The library's drag maps the pointer to a position from where it started, at that scale, and it re-anchors only for its own wheel zoom (2297–2304). Our `setTransform` would leave the drag on the old anchor, and the next move would snap the picture back. The bounds it would also need are internal to the library.

Each transform of ours also retires the library's pending wheel-pan alignment (`wheelAnimationTimer`, 2358–2365). Otherwise that timer would align our new transform against the bounds the library cached at the pan's scale, which `setTransform` doesn't update. With the timer cleared, the next wheel pan starts a sequence and recalculates the bounds (2342–2350).

At the start of each gesture over the stage, `wheelOwner` in `media/zoom.ts` chooses its owner:

| Event | Owner | What happens |
| --- | --- | --- |
| Not cancelable, or `altKey`/`metaKey` | `native` | `stopPropagation`; the browser scrolls or zooms as it would anyway |
| `ctrlKey` | `zoom` | `preventDefault`, `stopPropagation`; our zoom (below) |
| Plain, and the picture can move in the gesture's direction | `pan` | `preventDefault`; the library pans |
| Plain, and it can't | `native` | `stopPropagation`; the page scrolls |

- **Direction:** the gesture's direction is the sign of each delta. With Shift and no `deltaX`, `deltaY` counts as sideways, as the library does. A diagonal is the preview's if either part can move. "Can move" compares the content's rectangle with the stage's, so it holds for any library position.
- **One geometry:** the library measures the content's integer `offsetWidth` and `offsetHeight` for its bounds (213–241). `PanZoomStage` rounds the fitted box to whole pixels (`pixelBox`) before both the controller and the rendered content use it, so "can move" and the library's clamp agree to the pixel. A box with no area counts as none.
- **Later events of a gesture** keep its owner. A `pan` gesture that reaches an edge keeps preventing the page's scroll until it ends (O4). A `zoom` gesture keeps zooming in both directions, and past Fit it is prevented and does nothing.
- **Leaving the stage:** later events target the page (O6) and are the page's. A plain gesture then scrolls the page. While a `zoom` gesture is under way, a non-passive window listener prevents ctrl-wheel events outside the stage, so a pinch that drifts off the preview never zooms the browser. It is bound from the gesture's first event until its 200 ms gap ends.
- **Our zoom:** `wheelZoom` turns `deltaY` into a factor: `exp(−deltaY × k)`, with `deltaY` first converted to pixels by `deltaMode` (line × 16, page × the stage height). So a trackpad and a mouse wheel zoom alike in proportion to their movement. The new transform keeps the point under the pointer and is clamped to the range by `boundedTransform`.
- **Pending zoom:** each event composes onto a **pending target**, which starts from the shown transform and is kept until applied, so events between frames add up instead of replacing each other. One animation frame applies the pending target with a 1 ms animated `setTransform`, which cancels any running animation (O9, O10). A button, key or Fit pressed before that frame discards the pending target and starts from the shown transform. Safari scale changes use the same pending target.
- **Safari pinch:** `gesturestart`, `gesturechange` and `gestureend` on the stage are prevented. Each `gesturechange` zooms by the change in `scale` through the pending target. From `gesturestart` until a 200 ms gap after `gestureend`, ctrl-wheel events are prevented and ignored, over the stage and, through the zoom holder bound at `gesturestart`, outside it, so a pinch never zooms twice and never zooms the browser. A ctrl-wheel twin that arrives before `gesturestart` has already zoomed; the gesture then continues from the transform it left. The real order of Safari's events isn't observable headless. PR-A tests both orders with synthetic events, and the Safari check on real hardware is in the PR's manual list.
- **Disabled** (a failed image): every new gesture is `native`, and the Safari events aren't prevented. A ctrl gesture the stage already owned when the image failed is spent (the wheel-gesture state row): its later events are prevented and applied to nothing, on the stage or off it, until it ends.

### D3. A zoom settles when every zoom activity has ended

The **shown zoom** follows `onTransform`. The **settled zoom** is set by reading the library's actual scale once every zoom activity has ended and the library's animation has finished. Each activity begins and ends exactly once:

| Zoom activity | Begins | Ends |
| --- | --- | --- |
| Ctrl-wheel gesture | Its first moving event the stage owns | 200 ms after its last moving event, on the stage or off it, sideways ones included |
| Frame zoom | A wheel or Safari event composing a pending target | Before it is submitted: at once, when Fit, a step, an arrow-key pan, new content or unbinding discards it, or when a drag is under way at the frame that would submit it. After: the library applying or cancelling it (the `setTransform` promise), or the first frame the library has no animation (a drag's release drops one without resolving it) |
| Safari pinch | `gesturestart` | `gestureend`, or a window blur, which may take the `gestureend` with it |
| Touch pinch | `onPinchStart` | `onPinchStop`, or a touch cancel |
| A library zoom pair (a double-click or double-tap, its inner reset, Fit's reset) | `onZoomStart` | One `onZoomStop`, which comes on a timer (O16); stops retire the open pairs oldest first, since an inner reset's stop can come before its double-click's |
| A button or key step, or Fit | Our `setTransform` or `resetTransform` call | Its promise resolving, or the first frame the library has no animation (a drag's release drops one without resolving it) |
| The end snap | A settle near an end | The same as a step; the settle is published when it ends |
| A library zoom with no start we heard | A frame that changes the scale while nothing is under way | The next frame |

- **One settle per quiet spell.** When the last open activity ends, the zoom settles on the first frame the library has no animation (a fling can run 800 ms), unless another activity begins first. Overlapping inputs (a ctrl+scroll begun during a double-click's ease, a double-click inside Fit's pair) therefore settle once, at the end of the last. An end can't settle twice, and an activity from before new content ends into nothing.
- **Touch cancel** ends a touch pinch (D1).
- **An interrupted zoom settles where it stopped.** A press or pan that cuts an animation short resolves its promise at the scale reached (O11). That is the actual zoom, so it is the settled one.
- **Pans don't settle.** They don't change the scale.
- **Snapping:** a zoom within half a percentage point of either end snaps to that end with a 1 ms `setTransform`, run as an activity of its own; the settle is published once it has run. If something cuts the snap short, the settle publishes the scale the picture was left at, so the settled zoom is always the applied one. A snap due during a drag waits for the drag to end (D2), and the drag's end settles again.
- **Our animations end** when their promise resolves or on the first frame the library has no animation: a drag's release drops a running animation without settling its promise (`handlePanningEnd`, 807–848).
- **A remount** resets both zooms to 1. On unmount the library cancels its animation and resolves the promise (`dist/index.esm.js` 2608–2611, 2674–2679); the settle callback checks that the component is still mounted.

### D4. Buttons step and fit

- **− and +** step to the next level from the shown zoom (`stepZoom`), so `+` from 172 % goes to 200 %. A press during a step's ease, with no other zoom since, steps on from that step's target, so + pressed twice quickly reaches 200 % from 100 %. The target is bounded by `boundedTransform` and eased over 200 ms around the stage's centre.
- **Fit** calls `resetTransform` (200 ms), which returns to the starting placement: centred, or the top of a document. It is available whenever the transform isn't the starting placement (`atStart`), so a document panned at 100 % can return to its top.

### D5. Keys are ours

The stage handles `keydown` only when the stage itself is the target, so keys from the toolbar or a descendant are ignored.

- **Arrows** pan by 10 % of the stage, eased, and are prevented, when the picture can move that way. Otherwise the stage doesn't handle them:
  - in the viewer they reach the page, which scrolls;
  - in the dialog, its own handler decides by the **shown** zoom, as today: at Fit they change picture; above Fit it prevents them and does nothing.
- **`+`, `−` and `0`** step and fit as the buttons do.
- **Tab stop:** the viewer's stage is always focusable. The dialog's stage is focusable only while the shown zoom is above Fit, as today, so at Fit Tab moves straight to the picture buttons.

### D6. The sharper image follows the settled zoom

`requestZoom(settled)` rounds up to the next 0.5 step, as today, and sets the viewer's `sizes` and its full-resolution choice. The browser keeps painting the image it has until the new one decodes (O15), so no preloader is needed.

- **The real transition:** crossing the threshold changes the image from `src` + `srcSet` + `sizes` (`previewImage`) to `src` alone (`fullPreview`), and back. O15 covered `src` and `sizes` changes. PR-A checks both directions of this exact change, with a slow upgrade and with a zoom or page change superseding it.
- **A failed upgrade keeps the good image.** Today `onError` marks the whole preview failed. The viewer now records the request level and the decoded source (`currentSrc`) of the last load for the page and retry. An error after that shows that exact source, with no `srcset` the browser could re-pick from after a density change, and stops upgrading for the page and retry, so the last good image stays. An error before any load, or of the kept source itself, shows the placeholder.

### D7. What stays, and what goes

- **Stays:**
  - `zoom.ts`: `stepZoom`, `settle` and `requestZoom`;
  - `zoom.ts`, rewritten: `wheelOwner`;
  - `zoom.ts`, new: `wheelZoom` and `boundedTransform`;
  - `wheel-gesture.ts`.
- **Deleted:**
  - `usePanZoom.ts`;
  - `anchorScroll`;
  - `components/ui/pan-cursor.ts`;
  - `useSettledZoom.ts`, replaced by D3.

## State, authority and failure behavior

No server, contract or stored state changes. Client state:

| State | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Library transform | What the stage shows | The library (pan, fling, touch, double-click); our 1 ms and eased `setTransform`, and `resetTransform` | A `contentKey` remount | The browser; `onTransform` | Scale within the range; position within bounds when larger than the stage, centred when smaller |
| Pending zoom target | Wheel and Safari zoom not yet applied | Each zoom event, composed onto it | Applied on the next frame; discarded by a button, key or Fit; the remount | The frame callback | Events between frames add up; at most one frame scheduled |
| Submitted zoom target | The last frame's target, which the library applies on a later frame (`handleSetupAnimation`, 123–162) | The frame callback | Its animation's promise (applied, or cancelled by a newer animation or the library's own gesture); a button, key or Fit; the remount | The next zoom event's base | An event never composes from a scale the library is about to replace |
| Open library zoom pairs | How many of the library's zoom starts (Fit's reset, a double-click, its inner reset) have no stop yet | `onZoomStart` | Each `onZoomStop` retires the oldest; the remount | `onZoomStop` | Each start is one zoom activity; one stop ends one, not necessarily its own, which the settle doesn't need since it waits for none to be open |
| Last loaded level | The request level and decoded source of the last image that loaded for the page and retry, and whether an upgrade past it failed | The image's `load`; `onError` marks it capped | A new page or retry, kept per page and retry with `useKeyedState`, so a page shown again starts with none | The viewer's request; `onError` | An upgrade failure never hides a loaded image |
| Shown zoom | The latest scale | `onTransform` | The remount; the parent keeps it per mount of the library (`useKeyedState`, keyed on the content and whether the stage has a box for it), so a page or picture shown again, or a stage that lost its box and got it back, starts at Fit | The label; the buttons | Equals the library's scale as of the last frame |
| Zoom activities | The zoom activities under way (D3) | Each begin in D3 | Each end in D3; the remount and unbind end them all without settling | The settle | The zoom settles only when none is under way, once per quiet spell |
| Settled zoom | The applied zoom once every activity has ended, snapped at the ends | D3's settle | Reset to 1 on the remount, kept per mount like the shown zoom | `requestZoom`; the announcement | Equals the library's scale when it was published |
| Wheel gesture | Owner and last moving time | A gesture's first moving event over the stage | A new gesture; new content, or content lost to a failed or hidden picture, marks it spent | D2 | One owner per gesture; `native` events never reach the library; `zoom` and `pan` events are always prevented; a spent gesture's events are prevented and applied to nothing, even while the stage is disabled or has no content, which otherwise leave every new gesture to the page |
| Zoom holder | The window listener while a ctrl-wheel gesture or a Safari pinch is the preview's | The gesture's first event; `gesturestart` | The gesture's 200 ms gap; unmount | Ctrl-wheel events outside the stage, which also put off the gesture's settle; a Safari pinch's twin wheel events | Bound only during a `zoom` or `spent` gesture or a Safari pinch; the gesture settles once, after its last event wherever it lands; a spent gesture's events zoom nothing |
| Safari pinch | The scale at `gesturestart`; the twin window | `gesturestart` | 200 ms after `gestureend`; at once on a window blur, with no twin window, since no twins follow it; disabled; unmount | `gesturechange`; D2's ctrl-wheel path; the holder, which stays bound while it is open | One zoom path per pinch |
| Press kind | Whether the last press on the stage was a touch, which alone hands a pan at a resting bound to the page | Capture-phase `touchstart` and `mousedown` on the stage | Never; the next press overwrites it | `applyInputMode`, at the press and after every render, which writes it to the library's `releaseAtBounds` | The library's flag matches the press under way when its first move reads it |

**Failure behavior:**

- **A missing or failed image:** the viewer disables `PanZoomStage`; new wheel gestures pass to the page, the library's panning is disabled and the placeholder shows.
- **Unmount mid-animation:** the library resolves the promise; the settle callback ignores it once unmounted.
- **A failed sharper image:** falls back to the last loaded level (D6).

## Verification strategy

- **Pure rules (`zoom.ts`):**
  - `wheelOwner` over D2's rows, including Shift, diagonals, zero deltas and modifiers;
  - `wheelZoom` for each `deltaMode`;
  - `boundedTransform` at both ends;
  - the existing `stepZoom`, `settle` and `requestZoom` tests.
- **`PanZoomStage`, in jsdom.** The library is stubbed at the module boundary. The stub records `setTransform` and `resetTransform`, resolves their promises when the test says, and lets the test fire the callbacks. Each behaviour it models cites its O-row or source lines. The tests cover:
  - **Wheel:** native events not reaching the library; zoom and pan events always prevented; the holder preventing outside ctrl-wheels and unbinding; the edge handoff only on a new gesture.
  - **Safari:** the twins.
  - **D3:** each input's end settling; an older input's end not settling; snapping; a pan not settling.
  - **Keys:** with and without room; keys from descendants ignored.
  - **Focus:** a still press focusing the stage.
- **Seeded sequence test:** BI-047's, adapted.
  - **Generated events:** wheels (plain, ctrl, Shift, still, sideways, outside the stage), Safari gestures, button presses, promise resolutions, animation frames, pinch and double-click callbacks and frames, and `contentKey` changes.
  - **Invariants:**
    - one owner per gesture;
    - native events never reach the library;
    - zoom and pan events are prevented;
    - the holder is bound only during a zoom gesture;
    - the settled zoom equals the stub's scale once every input has ended;
    - nothing settles while a double-click, a pinch or a Safari pinch is under way.
  - **Seeds:** twenty.
- **Against the real library, in jsdom** (`PanZoomStage.library.test.tsx`): the stage and content sizes stubbed, fake timers (including `Date`) driving 4.4.0's frames. The order of events at the boundary with the library is tested here, where a stand-in can't be trusted:
  - hand-written regressions for each boundary finding of the review loop;
  - a seeded sequence test of mouse presses, moves and releases, plain, sideways and ctrl wheels, double-clicks, buttons, Fit, keys, window blur and time, checking after every event that the scale stays in range, every settle equals the scale applied when it was published, and the scale doesn't change while the library drags; and after a quiet spell, that the last settle is the picture's zoom and the hand is open. Twenty seeds by default; 300 for a search.
- **Surfaces, in jsdom:**
  - the props passed;
  - the label following the shown zoom;
  - `sizes` and the full-resolution choice following only the settled zoom;
  - the dialog's arrows at Fit changing picture;
  - Whole photo keeping the zoom, the marks setting and focus.
- **Production acceptance matrix, in headless Chrome and WebKit** on the fixture pages for Review › Lots, the Processing Images viewer and the question dialog, with the production configuration:
  - stage and content rectangles, centring and a document's top;
  - plain wheel at Fit, over a tall document, at an edge, and a page gesture entering the stage;
  - ctrl-wheel in and out, two events before a frame, and a pinch drifting off the stage;
  - the drag, momentum, the grab cursor and a release over a control;
  - eased buttons, Fit after a pan at 100 %, and the keys in both previews;
  - Whole photo;
  - the image transition in both directions, a slow upgrade, a superseding zoom and a failed upgrade;
  - touch (CDP): Fit scroll, pan, pinch, double-tap, a swipe followed quickly by a touch, and `touchcancel` mid-pinch;
  - Safari's gesture events in WebKit, gesture-first and wheel-first.

  A failure is fixed in PR-A. If the swipe-then-touch case toggles zoom, PR-A prevents it or the behaviour is revisited with Mitch. Captures and a demo recording go on the PR.
- **Manual on real hardware:** the checks listed above, in the PR.

## Migration, rollout and recovery

- **No migration:** zoom is local and never stored.
- **Rollout:** one PR, so the two models never mix.
- **Rollback:** revert that PR, which also removes the dependency.

## Risks and open decisions

- **Risk: real trackpads and Safari differ from what headless input shows.** The real-hardware checks are listed in the PR for Mitch. Headless runs can't gate them; a failure found later is fixed promptly or filed as a known issue.
- **Accepted: a pinch straight after a page scroll whose first ctrl-wheel isn't cancelable** goes to the browser, which may zoom the page. Nothing can prevent an uncancelable event. Whether a real trackpad produces one is a manual check.
- **Risk: no native scrollbars while zoomed.** Accepted with the library.
- **Risk: a click from a drag released outside the stage lands on a common ancestor** (O8). The library suppresses only a click that lands inside the wrapper after a mouse drag of more than 5 px (`dist/index.esm.js` 2943–2980). The dialog ignores a press that starts inside it and ends on its backdrop (`Dialog.test.tsx`), and neither preview's ancestors act on a plain click. Accepted.
- **Accepted trims (decided by Mitch, 2026-12-11):** the library's double-tap timing and touch handling are used as they are. `releaseAtBounds` judges a touch by its first move's main direction (`dist/index.esm.js` 463–479, 2943–2957), so a touch that starts a pan and only later meets an edge stays the library's.
- **Risk: the bundle grows.** Measured in PR-A and recorded in the PR.
- **Deferred limit: pen input** follows the library's mouse handling and gets a manual check only.
