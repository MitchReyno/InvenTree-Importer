# Capability delta

## RENAMED Requirements

- FROM: `### Requirement: Zoomable previews zoom with the wheel`
- TO: `### Requirement: Zoomable previews zoom with a pinch, ctrl+scroll or a double-click`

## MODIFIED Requirements

### Requirement: Zoomable previews zoom with a pinch, ctrl+scroll or a double-click

The evidence viewer and the question picture dialog SHALL zoom with a trackpad pinch, ctrl+scroll, a touch pinch or a double-click over their stage (the area the picture is shown in, including any margin around it, but not controls laid over it), within each preview's existing zoom range. Each zoom SHALL keep the point under the pointer or pinch in place where the picture allows. A pinch or ctrl+scroll SHALL follow the gesture in proportion to its movement, alike for a trackpad and a notched mouse wheel, so one wheel notch never jumps across the range. A double-click or double-tap SHALL ease between Fit and 200 % rather than jump. Switching the dialog between the picture and Whole photo SHALL keep the zoom. A pinch or ctrl+scroll that starts over the stage SHALL zoom the picture and never the browser page, even straight after a page scroll. A plain scroll SHALL NOT zoom.

#### Scenario: Zoom in on a marking

- **GIVEN** Review › Lots showing a 3024 × 4032 photo at Fit, with a part marking near its lower right
- **WHEN** the operator pinches out on a trackpad, or scrolls forward holding ctrl, over the marking
- **THEN** the photo enlarges up to 300 % and the zoom reads the rounded percentage. Once the photo is larger than the stage in a direction, the marking stays under the pointer in that direction unless the photo's edge stops it; until then the photo stays centred in it.

#### Scenario: Pinch on a trackpad

- **GIVEN** the question picture dialog at Fit
- **WHEN** the operator pinches out on a trackpad over the picture, and later pinches in past Fit
- **THEN** the picture zooms around the pinch up to 400 % and back to Fit, and the browser never zooms the page.

#### Scenario: A pinch straight after a page scroll

- **GIVEN** Review › Lots, with the operator flicking the page so the viewer comes under the pointer
- **WHEN** the operator pinches out over the photo while the page is still settling
- **THEN** the photo zooms, and the browser does not zoom the page.

#### Scenario: Double-click to zoom and back

- **GIVEN** the evidence viewer at Fit on a landscape photo
- **WHEN** the operator double-clicks a point on the photo, and then double-clicks again
- **THEN** the photo eases to 200 % around that point, and the second double-click eases it back to Fit. A double-tap on a touch screen does the same.

#### Scenario: Touch pinch

- **GIVEN** the question picture dialog at Fit on a touch screen
- **WHEN** the operator pinches out with two fingers over the picture
- **THEN** the picture zooms around the pinch, and the page doesn't zoom.

#### Scenario: Whole photo keeps the zoom

- **GIVEN** the question picture dialog at 200 % on a cropped picture, with the agent's marks shown
- **WHEN** the operator switches to Whole photo, and back
- **THEN** each view shows at 200 %, the marks setting is kept, and focus stays on the Whole photo button.

#### Scenario: Zoom eases

- **GIVEN** the evidence viewer at Fit
- **WHEN** the operator double-clicks the photo, or presses +
- **THEN** the photo passes through intermediate sizes and reaches its new zoom within 300 ms, rather than changing size in a single frame. A slow trackpad pinch changes the size a little with each movement, and one notch of a mouse wheel with ctrl held changes it by a fraction of the range, not all of it.

### Requirement: A wheel gesture keeps one owner

Each wheel gesture SHALL have one owner, chosen at its start. A pinch or ctrl+scroll gesture that starts over a preview's stage SHALL belong to the preview. A plain gesture, vertical or sideways, that starts over the stage SHALL pan the picture if it can move that way, and otherwise SHALL scroll the page. A plain gesture that pans SHALL stop at the picture's edge without running on into the page while the pointer stays over the stage; once the pointer leaves the stage, its events are the page's. A pinch or ctrl+scroll gesture that the preview owns SHALL NOT zoom the browser page even if the pointer drifts off the stage. A plain gesture that started elsewhere SHALL keep scrolling as it began.

#### Scenario: Wheel at Fit scrolls the page

- **GIVEN** a portrait photo at Fit in Review › Lots, shown whole in the stage
- **WHEN** the operator turns the wheel forward or backward over it
- **THEN** the page scrolls as it would anywhere else, and the photo stays at Fit.

#### Scenario: Reading a tall document with the wheel

- **GIVEN** a 1240 × 3200 slip page at Fit in a stage 460 px high, showing its top
- **WHEN** the operator turns the wheel backward three notches in one gesture
- **THEN** the slip page moves up inside the stage by those notches, and the browser page doesn't scroll. When the slip page has been moved to show its lower edge, a new backward gesture scrolls the browser page instead; when it shows its top, so does a new forward gesture.

#### Scenario: Zooming out does not run on into the page

- **GIVEN** the viewer at 200 %
- **WHEN** the operator scrolls backward holding ctrl in one continuous gesture past Fit
- **THEN** the photo returns to Fit and the page neither scrolls nor zooms until a new wheel gesture starts.

#### Scenario: Panning does not run on into the page

