# Implementation notes

Planned; no implementation PR has merged yet.

## Changes to the plan

None.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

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

## Open items

- Touch pinch, touch pan and pen drag are out of scope (design D4 and risks).
