# Implementation notes

The plan merged in #676 and PR-A in #731. PR-Z synced the specs and archived the change.

## Changes to the plan

- **The controller is its own module.** `PanZoomStage` renders the library and the stage; the wheel rule, the Safari pinch, settling, the buttons, the keys and the cursor live in `media/pan-zoom-controller.ts`, a plain object the component creates once and reads its props through. That keeps the component small and lets every listener read the latest props without rebinding.
- **RED by mutation.** Tasks 2.1, 3.1, 4.1 and 5.1 ask to see the tests fail first. The stage tests were written alongside the controller, so their failure was shown afterwards instead: each guard was removed in turn and a named test failed (the latest-input check, the reset pair, the pending wheel target, the holder's unbind). The viewer and dialog tests did fail first: 18 failed after the wiring and before they were rewritten.
- **Content before measurement.** `PanZoomStage` shows its children unwrapped until it has a content box, so a stage not laid out yet (a hidden panel, jsdom) still shows its picture. A browser measures before paint, so nothing flashes.
- **Evidence on the PR is the film, not captures.** Task 6.3 asked for captures from the acceptance matrix. Its screenshots are cropped to single elements, mostly a checkerboard, and show little without the page around them, so the PR carries the demo recording of the same surfaces and states the matrix's results under Verification.

## Unexpected challenges

- **The library's `onZoomStop` comes on a timer.** `runZoomAnimation` (`dist/index.esm.js` 1107–1124) fires `onZoomStop` once the animation time has passed, even when a newer call cancelled the animation, and a reset already at the start resolves with no events (1290–1297). The stub first fired it at the final frame, which left an input open forever after a cancelled Fit. The stub now follows the source, and the seeded test found it (seed 20261222).

- **An input outlived by a newer one.** The seeded test found that a ctrl+wheel gesture that carries on after a button press or a content change, and a library pinch or double-click that carries on past a cut-short touch, applied zoom that never settled (seeds 20261228, then again in the double-click case). The rule they share: an input that moves the picture after a newer one started becomes the latest again. The wheel and Safari paths take it on each zoom event; the library's pinch and double-click take it on each frame that changes the scale while none of our own animations is running. Hand-written regressions cover each case.

- **Found by the browser matrix, all fixed in PR-A with regression tests:**
  - **Quick button presses didn't add up.** Each press stepped from the shown zoom, so + pressed twice within the 200 ms ease reached 150 %, not 200 %. A press during an eased step now steps on from that step's target.
  - **The library's own placement was missed.** It places a named initial position (a document's top) by setting its state and calling `applyTransformation`, which notifies `instance.onTransform` subscribers but not the `onTransform` prop (`dist/index.esm.js` 3264–3298). Fit then stayed enabled at a document's start. The stage now subscribes through `instance.onTransform` and reads the state when it subscribes.
  - **A touch double-tap stopped at 101.6 %.** The library starts its double-tap zoom on the second `touchstart`; the browser's emulated `mousedown` for that tap then reaches the library's mouse handler, which cancels the animation. The stage now prevents a `touchend`'s default, so no emulated mouse events follow a tap. Nothing inside either stage needs a click.
  - **A pinch that began as a one-finger pan left the closed hand on.** The library's `handlePinchStart` ends the pan without its `onPanningStop`. The controller now ends the pan when a pinch starts.

## Decisions made during implementation

- **Browser acceptance method.** A Playwright script outside the repository drives the fixture pages (`evidence-viewer.html` for Review › Lots and the Images viewer, `processing.html` for the question dialog) on the Vite dev server, with the preview and figure routes answered by sized SVGs, and the full page delayed or failed where a case needs it. Chrome gets CDP touch; WebKit gets synthetic Safari gesture events with trusted ctrl-wheel twins. Final runs: Chrome 27/27, WebKit 24/24 three times in a row. Two WebKit checks were flaky on input timing (a keyboard scroll started after the 250 ms wait, and a ctrl-wheel notch 16 ms after the last was dropped); longer waits in the script fixed both, with no code change.

- **Zoom state lives as long as the stage's mount.** The viewer and the dialog keep their shown and settled zoom in `useKeyedState`, keyed by what remounts the stage (the viewer's page, retry and rail placement; the dialog's picture). A new key starts at Fit and drops the old value, so a page or picture shown again starts at Fit too, as its remounted stage does. The guidelines' first choice, a `key` on the component that owns the state, would split the viewer: its zoom state also feeds the image request and the toolbar.

- **Failed upgrades.** The viewer records the request level of the last source that loaded for the page and retry; an error after it caps the request there for that page and retry (D6).

- **Bundle size.** The production build's JavaScript is 846,871 bytes gzipped against `main`'s 830,307 (+16.6 kB), and 2,872,374 raw against 2,820,036 (+52.3 kB): the library, less the deleted gesture hook.

## Review loop

- **Scope:** the plan's artifacts and the BI-057 index entry.

- **Bar for a blocking finding:**
  - an incorrect claim about the current code or the library's 4.4.0 source;
  - a requirement or scenario that is wrong, untestable or contradicts the design;
  - a decision that would cause a defect an operator reaches in normal use;
  - a missing surface;
  - a planning rule broken.

- **2026-12-11T15:35+11:00, adversarial pass before plan round 1.** Each claim was checked against the 4.4.0 source.
  - **Wheel easing:** the library sets the scale per wheel event (`handleWheelZoom` calls `setState`) and animates only its imperative calls and double-click. The "Zoom eases" scenario and the requirement no longer claim a ctrl+scroll eases; a pinch follows the gesture through `smooth`.
  - **Double-click step:** how `doubleClick.step` maps to a scale is unverified, so proof-of-fit item 1.2.8 checks it, with a fallback in D5.
  - **Drag across a page change:** the library follows a drag with window `mousemove`, so a reset alone could carry a drag onto the next page. A `contentKey` change remounts the wrapper (D1, the state table, proof-of-fit item 1.2.9).
  - **Confirmed:**
    - a capture listener on the stage's outer element that stops propagation keeps events from the wrapper's own listeners;
    - with `wheelDisabled`, a plain wheel fails `isWheelAllowed` and goes to `onWheelPanning`;
    - both handlers call `preventDefault`, so an edge mid-gesture never scrolls the page;
    - `sizes` describes the requested display width regardless of the transformed layout width;
    - the dialog's arrow keys at Fit don't reach the library while its keyboard is off.

