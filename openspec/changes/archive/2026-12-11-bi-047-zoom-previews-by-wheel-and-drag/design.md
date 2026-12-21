# Design assessment

## Context and grounding

Two previews zoom: the evidence viewer (`components/operator/EvidenceViewer.tsx`) and the question picture dialog (`components/processing/QuestionFigureDialog.tsx`).

- **How each zooms today:** both lay the picture out larger inside a native scroller (`overflow: auto`).
  - The viewer sizes its `<img>` in pixels from `fit × zoom`, centred in a grid `Scroller`.
  - The dialog sizes its `Canvas` in CSS from the stage height, the picture's ratio and the zoom, centred by `margin: auto` in a flex `Stage`.
- **What else zoom drives:**
  - The viewer's requested image size and full-resolution switch come from the zoom (`needsFullResolution`, and `previewImage`'s `sizes` in `media/images.ts`).
  - The dialog's arrow keys pan a focused, zoomed stage.
- **Input handling today:** neither handles `wheel` or a pointer drag. Searched `frontend/src` for `react-moveable`, `pointerdown`, `onPointerDown`, `onMouseDown`, `wheel` and dnd-kit hooks:

  - `RegionStage` and `RotatedCropSelection` (the crop dialog) drag through react-moveable;
  - `EvidenceDragHandle` and `EvidenceDropZone` drag and drop through dnd-kit;
  - `StepInstructions` and `DisabledFeature` listen to presses.

  None zooms or pans an image, and nothing handles `wheel`.
- **Remounting:** the viewer's `Scroller` is keyed by page and rail side, so it is replaced on every page or version change and when the rail moves (#615).

**Complexity:** moderate. The input handling is new, but it sits on the existing scroll model, with no contract or persisted state.

## Goals and constraints

- **Goal:** meet the photo-framing delta's four requirements, "Zoomable previews zoom with the wheel", "A wheel gesture keeps one owner", "Zoomable previews pan by dragging" and "Zoom buttons step from any zoom", plus the capture-media delta on stepped image requests. The proposal states the outcome.
- **Constraints:**
  - Keep the native scrollers, so scrollbars, keyboard scrolling and the viewer's measured fit keep working.
  - Keep each surface's zoom range: 1–3 in the viewer, 100–400 % in the dialog.
  - Leave touch alone.

## Decisions and alternatives

### D1. One helper and one hook, bound by a callback ref

- **`frontend/src/media/zoom.ts`** holds the pure rules, with unit tests:
  - `wheelOwner(...)`: who owns a wheel gesture (D2);
  - `wheelZoom(zoom, delta, range)`;
  - `stepZoom(zoom, levels, direction)`;
  - `settle(zoom, range)`: snaps a zoom to an end it is within half a percentage point of (for example 100.3 % becomes 100 %);
  - `anchorScroll(...)`: the scroll offsets that keep an image point under the pointer (D3);
  - `requestZoom(zoom, step)`.
- **`frontend/src/media/usePanZoom.ts`** takes:

  - the zoom the component owns, with its setter;
  - the range;
  - a `disabled` flag: the viewer sets it while its image is missing, has failed or has no fit. The dialog leaves it off; its pictures show their own fallback, and zooming one is harmless;
  - a `contentKey`, which changes when the content is laid out anew at the same zoom (another page or retry in the viewer; another picture or Whole photo in the dialog) and discards a pending anchor;
  - an `alsoRef`, another ref for the same scroller: the viewer's `measureScroller`, the dialog's `stage` holder.

  The content to anchor on is the scroller's first child.

  It returns one stable **callback ref** for the scroller. The ref binds the wheel, pointer and Safari gesture listeners to each element it is given, runs `alsoRef`, and returns a cleanup (React 19) that unbinds both, ends any drag and drops the anchor.

  The cursor needs no React state. The hook sets the scroller's `data-pan` to `ready` while the content overflows and the hook isn't disabled, and to `dragging` during a pan. It recomputes this from the scroll sizes on binding, after every zoom render and on every mouse move. The shared `panCursor` style turns it into a hand.

  The buttons call `stepZoom` and set the zoom themselves.
