# Implementation notes

Delivered: the plan merged in #620 and PR-A merged in #621 with its browser captures. Archived.

## Changes to the plan

The design (D1, D2, D4, D7 and the state table) was amended to match each of these.

- **2026-12-11T07:59+11:00, the hook's interface is smaller than D1 first said.** It returns only a callback ref.
  - **Cursor:** it lives in the scroller's `data-pan` attribute, recomputed from the scroll sizes, so no `dragging` or `overflows` state can go stale.
  - **Buttons:** they call `stepZoom` directly.
  - **Content:** the scroller's first child.
  - **New options:** `contentKey` discards a pending anchor on new content at the same zoom, which settles round 6's Whole photo point. `alsoRef` composes the viewer's and dialog's own refs.
- **2026-12-11T07:59+11:00, the gesture tracker is module state** in `media/wheel-gesture.ts`, which settles round 6's tracker point. It caches each event's "starts a gesture" answer, so listener order no longer matters.
- **2026-12-11T07:59+11:00, the dialog's zoom state is a scale** (1–4), the same units as `zoom.ts`.
- **2026-12-11T08:11+11:00, `disabled` keeps the listeners bound** and returns early, so the scroller never rebinds when an image fails or loads. The dialog passes no `disabled`: its pictures show their own fallback.
- **2026-12-11T08:11+11:00, the zoom is announced once it settles** (`useSettledZoom`, 500 ms), in a visually hidden live region. The visible percentage is no longer live, so a pinch doesn't read out dozens of steps.

## Unexpected challenges

- **2026-12-11T07:59+11:00, the seeded test found a stale drag.** A press that can't pan, such as at Fit, left an earlier pending drag in place. The next move then panned and swallowed the click. Every press now ends any earlier drag. There is a regression test.
- **2026-12-11T07:59+11:00, the seed search found an over-strict invariant.** "An anchor never applies after another zoom change" failed when a button chose the very zoom the wheel had asked for. That anchor is correct, so the invariant now covers a different zoom only. Twenty seeds pass.
- **2026-12-11T07:59+11:00, the browser check found a stale hand cursor.** It updated only on pointer moves, so after a wheel zoom or Fit it was wrong until the mouse moved. The zoom layout effect now applies the same cursor rule. There is a regression test.
- **jsdom limit:** `toHaveStyle` doesn't read custom properties, so the dialog test reads `--zoom` directly.

## Decisions made during implementation

- **2026-12-11T07:59+11:00, the drag row (round 6 wording point):** a drag is set only by a pannable press. That means a primary mouse button, on an overflowing scroller, inside the stage and off any scrollbar band.
- **2026-12-11T07:59+11:00, browser check (headless Chrome, fixture pages):**
  - **Viewer:**
    - six forward notches over a mark reached 299% and were prevented. The mark stayed under the pointer vertically (0.699 for 0.70). Horizontally it settled at 0.709, since the picture stays centred until it overflows sideways;
    - a drag panned by (+60, +40), with no dragstart and no selection;
    - a backward wheel at Fit scrolled the page;
    - a ctrl-wheel at Fit was prevented both ways;
    - a document read down and up inside the stage, then zoomed at its top;
    - a page scroll passing over the viewer kept scrolling at 100%;
    - - from 173% went to 200%.
  - **Dialog:**
    - the wheel went to 173% with a rounded label;
    - a pinch went to 200%;
    - a drag panned;
    - a still click focused the stage, and ArrowLeft panned;
    - Whole photo kept the zoom;
    - Fit then ArrowRight showed picture 2.

## Review loop

- **Scope:** the plan's artifacts and the BI-047 index entry.

- **Bar for a blocking finding:**
  - an incorrect claim about the current code;
  - a requirement or scenario that is wrong, untestable or contradicts the design;
  - a decision that would cause a defect an operator reaches in normal use;
  - a missing surface;
  - a planning rule broken.