- **2026-12-11T15:44+11:00, plan review round 1 (2c6d5a2c, Codex GPT-6.2-Sol):** twelve blocking findings, all fixed.
  - **One class, eight findings: the boundary with the library.** The plan trusted library options to meet app contracts without checking each one against the source. The eight findings were wheel ownership, wrapper sizing, scale overshoot, touch lifecycle, mouse press and clicks, keyboard, Safari twins, and claims the source already settles. The shared rule is that every input with an exact app contract is owned by our adapter, and the library is used only for what it does to that contract. The design now has a table of library behaviours with source lines. It owns, through thin adapters:
    - **Wheel:** every wheel event, observed before any stop and always prevented when the preview owns it. Ctrl-wheel zoom is normalised by `deltaMode`.
    - **Touch:** ownership is decided on the first move, and `touchcancel` is handled.
    - **Double-click and double-tap:** both are ours.
    - **Keys and tab stop:** both are ours.
    - **Clicks:** click suppression after a drag, anywhere on the page.
    - **Safari:** the pinch, with twin suppression.
    - **Sizes and scale:** the wrapper is sized to the stage, overshoot is off, and targets are bounded.
  - **Lifecycle class: zoom settling and image swaps.** A zoom now settles from an explicit lifecycle, not from a quiet period. The sharper image commits only for its own request generation, using the exact decoded URL.
  - **Whole photo:** it keeps the zoom, as it does today. It is no longer a remount, and it has a scenario.
  - **Delivery:** task 1's prototype is throwaway and its results land in PR-A. Task 8 has a sync stop gate. BI-057's statuses have owners. `PanZoomStage` moves to `components/ui/`. The tasks are split so each adapter has its own task.
  - **Specs:**
    - the tall-document scenario is split into separate gestures;
    - new scenarios: Whole photo, a release over a control, keys with nowhere to move;
    - the double-tap and swipe rules are stated;
    - the image request example now changes source (250 %, full resolution).

- **2026-12-11T15:44+11:00, pre-review checks for plan round 2.**
  - **Impact check:**
    - searched the change for `releaseAtBounds`, `doubleClick`, `keyboard`, `useSettledZoom`, `media/PanZoomStage`, `eased`, `Safari` and `remount`. The proposal, design, tasks and spec now agree: the library's double-click and keyboard are off, `releaseAtBounds` is unused, `useSettledZoom` is deleted, the component is in `components/ui/`, a ctrl-wheel isn't eased, Safari is kept, and Whole photo doesn't remount;
    - a script checked every acceptance scenario name in tasks.md against the deltas.
  - **Adversarial pass:** each new adapter was checked against the source lines in design's table.
    - A capture listener on the stage, which is the wrapper's parent, runs before the wrapper's own listeners.
    - Stopping propagation also hides the event from the window tracker's bubble listener, which is why D2 tracks first.
    - `setTransform` doesn't clamp, so D4 bounds it.
    - The library's touch double-tap can't be switched off separately from mouse double-click, so both are off and both are ours.
    - Its `mousedown` `preventDefault` blocks focus, so a still press focuses the stage explicitly.

- **2026-12-11T15:48+11:00, plan review round 2 (28d232c5, Codex GPT-6.2-Sol):** eleven blocking findings.
  - **The loop is not converging.** Most findings repeat round 1's classes: the wheel and touch boundaries, the zoom and image lifecycles, and unchecked library assumptions. Round 1 moved these problems into adapters without closing their event sequences.
    - **Wheel and touch:** the event target against the pointer's position; cancelability after a modifier change; a library pan started before the touch adapter decides.
    - **Lifecycles:** animation promises resolve on cancel as well as on completion; zero-duration transforms don't cancel a running animation; the first responsive source isn't pinned.
    - **Library assumptions:** the Shift rule; a citation for centring.
    - **Also:** click suppression arming with no click; Safari's boundaries; scenarios without known starting positions; a proof of fit that doesn't test what it gates.
  - **Shared cause:** the plan specifies exact contracts at every boundary with the library, from a reading of its source, when many of the questions are only settled by trusted input in a real browser.
  - **Decision (Mitch, 2026-12-11):** prototype first, then trim.

    1. Run the proof of fit now, with trusted input in Chrome and WebKit, and record an observed event table.
    2. Rewrite the design from that evidence.
    3. Use the library's own double-click and double-tap, touch handling, click suppression and keyboard where they are good enough.
    4. Keep as our own code only the wheel rule (pan against page against zoom) and the sharper-image swap.

    The specs will describe the library's behaviour rather than exact thresholds. The round 2 findings are reassessed against the trimmed design, not patched one at a time.

- **2026-12-11T15:58+11:00, proof of fit (task 1) and the trimmed plan.**
  - **Method:**
    - a throwaway page on a local scratch branch: a bare `TransformWrapper` sized as design D1 says, with a capture-phase wheel listener in front and a log of the library's callbacks;
    - Playwright scripts outside the repository, sending trusted wheel, mouse, keyboard and CDP touch input in headless Chrome, and wheel, mouse and keyboard input in Playwright's WebKit;
    - images served from the fixtures folder. The Vite config has `publicDir: false`, so a first run's images were HTML fallbacks. Only the image-swap check depended on them, and it was rerun.
  - **Results:** design's O1–O16. The ones that changed the plan:
    - the library's ctrl-wheel zoom is too coarse (O5);
    - its keyboard consumes arrows at Fit (O12);
    - an instant `setTransform` loses to a running animation, but a 1 ms one cancels it (O9, O10);
    - `releaseAtBounds` hands a Fit touch to the page (O13);
    - the browser swaps a sharper image without a blank frame (O15);
    - after a drag released outside the stage, the click lands on a common ancestor (O8).
  - **Trim:** dropped from the design:

    - the touch, double-click and double-tap, and click-suppression adapters;
    - the window holder for panning;
    - `useLoadedSource`.

    The keys stay ours, a departure from the trim Mitch chose, because O12 shows the library's keys would break the dialog's picture navigation.
  - **Round 2 findings, reassessed against the trimmed design:**
    - **1 (target against pointer):** an event now belongs to the element it targets (O6). Only ctrl-wheel has a window holder.
    - **2 (non-cancelable):** such events are `native`; a pinch right after a page scroll is a manual check.
    - **3 (touch lifecycle):** touch is the library's; its pan start and stop came in pairs (O13).
    - **4 (promises):** zoom sequence numbers; 1 ms transforms cancel animations; an interrupted zoom settles where it stopped (O10, O11).
    - **5 (click suppressor):** removed (O8).
    - **6 (Safari):** kept small, with the real order a manual check.
    - **7 (keys and Fit):** the dialog's rules are stated per case; Fit returns to the starting placement.
    - **8 (citations):** replaced by observations.
    - **9 (document scenario):** given explicit positions.
    - **10 (first responsive image):** no preloader (O15).
    - **11 (proof of fit):** done, with the image swap checked.