- **GIVEN** the viewer at 200 %, panned near the bottom of the photo
- **WHEN** the operator scrolls backward in one continuous gesture past the photo's lower edge
- **THEN** the photo stops at its edge and the page does not scroll until a new wheel gesture starts.

#### Scenario: A sideways swipe over a zoomed photo

- **GIVEN** the viewer at 200 % on a landscape photo, now wider than the stage
- **WHEN** the operator swipes sideways on a trackpad over the photo
- **THEN** the photo moves sideways within the stage, and the zoom stays at 200 %.

#### Scenario: Scrolling the page past a preview

- **GIVEN** Review › Lots scrolled to the bottom, with the viewer at 200 %
- **WHEN** the operator scrolls the page up with the wheel and the viewer passes under the pointer mid-gesture
- **THEN** the page keeps scrolling, and the photo neither moves nor zooms.

### Requirement: Zoomable previews pan by dragging

Dragging a zoomable preview's picture with the mouse, or with one finger on a touch screen, SHALL pan it whenever it is larger than its stage, with an open hand over a picture that can move and a grabbing hand while a mouse drags. A released drag SHALL carry on with momentum and ease to a stop within the picture's edges. Only the primary mouse button SHALL pan. A drag SHALL NOT start the browser's own image drag or select text, and the click it ends with SHALL NOT press a control, inside or outside the stage. A press without a drag SHALL focus the stage. A one-finger touch drag whose first movement the picture cannot follow, as at Fit, SHALL scroll the page.

#### Scenario: Drag to pan

- **GIVEN** the evidence viewer at 200 % on a landscape photo, centred
- **WHEN** the operator presses on the photo and drags it left
- **THEN** the photo moves with the pointer, revealing its right side, with no ghost image of the photo following the pointer.

#### Scenario: A released drag carries on

- **GIVEN** the evidence viewer at 300 % on a landscape photo, centred
- **WHEN** the operator drags the photo quickly to the left and releases while still moving
- **THEN** the photo keeps moving left, slows to a stop, and comes to rest with no space showing past its right edge.

#### Scenario: A tall document at Fit

- **GIVEN** a 1240 × 3200 slip page at Fit, which is taller than the stage
- **WHEN** the operator drags the page upward
- **THEN** the page moves up to show its lower part.

#### Scenario: A still press focuses the picture

- **GIVEN** the question picture dialog at 200 %
- **WHEN** the operator clicks the picture without dragging, then presses the right arrow key
- **THEN** the picture takes focus, and the arrow key pans the picture rather than showing the next one.

#### Scenario: Releasing a drag over a control

- **GIVEN** the evidence viewer at 200 %, with its zoom buttons below the stage
- **WHEN** the operator drags the photo and releases the button over the − button
- **THEN** the photo pans and the zoom stays at 200 %; the button is not pressed.

#### Scenario: Touch at Fit

- **GIVEN** Review › Lots on a touch screen, with a landscape photo at Fit
- **WHEN** the operator drags one finger up over the photo
- **THEN** the page scrolls, and the photo neither moves nor zooms.

#### Scenario: Pages change mid-drag

- **GIVEN** Review › Lots, reached by a link naming one page of a lot's evidence, with the viewer at 200 % and the operator dragging the photo
- **WHEN** the browser's back button returns to an address naming another page of the evidence
- **THEN** the drag ends, the other page opens at Fit, and pinch, scroll and drag work on it.

### Requirement: Zoom buttons step from any zoom

A zoomable preview's − and + buttons SHALL step to the next fixed level from any zoom, Fit SHALL return to the fitted size, and a zoom within half a percentage point of either end SHALL settle on that end. The − and + buttons SHALL ease the picture to its new zoom around the stage's centre, and Fit SHALL ease it back to where it started: centred, or at the top of a document. Fit SHALL be available whenever the picture is zoomed or moved from where it started. On a focused stage, the arrow keys SHALL move the picture when it can move that way. Otherwise the viewer's arrow keys SHALL do what they would without it, the dialog's SHALL change picture at Fit, and above Fit they SHALL do nothing. + and − SHALL step and 0 SHALL fit, by the same levels.

#### Scenario: Buttons after a wheel zoom

- **GIVEN** the viewer at 172 % after a ctrl+scroll zoom
- **WHEN** the operator presses +
- **THEN** the zoom moves to 200 %, and − from 172 % moves to 150 %.

#### Scenario: Arrow keys after a wheel zoom

- **GIVEN** the question picture dialog on its second picture, a landscape one, zoomed to 172 % by ctrl+scroll over its centre, with the picture focused
- **WHEN** the operator presses the left arrow key
- **THEN** the picture moves to show more of its left side, and stays on the second picture. After the operator presses Fit, the left arrow key shows the first picture.

#### Scenario: Arrow keys in the viewer

- **GIVEN** the evidence viewer at 200 % on a landscape photo, centred, with its stage focused
- **WHEN** the operator presses the down arrow key
- **THEN** the photo moves to show more of its lower part.

#### Scenario: Arrow keys with nowhere to move

- **GIVEN** the evidence viewer at Fit on a landscape photo shown whole, with its stage focused
- **WHEN** the operator presses the down arrow key
- **THEN** the photo stays put and the browser page scrolls down, as it would without the viewer.