- **2026-12-11T07:13+11:00, plan review round 1 (173b11e7):** six blocking findings, fixed:

  - **Wheel ownership:** a pinch at Fit would zoom the browser page; a tall document could be wheeled down but not up; a page scroll passing over the viewer would be captured. These three were one class: who owns a wheel gesture was never decided. Design D2 now settles it once, in a table, at the gesture's first event, with a test per row.
  - **Stepped requests:** the stepped image request contradicted capture-media's "Viewer zoom". There is now a MODIFIED delta.
  - **Remounts:** the viewer replaces its scroller on every page change, so the hook binds by callback ref (D1).
  - **Native image drag:** it would cancel the pan, so the viewer's image gets `draggable={false}` (D4).
  - **Anchoring:** it drifted while the image was smaller than the stage, so it now anchors on the image rectangle (D3), and the marking scenario says when it can stay under the pointer.

  Non-blocking points, folded in:

  - the target zoom is kept in a ref, and the anchor is discarded on any other zoom change;
  - zoom settles at the ends;
  - the dialog's zoom moves to an inline variable;
  - `disabled` and `overflows` are in the hook's interface;
  - the still-press scenario now covers focus;
  - pen is out of scope;
  - Safari gesture events are handled;
  - the ceiling is consumed;
  - the labels and motion are stated;
  - the claim about pointer handling is corrected;
  - RED is written against stubs;
  - jsdom's stubs are named;
  - there is an arrow-key scenario;
  - BI-047's statuses now match the index;
  - BI-046 is named as related.

- **2026-12-11T07:13+11:00, pre-review impact check for plan round 2:** searched the change for:
  - `scroll to inspect`, `pen`, `ref`, `anchor`, `Fit` and `In progress` (proposal, design, tasks: updated);
  - the photo-framing scenario names used in tasks.md's acceptance (all match the delta);
  - `Viewer zoom` (the capture-media delta and task 2).

- **2026-12-11T07:20+11:00, plan review round 2 (e4bc54e7):** seven blocking findings, fixed.
  - **The loop wasn't converging on the wheel.** Two of the findings were more wheel-ownership cases: horizontal input was undefined and swallowed above Fit, and a ctrl gesture that started outside the preview could zoom the browser page over the picture. Rounds 1 and 2 both found this class. Shared rule: ownership must cover every input the browser sends. Rather than patch, D2 is now one pure function, `wheelOwner`, of every input dimension (ctrl, axis, direction, origin, floor, room), with ordered rows. A table-driven test enumerates every combination, so a missed case fails a test. The trackpad trade-off (a vertical swipe over a zoomed preview zooms) is stated.
  - **Other blocking fixes:**
    - a press on a scrollbar would start a pan, so pans start only inside the content;
    - the mid-drag scenario named a live update the viewer doesn't act on, so it now uses back navigation;
    - a broken link failed `lint:markdown`;
    - PR-Z and task 4 didn't sync `capture-media` (same cause as round 1: readers of the new delta weren't all updated);
    - the proposal still claimed no drag code exists.
  - **Non-blocking, folded in:**
    - a non-passive window listener keeps an owned gesture after the pointer leaves;
    - rows for click suppression and Safari's scale;
    - the capture-media prose names the stepped zoom;
    - D1–D7 in tasks;
    - BI-047 sized M.