- **2026-12-11T15:58+11:00, pre-review checks for plan round 3.**
  - **Impact check:** searched the change for `useLoadedSource`, `preload`, `adapter`, `double-tap`, `click suppress`, `5 px`, `holder`, `releaseAtBounds`, `keyboard` and `D8`/`D9`/`D10`. Proposal, design, tasks and specs now agree with D1–D7: no preloader, the library's touch, double-click and click suppression, a holder only for ctrl-wheel, and our keys.
  - **Adversarial pass:**
    - **Wheel pan during a mouse drag:** the library rejects it (`isWheelPanningAllowed`), so D2's `pan` owner prevents the default itself and the page doesn't scroll.
    - **Settling across the library's double-click and our step:** sequence numbers order them. `onZoomStop` is timer-based (O16), so a superseded double-click doesn't settle.
    - **Whole photo changing the content size:** the library re-aligns on resize, without a remount.
    - **Dialog arrows above Fit with no room:** D5 says nothing happens, matching today's dialog.

- **2026-12-11T16:05+11:00, plan review round 3 (ba2b3a59, Codex GPT-6.2-Sol):** twelve blocking findings, again mostly in the classes of rounds 1 and 2.
  - **Decision (Mitch, 2026-12-11): fix, then build.** The concrete defects are fixed in the plan. The remaining event-order questions become required tests in PR-A and rows of a production acceptance matrix run in headless Chrome and WebKit. Codex then reviews the real code. There is no plan round 4.
  - **Fixed in the plan:**
    - the grab and grabbing cursor (8);
    - a failed upgrade keeping the last loaded image (9);
    - the fit area growing by the old scrollbar gutter, stated as intended (11);
    - Fit available whenever the picture isn't at its start (10);
    - pending zoom composed between frames (3);
    - `touchcancel` delivering a `touchend` to the library (6);
    - `lint:unused` replacing `test:unused`, and the delivery rationale (12);
    - the O12 and O16 citations, and D5 in the proposal (5, 12);
    - the dialog's arrows and tab stop following the shown zoom (10);
    - settling once per input across the library's reset pair and after the final frame, and the unmount path (5);
    - the window gesture tracker moved to the capture phase, with page gestures entering the stage staying the page's (1);
    - Safari twins in both orders and outside the stage (4);
    - the touch handoff stated as the first move's direction (6);
    - known starting geometry for the directional scenarios (11).
  - **Moved to PR-A's tests and acceptance matrix:**
    - the exact `previewImage` ↔ `fullPreview` transition (9);
    - swipe followed quickly by a touch (7);
    - Safari orders (4);
    - wheel continuation and re-entry (1).
  - **Accepted:** an uncancelable first ctrl-wheel after a page scroll goes to the browser (2). It's a manual check, with the risk stated in design.

### PR-A review loop

- **Scope:** PR-A's change on `feat/zoom-previews-with-pan-zoom-library`: `PanZoomStage` and its controller (D1–D5: the library's settings, the wheel rule and its gesture tracker and holder, ctrl+wheel and Safari pinch zoom, settling, the buttons and keys, the cursor), the viewer's wiring (D6: the shown and settled zoom, the sharper image and the failed upgrade, Fit after a pan), the dialog's wiring (keys, tab stop, Whole photo), the removed modules, the library stub and the docs.

- **Non-goals:** behaviour only real hardware shows (trackpads, Safari's real pinch, phones, pens; listed for manual checks in the PR); the library's own internals beyond what the code relies on; #615's remount on a rail move; #700.

- **Bar for a blocking finding:** a defect an operator reaches in normal use of the evidence viewer or the question dialog: a wrong zoom shown, announced or requested; a gesture, cursor or input left stuck; the page scrolled or zoomed when the picture should move, or the reverse; keyboard or focus behaviour that breaks D5; or a stub or test that models a library behaviour the 4.4.0 source doesn't have. The fixture page and the stub's own ergonomics warrant less.

- **2026-12-11T17:00+11:00, pre-review impact check (fixes since the first commit):**
  - *Quick presses step on from the step's target.* `stepTarget` is set in `step`, cleared when its promise resolves, and ignored once a newer input starts (it holds the input's sequence number). Readers: `step` only. Fit, the wheel, Safari and the library's inputs all bump the sequence, so none steps from a stale target.
  - *Transforms through `instance.onTransform`.* The only reader is the controller's `onTransform`, which reports the shown zoom, the start flag and the cursor. The prop was removed so no transform is reported twice. The subscription is made per wrapper mount (`contentKey`, and content becoming known) and reads the state at once.
  - *`touchend` prevented.* Searched both stages for click targets (`grep -n "onClick\|<button\|<a " QuestionFigureDialog.tsx FigurePicture.tsx FigureWholePage.tsx EvidenceViewer.tsx`): the picture, Whole photo's box and the viewer's image have none; the navigation, toolbar and badge sit outside the stage. A tap no longer focuses the stage, which only the keyboard needs.
  - *A pinch ends the pan's hand.* `dragging` is set by the library's pan start and cleared by its pan stop, a pinch start, a `touchcancel`'s `touchend`, and `reset`.
  - *The viewer's zoom keyed by rail placement* (found in the adversarial pass below). Readers of the zoom state: the label, the buttons, the request and the announcement, all through the derived `zoom`. The loaded level stays keyed by page and retry, since the remounted image is the same source.

- **2026-12-11T17:00+11:00, adversarial pass before round 1.** Tried each part against the event orders and layouts it accepts:
  - content changes mid-gesture, mid-step and mid-settle (the sequence bump retires every open input; the seeded test covers it);
  - unmount mid-gesture (the holder unbinds, pending frames and timers clear, no settle);
  - the snap after a settle running as our own animation, so the library's claim rule ignores its frames;
  - a `touchend` after a page scroll handed off by `releaseAtBounds` (not cancelable, so untouched);
  - the failed-upgrade cap across zooming down and up again, and an upgrade that never loads because the browser already has a large enough candidate (the cap stays at the lower level that did load);
  - the dialog's arrows with room, without room, at Fit, and from the toolbar;
  - **found:** a resize that moves the viewer's rail remounts the stage at Fit (TODO(#615)), but the viewer's zoom state, keyed by page and retry, kept showing, announcing and requesting the old zoom. Fixed by keying it by rail placement too, with a regression test.