- **`frontend/src/media/wheel-gesture.ts`** holds the one wheel gesture in the window, as module state, because the browser has one wheel stream however many previews listen (D2).
- **`frontend/src/media/useSettledZoom.ts`** gives the zoom once it has held for 500 ms, for a visually hidden live region, so a screen reader hears where a wheel or pinch stops, not every step.
- **Why a callback ref:** the viewer replaces its scroller element, so effects bound to a ref object would keep listening to the removed one.
- **Rejected:**
  - Transform-based packages, which break the scrollers and the density rule (the proposal's reuse table).
  - A gesture package, a dependency for little code.
  - A copy of the logic in each surface.

### D2. Who owns a wheel gesture

Three review rounds each found a wheel input the rules missed. Two causes are now fixed at the source. First, ownership is one pure function, `wheelOwner`. Second, the **gesture boundary** is defined so that ctrl, the one input whose change must change the owner, is constant within a gesture; other inputs (floor, room, axis) may change mid-gesture, which is harmless because the owner comes from the first event only. A table-driven test enumerates every combination of the inputs below, and a sequence test covers the boundary, so a missed case fails a test rather than reaching review.

**The stage** means the scroller's client area, excluding its scrollbars, in the spec and in D2, D3 and D4 alike. Whether an event is over it is judged by the event's target being inside the scroller and its position being within the client rectangle. The dialog's previous and next buttons and page badge sit outside the scroller, so they are not over it.

**A gesture** is a run of wheel events, seen by a window-level listener, in which:

- each event is less than 200 ms after the last;
- `ctrlKey` doesn't change.

A ctrl change, as when a pinch follows a page flick, starts a new gesture. The owner is decided on a gesture's first event and every event in it follows that owner. This includes after the pointer leaves the stage: while the preview owns a gesture, a second, non-passive window listener is bound and keeps applying the owner's choice; it is removed when the gesture ends, so page scrolling never waits on the main thread otherwise.

**Inputs** read from the first event, with the inputs the browser sends folded into them:

- **ctrl:** `ctrlKey`, set for a trackpad pinch or ctrl-wheel.
- **origin:** whether the first event is over the stage and `cancelable`. A first event that the browser has already made non-cancelable, mid-way through its own scroll sequence, counts as having started elsewhere, because it can't be prevented.
- **axis:** horizontal when `|deltaX| > |deltaY|`, or when `shiftKey` is set (some browsers send shift-wheel as vertical deltas); otherwise vertical, including a tie.
- **other modifiers:** `altKey` or `metaKey` set: Native, so browser and system shortcuts keep working.
- **direction:** forward or backward on the axis.
- **floor:** whether the zoom is at its smallest.
- **room:** whether the stage can scroll in that direction.

**Ownership** is decided by the first row that matches, top to bottom:

| # | First event                                                   | Owner for the whole gesture                                                                                                   |
| - | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1 | Origin elsewhere                                              | Native: whatever the gesture began doing                                                                                      |
| 2 | `altKey` or `metaKey`                                         | Native                                                                                                                        |
| 3 | `ctrlKey`                                                     | The preview: zoom by `deltaY`, always `preventDefault`, at either end too, so the browser never zooms the page from the stage |
| 4 | Horizontal axis                                               | Native: the stage scrolls horizontally if it can, otherwise the nearest scrolling ancestor                                    |
| 5 | Vertical, above the smallest zoom                             | The preview: zoom, consumed, including past the floor                                                                         |
| 6 | Vertical, at the smallest zoom, room in the wheel's direction | Native scrolling of the stage (a tall document)                                                                               |
| 7 | Vertical, at the smallest zoom, no room, forward              | The preview: zoom in, consumed                                                                                                |
| 8 | Vertical, at the smallest zoom, no room, backward             | Native: the nearest scrolling ancestor (the page, or a dialog's body)                                                         |

- **Listeners:**
  - the scroller's wheel listener is added with `{ passive: false }`;
  - a passive window listener follows every wheel event, so a gesture that began elsewhere is known as such;
  - `wheel-gesture.ts` caches each event's "starts a gesture" answer, so every listener that sees an event agrees on it, in whatever order they run, and a new gesture clears the owner;
  - while a preview owns a gesture, a non-passive window listener carries it on after the pointer leaves. It is removed 200 ms after the owner's last moving event, so page scrolling never waits on it otherwise. The scroller marks the events it handles and the window listener skips them, so each event is applied once.

- **Outside the table:** a `disabled` hook keeps its listeners bound but they return at once, so every wheel passes through; an owned gesture stops applying events too. A wheel event with zero delta on both axes neither starts nor extends a gesture, but one 200 ms or more after the last moving event leaves the gesture with no owner.

- **Overlays:** controls laid over the dialog's stage (previous and next buttons, page badge, zoom bar) are outside the scroller, so a gesture starting on them is not over the stage. Radix lets a pinch there zoom the page, as it does today.

- **Zoom per event:** `exp(-deltaY × k)` after normalising `deltaMode` lines and pages to pixels, with `k` chosen so one mouse notch (about 100 px) is about 1.2×. A pinch's smaller deltas zoom smoothly by the same rule.

- **The ceiling:** a wheel-in at the largest zoom is consumed and does nothing.

- **Safari** reports a trackpad pinch as `gesturestart` and `gesturechange` with a `scale`, not as a ctrl-wheel. The hook prevents those over the stage and zooms by the change in scale, as row 3. Between `gesturestart` and `gestureend`, ctrl-wheel events are ignored, so a pinch never zooms twice. This is unverified headless and recorded as a manual check.

- **Target zoom in a ref:** several wheel events can arrive before React renders, so the hook keeps the target zoom in a ref and computes each event from it, not from a stale prop.

- **Trackpad trade-off:** a two-finger vertical swipe over a zoomed preview zooms (row 5), as a mouse wheel does, because the browser doesn't reliably tell a trackpad from a mouse. Trackpad users pan by a horizontal swipe (row 4), dragging, scrollbars or the keyboard. This follows Mitch's request for scroll to zoom.

- **Rejected:**
  - ctrl-wheel only: Mitch asked for scroll to zoom.
  - Always consuming the plain wheel: it traps page scrolling and makes a tall document unreadable by wheel.
  - Guessing trackpad from mouse by the size of the deltas: unreliable across browsers and devices.

### D3. Anchoring on the image, not the scroll box

- **Before a zoom:** the hook records the pointer's fraction of the content element's rectangle (the image or canvas), with the pointer's offset in the scroller.
- **After render:** a layout effect sets each axis's scroll to `fraction × new content size + content offset − pointer offset`, clamped to the scroll range, so nothing paints in between.
- **Smaller than the stage:** an axis where the content is still smaller than the stage has no range, so the content stays centred, as the spec scenario says.
- **The dialog's Whole photo mode** changes the canvas's ratio while keeping the zoom and the element, so switching it discards the anchor as a zoom change does.
- **Discarding an anchor:** the anchor stores its target zoom and element. Any other zoom change (Fit, a button, a page change, a clamp to the same zoom) or a replaced element discards it, so a later change never applies a stale anchor.
- **Rejected:** a fraction of `scrollWidth`, which is the stage's width while the image is smaller and drifts on the first overflow.

### D4. Drag to pan with the mouse

- **When it pans:** a primary-button `pointerdown` from a mouse, inside the stage (the scroller's client area, D2) of an overflowing scroller, including any margin around a picture narrower than the stage, starts a pending drag. A press on the scroller's own scrollbars never does, so dragging a scrollbar thumb works as before. Classic scrollbars lie outside the client area. Overlay scrollbars (macOS's default) take no layout space and sit inside it, so when the scrollbar takes no space on an overflowing axis (`offsetWidth − clientWidth` is 0 for the right edge, `offsetHeight − clientHeight` for the bottom edge), a 16 px band along that edge is treated as scrollbar. This is a manual check on macOS.
- **Once the pointer moves 4 px** from a pending drag, and not before, the hook:
  - captures the pointer;
  - sets `dragging`;
  - scrolls by the movement until `pointerup`, `pointercancel` or `lostpointercapture`, or until the element is replaced.
- **Clicks:** a drag that moved suppresses the click that follows. A still press is left alone: it is not prevented, so the dialog's stage still takes focus, which arrow-key panning relies on.
- **No native drag or selection:** the viewer's image gets `draggable={false}`, as the dialog's already have. The picture is `user-select: none` at all times, as in `RegionStage`, and `selectstart` is prevented while a drag is pending, so no selection starts within the 4 px threshold.
- **Touch and pen** are ignored and keep native behaviour. Pen drag would need `touch-action` changes that also affect touch, so it is left as a limit.
- **Cursor:** `grab` while the content overflows and the hook isn't disabled; `grabbing` while dragging (`data-pan`, D1).
- **Lost releases:** a move with no primary button held, a context menu, or the window losing focus ends the drag, so a release the page never saw can't leave it panning.
- **Rejected:** panning with no threshold, which would swallow clicks and focus.

### D5. Buttons, ends and display

- **Buttons:** − and + step to the next fixed level from any zoom: the viewer's 1, 1.5, 2, 2.5 and 3; the dialog's 100, 150, 200, 300 and 400 %. From 1.72 they move to 2 or 1.5.
- **Settling:** every zoom change goes through `settle`, so a wheel ending at 100.3 % becomes Fit. The dialog's stage then stops being focusable, its arrows step pictures, and the viewer's Fit button disables, as at a true Fit.
- **Display:** the shown and announced percentage and the dialog's stage label round to whole numbers.
- **Zoom variable:** the dialog's `Canvas` takes zoom through an inline CSS custom property, not a styled-components interpolation, so continuous values don't generate a class each.
- **Motion:** zoom is instant, with no animation, so reduced motion needs nothing.

### D6. The viewer requests images at the stepped zoom

`needsFullResolution` and the `sizes` width take `requestZoom(zoom, 0.5)` instead of `zoom`. The image grows smoothly, while the browser's `srcset` choice and the full-resolution switch change only when the rounded zoom crosses a step. The capture-media delta restates "Viewer zoom" in those terms.

### D7. Resets, labels and keyboard

- **Fit:** page and version changes still set the zoom to Fit, which discards any anchor. In the viewer they also replace the scroller element, which ends a drag (D1). A rail move replaces it too while keeping the zoom (#615).
- **Keyboard:** the dialog's arrow keys and Left/Right picture stepping are unchanged.
- **Labels:** the viewer's scroller label becomes "Evidence image; scroll or pinch to zoom, drag to move". The dialog's zoomed stage label becomes "Picture at N%; drag or use the arrow keys to move around it".

## State, authority and failure behavior

**Stored state:** none. Zoom is the component state each surface already has. The hook keeps per-gesture state in refs only:

| Ref                        | Meaning                                                                                                   | Set                                                | Cleared                                                                                                                                                                 | Read                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Window wheel time and ctrl | When the last moving wheel event anywhere was seen, and its ctrl key (module state in `wheel-gesture.ts`) | The first listener to see a moving wheel event     | Superseded by the next moving event                                                                                                                                     | Gesture start (D2), cached per event |
| Gesture owner              | The owner decided on a gesture's first event                                                              | First event of a gesture                           | The next moving or still wheel event 200 ms or more after the last moving event (or with an earlier timestamp), or a moving event with a different `ctrlKey`            | Every event of the gesture           |
| Target zoom                | The zoom the latest wheel event asked for                                                                 | Each zooming wheel event                           | When the rendered zoom matches, or on any other zoom change                                                                                                             | The next wheel event                 |
| Pending anchor             | Image fraction and pointer offset, with target zoom and element                                           | A zooming wheel event                              | The layout effect that applies it; any other zoom change or a Whole photo switch; element replaced                                                                      | The layout effect                    |
| Drag                       | Pointer id, start point, start scroll, whether it has moved 4 px (and so captured)                        | `pointerdown` inside the stage, off its scrollbars | `pointerup`, `pointercancel`, `lostpointercapture`, a move with no button held, `contextmenu`, window `blur`, the next press, element replaced, a move while `disabled` | Move                                 |
| Suppress next click        | A moved drag just ended                                                                                   | `pointerup` after a moved drag                     | The next click, the next `pointerdown`, or 300 ms                                                                                                                       | The click handler (capture phase)    |
| Safari gesture scale       | The last `scale` of a Safari pinch                                                                        | `gesturestart` (1) and each `gesturechange`        | `gestureend`                                                                                                                                                            | The next `gesturechange`             |

**Failure behaviour:**

- **Missing or failed image, or no fit yet:** `disabled` is set, so the wheel passes through and drags don't start. The existing placeholder shows.
- **Unmount or element replaced:** the callback ref unbinds and resets.

## Verification strategy

- **Unit tests** (`media/zoom.test.ts`), written against stub exports so they fail for the intended reason:
  - every combination of D2's inputs (origin, alt or meta, ctrl, axis, shift, direction, floor, room), table-driven against D2's rows;
  - wheel normalisation;
  - the ceiling;
  - `settle`;
  - stepping from off-level values;
  - anchoring with content smaller and larger than the stage;
  - request rounding.
- **Hook and component tests** (jsdom, stubbing scroll sizes, `getBoundingClientRect`, `setPointerCapture` and `ResizeObserver`, and dispatching `WheelEvent`, `PointerEvent` and Safari `GestureEvent`-shaped events):
  - zoom and `preventDefault`;
  - pass-through cases;
  - gesture continuation;
  - a gesture that started outside;
  - the anchor applied after render;
  - drag past the threshold;
  - click suppression;
  - a still press focusing;
  - touch ignored;
  - `draggable={false}`;
  - buttons from 1.72;
  - settling at 100.3 %;
  - the viewer's `sizes` following the stepped zoom.
- **Seeded sequence test:** a random sequence of events from a fixed seed, checking the invariants after each step:

  - wheel, ctrl-wheel and a wheel outside;
  - a ctrl change within 200 ms of a page scroll, and a non-cancelable wheel event;
  - two wheel events between renders;
  - pointer down, move, up and cancel;
  - button presses and Fit;
  - a page change between a wheel and its layout effect;
  - the scroller replaced mid-drag.

  The invariants:

  - zoom stays within range and settled;
  - no drag outlives up, cancel or a replaced element;
  - an anchor never applies after another zoom change;
  - each wheel event is applied at most once;
  - a click is suppressed only after a moved drag.

  It prints the seed and sequence on failure.
- **Browser** (headless Chrome on the fixture pages, with Playwright wheel and mouse input):
  - zoom around a point on both axes;
  - drag pan, with no native image drag;
  - page scroll at Fit;
  - a tall document read by wheel;
  - a ctrl-wheel at Fit not zooming the page;
  - a page scroll passing over the viewer;
  - captures for the PR.
- **Limits:** these can't be exercised headless and are manual-check items in the PR:
  - a real trackpad, including the pinch speed (`k`) and a pinch straight after a page scroll;
  - Safari's gesture events;
  - macOS overlay scrollbars (D4);
  - a pen.

## Migration, rollout and recovery

Frontend-only behaviour with no stored state. Rolling back is reverting the PR.

## Risks and open decisions

- **Risk: wheel ownership surprises.** D2's table is the one rule, and each row has a test and a browser check. A slow mouse wheel, with notches more than 200 ms apart, scrolling the page up past the viewer at Fit starts a new gesture over the stage and zooms in (row 7); the next backward notch then zooms back out. Accepted for now: a longer gap (Firefox groups wheel input over about 1.5 s) would hold the page after a real pause instead.
- **Risk: two clocks for one gap.** Gestures are timed by event timestamps, but the owner's window listener is removed by a 200 ms timer. If a long task delays input past the timer, a queued event that still belongs to the gesture reaches only the scroller's listener: over the stage it still zooms; beyond it the page scrolls. Accepted: it needs a stall of over 200 ms in the middle of a gesture whose pointer has left the stage.
- **Deferred limit: touch pinch and pan, and pen drag.** Out of scope (proposal and D4). Touch keeps native scrolling. Not filed until someone asks for them.
- **Related:** BI-046 (opening a document at the cited observation) will also set the viewer's scroll position. D3's anchor is discarded on any zoom change, so the two don't fight.
- **Raised with Mitch, not blocking:** the slow-wheel trade-off above. The plan keeps 200 ms; a longer gap is a one-constant change if he prefers it.