- **2026-12-11T07:20+11:00, pre-review impact check for plan round 3:** searched the change for:
  - `photo-framing` and `capture-media` (tasks' plan context, PR-Z, task 4, proposal capabilities: all name both);
  - `pointerdown`, `scrollbar`, `deltaX`, `horizontal`, `ctrl` and `origin` (D2, D4, the spec requirements and tasks: consistent);
  - `live update` (gone from the spec);
  - every acceptance scenario name against the deltas, by script.

- **2026-12-11T07:26+11:00, plan review round 3 (9a790b16):** three blocking findings, fixed.
  - **Wheel ownership, a third time.** Row 1 couldn't apply to a gesture that started outside, so a pinch straight after a page flick would zoom the browser page. A non-cancelable first event couldn't be prevented. The spec said "over the preview" where the design said "over the picture". Shared rule: every input the owner function reads must be constant within a gesture and named the same way everywhere. Fixed at the source:

    - a gesture now ends when `ctrlKey` changes, not only after 200 ms;
    - a non-cancelable first event counts as started elsewhere;
    - shift, alt, meta and an axis tie are folded into the inputs;
    - "the stage" (the scroller's client area, margins included) is the one word in the spec, D2 and D4;
    - a scenario covers a pinch after a page scroll.

    Mitch was told the loop wasn't converging and that the design, not the cases, was changed.
  - **Drag inventory:** it missed `RotatedCropSelection`. The search over `frontend/src` (`react-moveable`, `pointerdown`, `onPointerDown`, `onMouseDown`, `wheel`, dnd-kit hooks) found `DisabledFeature`, `StepInstructions`, `RegionStage`, `EvidenceDragHandle` and `RotatedCropSelection`. All five are now named in the design, and the proposal names the react-moveable ones.
  - **Non-blocking, folded in:**
    - the mid-drag scenario is set in Review › Lots, reached by a link;
    - the requirement says the owner is chosen at the gesture's start;
    - the horizontal rule says "plain";
    - the scroller listener is `{ passive: false }`;
    - how origin is judged;
    - Safari can't double-zoom;
    - the slow-wheel risk is accepted;
    - "the nearest scrolling ancestor".

- **2026-12-11T07:26+11:00, pre-review impact check for plan round 4:** searched the change for:
  - `picture` against `stage` in the spec, D2 and D4: D2 and D4 use the stage; the spec uses the picture only for what is zoomed or dragged;
  - row numbers (`row [0-9]`): D2's trade-off and Safari lines are renumbered, and so is the risk;
  - `Gesture owner` (the state table clears it on a ctrl change);
  - the acceptance scenario names against the deltas, by script.

- **2026-12-11T07:35+11:00, plan review round 4 (adfdbefc):** two blocking findings, fixed. No new wheel-ownership case was blocking, so that loop has converged.
  - **Architecture doc:** `frontend/ARCHITECTURE.md` describes both surfaces' zoom, so tasks 2.3 and 3.3 now update it.
  - **Overlay scrollbars:** the scrollbar exclusion assumed scrollbars lie outside the client area, which is false for macOS overlay scrollbars. D4 now treats a 16 px edge band as scrollbar when the scrollbar takes no space, with a manual check.
  - **Non-blocking, folded in:**

    - the window listeners' phase and passivity, and that the non-passive one exists only while a preview owns a gesture;
    - stage naming in the state table, task 1.2 and the proposal;
    - D2's constancy claim narrowed to ctrl;
    - `disabled` and zero deltas;
    - the dialog's overlays;
    - selection prevented within the drag threshold;
    - `overflows` used for the cursor only, with decisions read fresh;
    - manual checks for pinch speed, a pinch after a page scroll, and overlay scrollbars;
    - `zoomText` noted;
    - `settle` measured in percentage points.

    The slow-wheel trade-off is raised with Mitch in the PR instead of being called settled.

- **2026-12-11T07:35+11:00, pre-review impact check for plan round 5:** searched the proposal, design, tasks and spec for `picture`, `content`, `passive`, `overflows`, `half a percent` and `None needs`. Every remaining "picture" names what is zoomed or dragged, not where a gesture starts. Task numbering was checked, and so were the acceptance scenario names, by script.

- **2026-12-11T07:39+11:00, plan review round 5 (9c00e04c):** one blocking finding, fixed. Round 4's overlay-scrollbar edit had dropped D4's "Once the pointer moves 4 px" lead-in, so capture read as happening on press. That is the same class as rounds 1 and 2, a fix not checked against its neighbours. The lead-in is restored, and the Drag row now records whether the pointer has moved.

  Non-blocking, folded in:

  - each wheel event is applied once (the scroller marks the events it handles, and the window owner listener skips them), with an invariant;
  - the sideways-swipe scenario uses a landscape photo wider than the stage;
  - Whole photo discards the anchor, with a browser check;
  - the overlay band covers both axes;
  - stable composed refs in both surfaces, with tests;
  - `EvidenceDropZone` added to the inventory.

- **2026-12-11T07:39+11:00, pre-review impact check for plan round 6:**
  - D4 was read top to bottom after the edit;
  - "Pending anchor" in the state table, "anchor" in D3 and the sequence invariants now all agree on the Whole photo discard;
  - the acceptance scenario names were checked against the deltas, by script.

- **2026-12-11T08:02+11:00, PR-A review scope and bar.**
  - **Scope:** `media/zoom.ts`, `media/wheel-gesture.ts`, `media/usePanZoom.ts` and their tests; the evidence viewer and question picture dialog wiring; `components/ui/pan-cursor.ts`; `frontend/ARCHITECTURE.md`; this change's notes and tasks; BI-047's status. The behaviour must meet the photo-framing and capture-media deltas.
  - **Event combinations it must handle:**
    - every D2 input;
    - gesture continuation and a ctrl change;
    - a non-cancelable first event;
    - pointer leaving mid-gesture;
    - two wheels between renders;
    - a button or Fit between a wheel and its render;
    - page, picture or Whole photo changes;
    - a replaced scroller mid-drag;
    - a still press;
    - touch, pen and other buttons;
    - scrollbar presses, classic and overlay;
    - Safari gesture events;
    - failed images.
  - **Non-goals:** touch pinch, touch pan and pen drag.
  - **Bar for a blocking finding:** a defect an operator reaches in normal use of either preview, a broken guideline rule, or a doc or spec claim the code doesn't meet.

- **2026-12-11T08:02+11:00, pre-review adversarial pass (round 1).** Within one wheel event, the hook calls these in order:

  1. `startsGesture`;
  2. `choosesPreview` (it reads the scroll sizes);
  3. `claimGesture`, then adding the window listener;
  4. `applyWheel`, which marks the event, prevents it, then `zoomAround` sets the anchor, the target and `onZoom`.

  Then React renders, and the layout effect applies or discards the anchor and refreshes the cursor. Events that can land between those calls:

  - **another wheel before the render:** covered by "two wheels before a render";
  - **a button or Fit:** covered by "button after a wheel";
  - **a page or picture change:** covered by "page change at Fit" and the contentKey test;
  - **a scroller replacement:** covered by "scroller replaced";
  - **the pointer leaving:** covered by the window-continuation test;
  - **a press, move or release:** covered by the pointer events in the generator.

  Twenty seeds pass.

- **2026-12-11T08:11+11:00, PR-A review round 1 (037487a0):** three blocking findings, fixed.
  - **Departures not recorded:** "Changes to the plan" said None, because an earlier edit to notes.md silently missed its target. The departures are now recorded, and D1, D2, D4, D7 and the state table match the code. Two places where the design was the better rule now follow it in the code: the owner window listener is removed 200 ms after its last event, and a drag ends on a move while disabled. This is the same class as plan rounds 2 and 5, a change not carried into the documents beside it. From now on, every scripted edit asserts that it matched.
  - **Zero-delta events:** they opened a native gesture. They now neither start nor extend one, with a test.
  - **Lost releases:** a release the page never saw (a ctrl-click context menu, another window) left a drag that panned with no button held. A move with no button held, `contextmenu` and window `blur` now end it, with tests.
  - **Non-blocking, fixed:**
    - a replaced scroller shows its hand at once, and the seeded step now expects it;
    - an owned gesture stops applying while disabled;
    - the zoom is announced once it settles;
    - the viewer reads its limits from `ZOOM_RANGE`;
    - a test name no longer claims a hand check;
    - task 2.1 is reworded;
    - a composed ref without a cleanup is tested;
    - ARCHITECTURE.md names `wheel-gesture.ts` and "starts over the stage";
    - the D7 label now matches the code.
  - **Non-blocking, recorded and not changed:**
    - the seeded test doesn't yet generate Safari gestures, `disabled` toggles or overlay-band presses (each has a scenario test);
    - the fake layout keeps a classic scrollbar on both axes and a fixed client width, while the dialog's stage loses width when a scrollbar appears. The browser check covers the dialog's anchoring;
    - `ratioStyle` keeps its name.

- **2026-12-11T08:11+11:00, pre-review impact check for round 2.**
  - **State the fixes touched:** `drag` (set by a press, read by moves, cleared by release, cancel, lost capture, a buttonless move, `contextmenu`, `blur`, the next press, a disabled move and unbind), the owner window listener (added in `holdGesture` and removed by its timer, a lost gesture or unbind), and `lastTime` and `lastCtrl` (now skipped for still events).
  - **Readers of `drag`:** the move, release, select and click handlers, and the cursor. Searched `drag` in `usePanZoom.ts`; each reader checks for null.
  - **Readers of the window listener:** `handleWindowWheel`, with `releaseTimer` cleared on unbind. Searched `handleWindowWheel` and `releaseTimer`; all are inside `bindWheel`.
  - **Sibling rules:** searched `showPanCursor` (bind, zoom effect, moves, `endDrag`) and `disabled` (`applyWheel`, `handleWheel`, the gesture start, the press, the move, the cursor).
  - **Live region:** both surfaces use `useSettledZoom`; searched `aria-live` in both files.
  - **Seed search:** twenty seeds were rerun after the fixes.

- **2026-12-11T08:19+11:00, PR-A review round 2 (e7c1f1a1):** one blocking finding, fixed.
  - **F1, still events after a gesture:** still events after a gesture ended were still applied by the old owner, which re-bound the non-passive window listener. This is the same class as round 1's B2. The shared rule: a still event touches no gesture state except to end an expired gesture's ownership. My round 2 impact check listed the timing state but missed `owner`. Now a still event 200 ms or more after the last moving event clears the owner, and a still event never holds the window listener. There is a regression test, and the seeded generator now sends still events at varied gaps; twenty seeds pass.
  - **F2, non-blocking, fixed:** a Safari pinch stops once the preview is disabled, with a test. It is the same sibling search miss as F1: the `disabled` search must cover every handler.
  - **F3, non-blocking, accepted:** the gesture gap is measured on two clocks. It is recorded under the design's risks.
  - **F4, non-blocking, fixed:** the cursor attribute is written only when it changes.

- **2026-12-11T08:19+11:00, pre-review impact check for round 3.**
  - **`owner`:** searched `owner` and `ownsGesture`. It is set by `claimGesture`, cleared by a new moving gesture or an expired still event, and read by `handleWheel` and `handleWindowWheel`. Both now see no owner after an expired still event.
  - **Every handler for `disabled`:** searched `options.current.disabled` and `disabled` in `usePanZoom.ts`. It is checked by `handleWheel`, `applyWheel` (so also the window listener), `handleGestureStart`, `handleGestureChange`, `handlePointerDown`, `handlePointerMove` and the cursor. `handleGestureEnd` only clears.
  - **`holdGesture`:** reached only from `applyWheel`, now only for moving events.
  - **`showPanCursor` callers:** bind, the zoom effect, moves and `endDrag`. All get the write-on-change behaviour.

- **2026-12-11T08:31+11:00, PR-A review round 3 (2f432bb4):** nothing blocking. The reviewer checked F1's fix by mutation: putting back e7c1f1a1's `wheel-gesture.ts` failed both the new regression test and the seeded test. Its adversarial pass between `startsGesture`, the cache, `applyWheel` and the release timer found nothing beyond the accepted F3. The one minor point was D2's prose lagging the state table on still events; it now says "last moving event" and that a late still event ends ownership.

- **2026-12-11T08:35+11:00, docs check of d708ebd3:** nothing blocking. Its wording point on the state table's Gesture owner row ("last moving event", an earlier timestamp, and a ctrl change only on a moving event) was applied in the archive PR.

- **2026-12-11T08:35+11:00, PR-A merged** as #621 at d708ebd3. CI passed: formatting, markdown, TypeScript lint and the frontend tests. Its seven captures cover the viewer and dialog checks in tasks 2.4 and 3.4.

## Open items

- Touch pinch, touch pan and pen drag are out of scope (design D4 and risks).
- **Manual checks still to run on real hardware:** these are listed on #621 and are not defects:
  - a real trackpad: the pinch speed, and a pinch straight after a page scroll;
  - Safari's gesture events;
  - macOS overlay scrollbars;
  - pen input.
- **Trade-offs raised with Mitch on #621:**

  - a vertical trackpad swipe over a zoomed preview zooms it;
  - a slow mouse wheel (notches more than 200 ms apart) scrolling up past the viewer at Fit zooms it in.

  Both are accepted in the design's risks; the gap is `GESTURE_GAP_MS`.
- **Accepted risk:** the gesture gap is measured on two clocks (design risks).