- **2026-12-11T17:16+11:00, PR-A review round 1 (28112f0e, Codex GPT-6.2-Sol):** six blocking findings and one non-blocking; all fixed with regression tests that fail without the fix.
  1. **A page or picture shown again brought back its old zoom.** Zoom A, show B without zooming it, go back to A: the stage remounted at Fit, but the stored record still matched A's key, so the label, announcement, request (viewer) and tab stop and arrows (dialog) said 200 %. *Same class as the rail-placement finding in the adversarial pass:* the zoom state outlived the stage mount it describes. Fixed by design rather than per case: `useKeyedState` keeps only the current key's value (Decisions).
  2. **A notch between a frame's zoom and the library applying it was lost.** `setTransform` applies on a later animation frame (`handleSetupAnimation`, 123–162), so the next notch composed from the old scale. The controller now builds on the submitted target until the library applies it or drops it (state table: submitted zoom target).
  3. **A ctrl+scroll that strays off the stage and back settled twice.** Off-stage events kept the holder but not the settle timer. They now put off the settle too, so the gesture settles once after its last event.
  4. **A plain wheel pan left the closed hand on.** The library fires `onPanningStart` for each wheel pan, but its stop waits on the wheel zoom's `previousWheelEvent`, which never comes with the wheel zoom off (2177–2182, 2338–2377). The controller ignores a pan start whose event is a wheel.
  5. **Up or Down at an edge above Fit scrolled the dialog.** The spec says the dialog's arrows do nothing above Fit; only Left and Right were consumed. All four now are, when the stage is focused and zoomed.
  6. **The stub fired stops for gestures that weren't under way.** The library's `onPanningStop` fires only while `isPanning` (2913–2928). The stub now tracks the pan and pinch it fired and drops a stop with nothing under way, and models the wheel pan's start without a stop.
  7. *(Non-blocking)* The accumulation test computed its expectation with the code under test. It now checks hand-worked numbers.
  - **Also found while fixing, by adding the off-stage ctrl+wheel to the seeded generator** (seeds 20261309, 20261400 at 300 steps): a double-click begun inside Fit's zoom pair was folded into Fit's input, which Fit's timed stop then settled mid-double-click; the double-click's own stop then found no input, so its final zoom never settled. The controller now counts the library's open zoom pairs (each start gets exactly one stop: 1107–1124, 2458–2467) and ends the input when the last closes. Hand-written regression added.
  - **The rule behind 2, 3 and the pair count:** an input's lifetime is the gesture's, not one callback's. Each now follows the gesture to its true end (the library's application, the last event wherever it lands, the last open pair), and the seeded test generates each of those events.

- **2026-12-11T17:16+11:00, pre-review impact check for round 2:**
  - *`useKeyedState`.* Readers: the viewer's label, buttons, announcement and request, and the dialog's label, buttons, announcement, tab stop and arrows, all through the returned value. Writers: `showZoom` and `settleZoom`, whose updates are dropped when the key has moved on. The loaded level stays keyed by page and retry (`grep -n "loaded" EvidenceViewer.tsx`): it describes the source, not the stage.
  - *Submitted target.* Set in the frame callback; cleared by its promise and by every `discardPending` call (`grep -n "discardPending()" pan-zoom-controller.ts`: step, Fit, key pan, reset, unbind), each of which starts or ends something that supersedes it. Read only by `composeZoom`, which Safari's pinch also uses.
  - *Off-stage settle.* Only a `zoom` gesture's off-stage event puts the settle off; Safari's holder path doesn't.
  - *Wheel pan start.* `dragging` is set only by a non-wheel pan start (`grep -n "dragging = "`: the pan start, its stop, a pinch start, reset).
  - *Pair count.* Set by `onZoomStart`, cleared by `onZoomStop` and reset; a new pair re-claims the latest input.
  - *Dialog arrows.* Consumed only when not already handled, the stage is the target and the picture is zoomed; Left and Right at Fit still change picture.
  - Seed search after the fixes: 300 seeds × 300 steps pass with the off-stage event in the generator.

- **2026-12-11T17:39+11:00, PR-A review round 2 (0c48bd21, Codex GPT-6.2-Sol):** five blocking findings and one non-blocking.
  - **The loop wasn't converging on settling.** Findings 1–3 were again cases of when a zoom settles, the class round 1's findings 1–3 and the pair count were in:
    1. a ctrl+scroll begun during a double-click's ease lost its settle to the double-click's frames and stop;
    2. a sideways ctrl+wheel notch on the stage kept the gesture but not its settle, so it settled mid-gesture;
    3. Safari's trailing twin was suppressed on the stage but not off it (one predicate in two forms).
  - **Shared cause:** settle ownership was spread over six fields (the library's, the pinch's, the wheel's and Safari's inputs, the step's target, Fit's input), joined by `latest()` re-claims, and each case slipped between two of them.
  - **Decision: change the design so the class can't occur** (the rules' second option, taken without waiting, under Mitch's standing go-ahead). D3 is now one rule: every zoom activity begins and ends exactly once, and the zoom settles when the last one ends and the library's animation has finished. The activities are listed in D3's table. Overlapping inputs settle once, at the end of the last. The sequence numbers, `latest()` and the per-source inputs are gone.
  - **The rule is tested directly.** The seeded test now checks after every step that nothing settles while a double-click, a pinch or a Safari pinch is under way, and generates the double-click's frames, so a library frame can land between our wheel event and our frame. 300 seeds × 300 steps pass. Against round 1's controller, 60 of the 300 seeds fail.
  - **Also fixed:** finding 3 with one `isSafariTwin` predicate for both handlers. Finding 4: the stub's reset now returns early only from the raw initial state (scale 1 at (0, 0)), as `createState` and 1290–1297 do, so Fit on a centred picture runs the library's pair. Finding 5: the stub's wheel pan is refused during a drag (`isWheelPanningAllowed`, 2072–2097) and starts nothing without a delta (2828–2835). Finding 6: D3, D4, the state table and the architecture note now describe the activity rule and the quick-press target.
  - **Regressions:** each of findings 1–3 has a hand-written test that fails on round 1's controller. Findings 4 and 5 have tests that pin the stub's library behaviour.
  - **Browser matrix on 0c48bd21:** Chrome 27/27. WebKit failed two checks. The Safari wheel-first check read the twin's zoom 30 ms after the event, before the library applied it two frames later; the final zoom was right (1.0757 × 1.2 = 1.2908), and the read now waits 80 ms. ArrowDown at Fit didn't scroll the page while the pointer rested on the picture. The same happens on 28112f0e and on `main`, so it predates this change: filed as #708, and the check moves the pointer away first.

- **2026-12-11T17:39+11:00, pre-review impact check for round 3:**
  - *Activities.* Every `begin()` has its end on every path (`grep -n "begin()" pan-zoom-controller.ts`):
    - the wheel gesture ends on its timer;
    - the frame zoom ends on the `setTransform` promise, or when discarded;
    - Safari ends on `gestureend`, a new `gesturestart`, or disabling;
    - the pinch ends on `onPinchStop` or a touch cancel;
    - each library pair ends on its stop;
    - a step and Fit end on their promises;
    - the unheard library zoom ends on the next frame.
    - The remount and unbind end them all without settling (`forgetActivities`), and `generation` makes their later ends no-ops.
  - *Readers of the settle:* the viewer's request and announcement and the dialog's announcement, through `onSettle`, unchanged.
  - *The step's target* is valid only while no activity has begun since it (`begun`), replacing the sequence check.
  - *The unheard-zoom activity* begins only when no activity and none of our own animations is under way, so our snap after a settle doesn't settle again.
  - *Searches:* `grep -n "sequence\|latest(\|startZoom\|endZoom"` finds nothing left in the controller; the docs were searched for "latest input" and "sequence" (design, tasks, ARCHITECTURE).

- **2026-12-11T17:52+11:00, PR-A review round 3 (a406fb13, Codex GPT-6.2-Sol):** four blocking findings and two non-blocking. Codex confirmed the round-2 stub fixes against 4.4.0 and found no case in which the activity rule itself fails; the findings were at the library's boundary and in the snap.
  1. **A step whose animation a drag's release dropped never ended.** `handlePanningEnd` sets `animation = null` without settling the promise (807–848), so the step's activity stayed open. Our animations now end on their promise or on the first frame the library has no animation (`untilIdle`).
  2. **The snap was published before it ran.** A press before its frame left the picture above Fit while the settled zoom said Fit. The snap is now an activity of its own, and the settle is published after it: the end it reached, or the scale an interruption left.
  3. **A window blur mid-drag left the closed hand on.** The library's blur handler ends the pan without `onPanningStop` (3110–3118). The hand now reads the library's `isPanning` (derived, not stored), and a window blur reads it again on the next frame.
  4. **The stub's wheel pan didn't cancel the running animation**, as every accepted moving wheel pan does (2338–2353, 2835). It does now, and a pan start cancels it and a drag's release drops it, as the library does.
  5. *(Non-blocking, fixed)* A ctrl+scroll carried across new content could zoom or settle the new picture. New content now marks the gesture spent: its events are still kept from the page but applied to nothing.
  6. *(Non-blocking, fixed)* The plan named the settled zoom as the dialog's tab-stop source; it is the shown zoom.
  - **Shared rule for 1, 3 and round 1's finding 4:** the library sometimes ends something (a pan, an animation) without its usual end signal. State that mirrors the library is now read from it where it can end silently (`isPanning`, `instance.animation`), rather than paired from callbacks or promises.
  - **Seeded test:** a window blur joins the generated events. The snapped-settle invariant becomes "every settle equals the scale the library had applied when it was published", the property Codex asked for, and nothing settles mid-input. 300 seeds × 300 steps pass. Each of 1, 2, 3 and 5 has a hand-written test that fails on a406fb13's controller.

- **2026-12-11T17:52+11:00, pre-review impact check for round 4:**
  - *`untilIdle`* wraps every animation of ours through `own()`: the frame zoom, steps, key pans, Fit and the snap (`grep -n "own(\|apply(" pan-zoom-controller.ts`). Its readers are those callers' ends and `ownAnimations`, which can no longer stay raised by a dropped animation.
  - *The hand* is derived. `dragging` is gone (`grep -n dragging` finds only the `data-pan` value). Refreshed on transforms, the pan callbacks, a pinch start, a touch cancel and the frame after a blur; the blur listener is removed on unbind.
  - *The snap* begins an activity, so any input during it defers the settle. `snapping` is cleared by every other `begin()` and by `forgetActivities`, so a later quiet spell can snap again.
  - *A spent gesture.* Set only by `forgetActivities` while a gesture is owned. Cleared by the next gesture's first event, which chooses a new owner. Read by the stage and holder handlers, which prevent and drop its events.

- **2026-12-11T18:03+11:00, PR-A review round 4 (b8c57fa8, Codex GPT-6.2-Sol):** three blocking findings and two non-blocking.
  1. **Small ctrl-wheel deltas never moved the picture off Fit.** `wheelZoom` snapped every event, so a trackpad's one-pixel events each landed back on 100%. It now only clamps; the settle snaps (D3).
  2. **The stub dropped our animation on every drag release.** The library keeps it running when the release is within 5 px of the press (`handlePanningEnd`, 814–823), and a pinch start cancels it (2992–2994). The stub now does both. The drop regression moves the picture 20 px, and a still-press control checks that the step finishes.
  3. **The seeded double-click zoomed for a second double-click the library ignores** while the stop timer runs (2483–2491). The second one now does nothing.
  4. *(Non-blocking, fixed)* The idle wait gave up after 60 frames, about 500 ms at 120 Hz, against an 800 ms fling. It now waits for the library to have no animation. The library clears every one itself, so no cap is needed. A long-fling regression fails on b8c57fa8.
  5. *(Non-blocking, fixed)* The index said In progress, and the D3 and holder rows omitted the silent drop, the snap and Safari's twins. The index now says In review, and D3 and the state table are updated.
  - **Class check.** 2 and 3 are the same class as rounds 2–3: a fake library behaving unlike the real one. The stub's header cites 4.4.0 for each behaviour it models. In this round, each behaviour the stub gained was checked against the cited lines before its test was written.

- **2026-12-11T18:03+11:00, pre-review impact check for round 5:**
  - *`wheelZoom`* has one caller: `composeZoom`'s wheel path (`grep -rn "wheelZoom(" frontend/src`). Its result is applied mid-gesture and never published unsettled, since only `settleNow` publishes.
  - *The stub's release and pinch start* change what every test that pans during an animation sees (`grep -n "onPanningStop\|onPinchStart" PanZoomStage.test.tsx`). The full file and 300 seeds × 300 steps pass.
  - *The uncapped idle wait.* It is read only by `settleWhenIdle`. Cancelled by any `begin()`, `forgetActivities` and unbind. The library clears `animation` at each animation's end, on cancel and on a drag's release (807–848, 1107–1124).

- **2026-12-11T18:25+11:00, PR-A review round 5 (736d53fc, Codex GPT-6.2-Sol):** two blocking findings and two non-blocking.
  1. **A ctrl+scroll during a drag left the drag on its old anchor**, so the picture snapped back on the next move. The library re-anchors only for its own wheel zoom (2297–2304), and the bounds it would also need are internal. Decision: while a drag is under way, our transforms (wheel and Safari zoom, steps, Fit, arrow keys) move nothing, and a frame zoom a drag start overtakes is dropped (D2). Holding the button while zooming or pressing keys is rare; the next press works.
  2. **The stub left an animation running after a still release outside the bounds**, where the library aligns (821).
  3. *(Non-blocking, fixed)* A `0` pressed before a `+` step's first frame, on a stage whose start is the library's raw (1, 0, 0), left the step running, since `resetTransform` returns early there (1293–1297). Fit now stays put with an instant `setTransform`, which stops the step.
  4. *(Non-blocking, fixed)* D3's table now gives the frame zoom's idle fallback, and counts the library's zoom pairs, since a stop needn't close its own start.

- **Not converging: stub fidelity.** Rounds 2–5 each found one more way the stub differed from 4.4.0. Following the rule for a repeating class, a read-only audit compared every branch the controller can reach with the library, rather than waiting for the next round. Its shared cause: the stub had no bounds and no in-between frames. The stub now:

  - bounds positions as the library does, and steps an animation through frames (`frame`), so a cut-short animation can leave the picture out of bounds;
  - aligns to the bounds after a release, a pinch stop and the 100 ms wheel-pan timer;
  - clamps the reset target;
  - keeps a dropped animation's promise until the next cancel;
  - resolves `setTransform` at once while disabled;
  - double-clicks with the library's timer, inner reset pair and own animation.

  The seeded generator uses the stub's double-click and part-way frames, and drags stay in bounds. Every stub citation was checked; the audit corrected four.

- **Found by the audit and fixed:**
  - **A document page shorter than the stage started at its top.** The library re-centres it on its first alignment and Fit goes to the centre, so the viewer wrongly said it wasn't at its start. `alignTop` now applies only to a page that scrolls, and `startPlacement` top-aligns only content taller than the stage.
  - **Keys and buttons during a drag** had the same stale-anchor problem as finding 1, and now follow the same rule.

- **Recorded, not changed:**
  - The library's own fling after a release and its resize handling aren't modelled. The controller reads `instance.animation` and `current()` for both, and the fling is driven by the test.
  - The 300-seed search also passes on 736d53fc's controller, since these defects don't break the settle invariants. Each has a hand-written regression that fails on 736d53fc.

- **2026-12-11T18:25+11:00, pre-review impact check for round 6:**
  - *`dragging()`* reads `instance.isPanning`. Callers: `composeZoom`, `flushPending`, `step`, `fit`, `panByKey` and the hand (`grep -n "dragging()" pan-zoom-controller.ts`). A wheel gesture still opens its activity during a drag, so it settles once, at the applied scale. The library clears `isPanning` on release, pinch start and blur.
  - *`fit` from the raw start* uses `setTransform`, which fires no zoom pair; its activity ends on its promise.
  - *`startPlacement`* has one production caller, the controller's `atStart` report. EvidenceViewer's `alignTop` now follows `fit.scrolls`. The library reads `initialPositionY` from its current setup whenever it applies the initial layout, including once a hidden viewer is measured (3225–3247, 2771–2788).
  - *The stub's alignment* can now move the picture after any release, pinch stop or wheel pan. Every stub test file passes: PanZoomStage, EvidenceViewer and QuestionFigures.

- **2026-12-11T18:40+11:00, PR-A review round 6 (8c646f68, Codex GPT-6.2-Sol):** three blocking findings and one non-blocking.
  1. **The end snap could run during a drag**, moving the picture under the drag's anchor. This is round 5's D2 rule, missed in one more place. A snap due during a drag now waits for the drag to end: `onPanningStop`, the frame after a window blur, or a touch cancel. A pinch start instead begins an activity whose end settles.
  2. **The library's wheel-pan alignment could pull back a ctrl+scroll made within 100 ms of a scroll pan**, aligning against the bounds cached at the pan's scale. Each transform of ours now clears `instance.wheelAnimationTimer` (D2).
  3. **The stub's alignment ignored fractional offsets.** It now uses the library's strict out-of-bounds check, two-decimal rounding and exact no-op test, and caches the bounds where 4.4.0 recalculates them: init, a drag start, each pinch move, a double-click zoom and a fresh wheel sequence, never `setTransform`. This is the audit's class, missed in two details. Two snap tests had placed a pinch 0.06 px out of bounds, which the real library would align; they now place it in bounds.
  4. *(Non-blocking, fixed)* The index said a scroll hands over at the edge; it now says a new gesture does.
  - **Shared rule, now tested directly.** No transform of ours may reach the library while a drag is under way. It is an invariant of the seeded test: no call of ours during a generated drag. A third of generated pinches now stop just short of an end, where the settle snaps. On 8c646f68's controller, 6 of 300 seeds fail; on the fix, all pass. Each fix also has a hand-written regression that fails on 8c646f68.

- **2026-12-11T18:40+11:00, pre-review impact check for round 7:**
  - *`settleAfterDrag`*: set only in `settleNow` while dragging and a snap is due. Cleared by `begin()`, `forgetActivities` and `dragEnded`. Read by `dragEnded` (`onPanningStop`, the blur frame, touch cancel). A pan the library ends at a pinch start is covered by the pinch's activity.
  - *`retireWheelAlignment`* runs in `own()`, so for every animation of ours: frame zooms, steps, key pans, Fit, the snap and Fit's raw-start `setTransform` (`grep -n "own(" pan-zoom-controller.ts`). It clears only the wheel-pan alignment; the library's wheel zoom, which also uses the timer, is off.
  - *The stub's cached bounds* change when alignment fires. Every stub test file passes.

- **2026-12-11T18:55+11:00, PR-A review round 7 (1de05c50, Codex GPT-6.2-Sol):** three blocking findings and one out of scope.
  1. **A wheel pan's alignment could cut short a double-click back to Fit.** The library's reset doesn't store its bounds (1286). Round 6's handoff now also runs when the library's own zoom starts: `onZoomStart` retires the alignment.
  2. **The stub's wheel pan doesn't move the content** (the sixth stub-fidelity finding in a row).
  3. **After a move to a denser screen, a failed full page could leave the viewer on the failed source.** The cap kept the level but not the source, and the new density re-picked the full page. The viewer now keeps the decoded `currentSrc` and shows it alone (D6). An error of the kept source shows the placeholder, as main does for any error.
  4. *(Out of scope, fixed anyway, being two lines)* The holder could expire during a long Safari pinch. Its timer now re-arms while the pinch is open; `gestureend` restarts the trailing gap.

- **Decision: test the boundary against the real library.** Stub-fidelity findings came in rounds 2–7, and the audit after round 5 didn't end them. A spike showed that 4.4.0 runs in jsdom with stubbed layout sizes and fake timers that include `Date`. `PanZoomStage.library.test.tsx` now holds the boundary regressions and a seeded sequence test against the real library (design, test strategy).
  - Its 300-seed search passes on the fix. It fails 207 seeds on 736d53fc's controller and 274 on a406fb13's, so it would have found rounds 3–5's boundary defects.
  - Its hand-written regressions for round 6's ctrl+scroll after a scroll pan and round 7's double-click fail on 8c646f68 and 1de05c50 respectively.
  - The stub stays for the controller's own logic. Its header now says what it leaves out (a wheel pan's movement and propagation), and that the boundary is tested against the real library. frontend/TESTING.md lists both.

- **2026-12-11T18:55+11:00, pre-review impact check for round 8:**
  - *`retireWheelAlignment` in `onZoomStart`* runs for every library zoom pair: a double-click, its inner reset, and Fit's reset, whose `own()` also retires it. Clearing twice is harmless.
  - *The kept source.* `LoadedLevel.src` is set only by `handleLoad` and read only while `capped`. Cleared with the record on a new `contentKey` (a page or a retry). `handleError` now fails the page when the kept source fails.
  - *`expireHolder`* is the holder's timer callback; `release()` stays unconditional for unbind, which runs before `forgetActivities` clears `safari`.

- **2026-12-11T19:10+11:00, PR-A review round 8 (5e287ba4, Codex GPT-6.2-Sol):** one blocking finding, three non-blocking and one out of scope. Codex checked the real-library tier's setup and found no way it passes where a browser would fail, apart from finding 3.
  1. **A mouse drag along an edge could give up before the picture moved.** `releaseAtBounds` is one flag for mouse and touch, and a first move into a resting bound handed the mouse drag back to the page. The controller now turns it on for a touch and off for a mouse press, from capture-phase listeners that run before the library reads it (D1's table). A real-library regression drags along the top edge after a blocked first move.
  2. *(Non-blocking, fixed)* Removing the library without a key change, when the content loses its box, left its activities open. The stage now resets the controller when the library mounts again, as on a key change.
  3. *(Non-blocking, fixed)* The real-library test gave the content an untransformed rectangle and double-clicked with a bare `dblclick`. The content's rectangle now follows its transform, and a double-click is two presses and releases, then `dblclick`. A new regression checks an off-centre double-click keeps the point under the pointer.
  4. *(Non-blocking, fixed)* The stub's header said its wheel pan pans; it now says it counts as a pan without moving the content.
  5. *(Out of scope, fixed, being small)* A Safari pinch whose `gestureend` was lost to a window blur stayed open. A window blur now ends it as `gestureend` would. The stub's seeded generator models that.
  - **Browser matrix.** The failed-upgrade check asserted round 7's old rule (`srcset` kept). It now checks D6's: the exact decoded source, with no `srcset`. Chrome 27/27; WebKit 23/24, where the one failure is #708.

- **2026-12-11T19:10+11:00, pre-review impact check for round 9:**
  - *`releaseAtBounds`*: written only by the two press listeners, which are removed on unbind; read by the library's first move. A pen sends mouse events and so keeps the drag, like a mouse. The library rebuilds `setup` on each props update, but every press sets the flag again before it is read.
  - *Reset on remount*: the reset effect now also depends on `mounted`, so it runs when the content loses its box and when it gets one back. It already ran on every key change, and a reset with nothing under way is harmless.
  - *Blur ending a Safari pinch* goes through the same steps as `handleGestureEnd`, flush and end, except that it doesn't hold the trailing twin window, since no twins follow a blur.

- **2026-12-11T19:20+11:00, PR-A review round 9 (f982f83f, Codex GPT-6.2-Sol):** one blocking finding and two non-blocking. Codex found nothing new in the activity pairing on the normal desktop paths.
  1. **A render between a press and its first move undid the mouse-edge fix.** The library rebuilds its setup from props on each update (2612, 3378), putting `releaseAtBounds` back on, so a sharper image loading as the operator pressed could still end the drag. The controller now keeps the last press's kind and writes it after every render as well as at the press (D1's table; a "Press kind" state row). The real-library regression rerenders between the press and the first move.
  2. *(Non-blocking, fixed)* When the dialog's stage lost its box and got it back, the controller reset but the parent's zoom state did not, so the label could say 200% at Fit. Both surfaces now key their zoom state on whether the stage has a box as well. A dialog regression, using a small `ResizeObserver` of the test's own, resizes the stage to nothing and back.
  3. *(Non-blocking, fixed)* D3's Safari rows now name the blur end, which has no twin window.
  - **Same class as round 8's first finding:** state of ours written into the library's setup must outlast the library's own rebuilds. The search for other writes into `instance.setup`, `instance.props` or other library fields found `releaseAtBounds` (now re-applied after renders), `wheelAnimationTimer` (cleared, never set, so a rebuild can't restore it) and none else.
  - **Browser matrix (f982f83f plus these fixes):** Chrome 27/27; WebKit 23/24. The one failure is the key-scroll check (#708). Logging showed the ArrowDown reached the window unprevented, with focus on the stage, and the page scrolled in some WebKit runs and not in others. So the scroll is WebKit's own choice of scroller, not one our handlers block, and is left to #708's manual check in real Safari.

- **2026-12-11T19:20+11:00, pre-review impact check for round 10:**
  - *Press kind*: written by the two press listeners, read by `applyInputMode`, which runs at the press and after every commit of PanZoomStage. The library's own effect runs before ours in the same commit (child effects first), so ours writes last. The library also rebuilds setup in its init on a remount, and our effect runs after that commit too.
  - *Zoom-state keys*: the dialog's key now depends on `content`, so it is computed before the state; the viewer's on `fit` and `failed`, both defined before it. A failed preview now also resets the viewer's zoom state, which matches the stage, since the stage is disabled with no content then.

- **2026-12-11T19:31+11:00, PR-A review round 10 (d79c27ee, Codex GPT-6.2-Sol):** one blocking finding and two non-blocking. Codex confirmed round 9's press-kind fix matches the library's effect order, and found no D3 lifecycle defect.
  1. **A new wheel could be swallowed at the bottom of a picture of fractional height.** The library bounds the content by its integer `offsetHeight`; the controller used the fitted 333.4 px, saw 1.6 px of room the library couldn't pan, and kept new down-wheels from the page. `PanZoomStage` now rounds the box to whole pixels (`pixelBox`) for both the controller and the rendered content (D2, "One geometry"). The real-library test now measures the content from its style, with integer `offset*` sizes as a browser gives, and a regression at 500 × 333.4 checks a new wheel at the bottom reaches the page.
  2. *(Non-blocking, fixed)* The viewer's zoom-state key treated a zero-width box as present. Both parents now key on `pixelBox(content) !== null`, the same test the stage uses, and the viewer computes its stage content once. A viewer regression mirrors the dialog's.
  3. *(Non-blocking, fixed)* D3's frame-zoom row now names the ends before submission (a discard by Fit, a step, a key pan, new content or unbinding; a drag at the frame).
  - **Same class as round 9's second finding:** two places deciding the same fact (here the content's size; there whether the stage has a box) must use one helper. `pixelBox` is now the single source for both.

- **2026-12-11T19:31+11:00, pre-review impact check for round 11:**
  - *`pixelBox`*: read by PanZoomStage (once per render, for the controller's options, the remount effect's `mounted`, the rendered `contentStyle`) and by both parents' state keys. The searches `content\b` in `PanZoomStage.tsx` and `content=` in both parents found no other reader of the raw box. Rounding moves a fitted box by under half a pixel, so `startPlacement` and the bounds now agree with what the library places.
  - *The stub tier* passes whole-pixel boxes already, so its tests are unchanged.
  - *A test that zoomed with no layout*: one viewer test ran with jsdom's 0 × 0 stage and still zoomed, because a box with no area counted as present. It now stubs the stage's size as its neighbours do. The full suite found no other test relying on an empty box.

- **2026-12-11T19:48+11:00, PR-A review round 11 (b045f3ef, Codex GPT-6.2-Sol):** no blocking findings. Codex confirmed round 10's one geometry and found no path that publishes a settle while an activity is open.
  1. *(Non-blocking, fixed)* A capped load record outlived its page: back on page A before page B loaded, A still kept to the source that loaded. The viewer now keeps the record with `useKeyedState` on the page and retry, so a page shown again starts with none (D6's state row). A regression goes A → B → A and checks the sharper image is tried again.
  2. *(Non-blocking, not reachable, no change)* An idle watcher could outlive its library. On a remount the library's unmount cancels its animation and settles the dropped promise too (`handleCancelAnimation`, 110–121, from 2675), so the watcher ends through its promise before the next library's first frame. A test written for it passed before the fix as well. After a full unbind a queued poll can run once, finds no library, and ends into a past generation. The fix was reverted.

- **2026-12-11T19:48+11:00, pre-review impact check for round 12:** the load record's readers are the request (`requested`), `handleLoad`, `handleError` and the image's `src`. All now read the keyed value, so none sees another page's record; `handleLoad` no longer compares keys, since the hook drops a stale one.

- **2026-12-11T19:56+11:00, PR-A review round 12 (dee31185, Codex GPT-6.2-Sol):** no blocking findings, the second round in a row. Codex agreed with round 11's reasoning on the idle watcher.
  1. *(Non-blocking, fixed)* A ctrl+scroll the stage owned could reach the browser's zoom if the picture's first load failed mid-gesture: the disabled stage returned before the spent check. A continuation of an owned spent gesture is now handled first, and the later spent branch, which nothing could reach any more, is gone. A regression checks both the continuation (prevented) and a new gesture on the failed picture (the page's). The seeded generator gains "picture lost, ctrl-wheel, and back"; 300 seeds pass.

- **2026-12-11T19:56+11:00, impact check for this fix:** `wheelKind` is set to `spent` only by `forgetActivities`. It is read by `handleWheel` (now one branch) and by `handleOutsideWheel`, which already treated spent before any disabled check. A new gesture always picks a fresh owner, and a continuation the stage doesn't own returns before the owner branches, so no other path could see `spent`.

- **2026-12-11T20:08+11:00, PR-A review round 13 (ec52cf1d, Codex GPT-6.2-Sol):** no blocking findings, the third round in a row. Codex found no D3 lifetime defect.
  1. *(Non-blocking, fixed)* A spent ctrl+scroll could still zoom the browser once it left the stage: the in-stage spent branch didn't refresh the window holder, which lapsed 200 ms after the last live event while the gesture went on. The branch now refreshes it for a ctrl event, as the off-stage handler already did.
  2. *(Non-blocking, fixed)* D2's "Disabled" bullet and the failure-behaviour line said every event on a failed image is the page's; they now name the spent exception.
  - **Same class twice (rounds 12 and 13), so the rule is now tested directly.** The rule: while the stage owns a ctrl gesture, every later event of it is kept from the page, on the stage or off it, whether its content is live, replaced or failed, until the gesture ends. The seeded generator now models the window's gesture grouping (`sendWheel`) and checks the rule on every ctrl-wheel it sends, skipping only events near a Safari pinch, whose twins it doesn't follow. A new step, "ctrl-wheel across new content or a lost picture", sends a burst of continuations at random gaps on and off the stage. Before the fix, 156 of 300 seeds failed, each on round 13's sequence; after it, all 300 pass.
  - **Two generator faults found on the way, both fixed:**
    - `wait()` advanced the timers but not the events' time stamps, so time could pass for the holder and not for the gesture tracker. It now advances both.
    - `nextInt` took `state % max`, whose low bits repeat every few calls: no ctrl-wheel off the stage was ever sent. Both seeded tests now take the high bits.
  - The write gate's sequence test has the same low-bit draw: filed as #728 (Low), with `TODO(#728)` at the site.

- **2026-12-11T20:08+11:00, impact check for these fixes:** `hold()` is called by every owned ctrl event on the stage (live and now spent), by the off-stage handler and by the Safari events. Only `expireHolder` and `release` (unbind) clear it. A spent gesture's holder lapses 200 ms after its last event, as a live one's does. The generator changes alter every seed's sequence. Both tiers pass 300 seeds.

- **2026-12-11T20:15+11:00, PR-A review round 14 (d7577d96, Codex GPT-6.2-Sol):** no blocking findings, the fourth round in a row. Codex confirmed the spent branch now holds on and off the stage, and found no unmatched D3 activity or stale settle across reset or unbind. Its three non-blocking findings are about the seeded test's checks, not the controller: it checks only the owned side of D2's rule, sends no still wheel events, and accepts a missing settle. They are outside the bar and recorded as #730 (Low), with `TODO(#730)` at the generator, not fixed in the loop. **The loop ends here:** nothing new within the bar.

- **2026-12-11, PR-Z sync and archive:**
  - Tasks 1–6 were all checked; only task 7's boxes were open.
  - `pnpm openspec:overlap` reported no conflicts. Three active changes also touch `capture-media` (bi-022-agent-stage-inputs-outputs, bi-043-import-parity-with-cli, bi-028-push-agent-activity-live), but each changes different requirements, so the sync order doesn't matter.
  - The sync renamed `Zoomable previews zoom with the wheel` to `Zoomable previews zoom with a pinch, ctrl+scroll or a double-click`. It replaced that requirement and the three other `photo-framing` requirements, and `Media previews fit their surface` in `capture-media`. Each main block now matches its delta exactly, and the overlap check reports all 6 operations applied.
  - The change validates strictly. Strict validation of the main specs warns that the four synced zoom requirements in `photo-framing` run past 500 characters, which strict mode counts as failing. Twenty other main specs already fail strict validation on `main`, and CI doesn't run it. The requirement text is the reviewed plan's, so it is kept as it is.
  - Known issues: each open item below has an issue except pen input and the hardware checks, which are unverified cases rather than defects; the design files a failure found on hardware when one appears. This change fixed none.

## Open items

- \#700: Whole photo's "page preview isn't available" notice sits under the zoom toolbar. The same layout shows on `main`; found by the browser matrix and left for follow-up.
- \#708: in WebKit, the arrow keys on the focused viewer don't scroll the page while the pointer rests on the picture. The same on `main`; found by the browser matrix.
- Pen input follows the library's mouse handling; manual check only (design risks).
- \#730: PanZoomStage's seeded test checks only one side of the wheel-ownership rule and accepts a missing settle. Found in review round 14.
- \#728: the write gate's seeded sequence test draws from its generator's low bits. Found in review round 13; outside this change.
