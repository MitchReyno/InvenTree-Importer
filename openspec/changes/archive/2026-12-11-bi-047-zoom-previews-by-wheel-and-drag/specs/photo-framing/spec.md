# Capability delta

## ADDED Requirements

### Requirement: Zoomable previews zoom with the wheel

The evidence viewer and the question picture dialog SHALL zoom with the scroll wheel, a trackpad pinch or ctrl-wheel over their stage (the area the picture scrolls in, including any margin around it, but not controls laid over it), within each preview's existing zoom range. A pinch or ctrl-wheel gesture that starts over the stage SHALL zoom the picture and never the browser page, even straight after a page scroll.

#### Scenario: Zoom in on a marking

- **GIVEN** Review › Lots showing a 3024 × 4032 photo at Fit, with a part marking near its lower right
- **WHEN** the operator turns the wheel forward over the marking
- **THEN** the photo enlarges up to 300 % and the zoom reads the rounded percentage. Once the photo is larger than the stage in a direction, the marking stays under the pointer in that direction; until then the photo stays centred in it.

#### Scenario: Pinch on a trackpad

- **GIVEN** the question picture dialog at Fit
- **WHEN** the operator pinches out on a trackpad over the picture, and later pinches in past Fit
- **THEN** the picture zooms around the pinch up to 400 % and back to Fit, and the browser never zooms the page.

#### Scenario: A pinch straight after a page scroll

- **GIVEN** Review › Lots, with the operator flicking the page so the viewer comes under the pointer
- **WHEN** the operator pinches out over the photo while the page is still settling
- **THEN** the photo zooms, and the browser does not zoom the page.

### Requirement: A wheel gesture keeps one owner

Each wheel gesture SHALL have one owner, chosen at its start. A plain vertical gesture that starts over a preview's stage at its smallest zoom SHALL scroll the stage if it can scroll that way; otherwise it SHALL zoom in when forward and scroll the page when backward. Above the smallest zoom it SHALL zoom without running on into the page, even if the pointer leaves the stage. A plain horizontal gesture SHALL scroll natively. A plain gesture that started elsewhere SHALL keep scrolling as it began.

#### Scenario: Wheel at Fit scrolls the page

- **GIVEN** a portrait photo at Fit in Review › Lots
- **WHEN** the operator turns the wheel backward over it
- **THEN** the page scrolls as it would anywhere else, and the photo stays at Fit.

#### Scenario: Reading a tall document with the wheel

- **GIVEN** a 1240 × 3200 slip page at Fit, which scrolls inside the stage
- **WHEN** the operator turns the wheel backward and then forward over it
- **THEN** the page scrolls down and back up inside the stage. A forward turn with the page at its top zooms in.

#### Scenario: Zooming out does not run on into the page

- **GIVEN** the viewer at 200 %
- **WHEN** the operator turns the wheel backward in one continuous gesture past Fit
- **THEN** the photo returns to Fit and the page does not scroll until a new wheel gesture starts.

#### Scenario: A sideways swipe over a zoomed photo

- **GIVEN** the viewer at 200 % on a landscape photo, now wider than the stage
- **WHEN** the operator swipes sideways on a trackpad over the photo
- **THEN** the photo scrolls sideways within the stage, and the zoom stays at 200 %.

#### Scenario: Scrolling the page past a preview

- **GIVEN** Review › Lots scrolled to the bottom
- **WHEN** the operator scrolls the page up with the wheel and the viewer passes under the pointer mid-gesture
- **THEN** the page keeps scrolling, and the photo does not zoom.

### Requirement: Zoomable previews pan by dragging

Dragging a zoomable preview's picture with the mouse SHALL pan it whenever it is larger than its stage, with a grabbing hand while dragging. Dragging the stage's scrollbars SHALL work as before. A drag SHALL NOT start the browser's own image drag or select text. A press that doesn't move SHALL act as an ordinary press. Touch SHALL keep its native scrolling.

#### Scenario: Drag to pan

- **GIVEN** the evidence viewer at 200 %
- **WHEN** the operator presses on the photo and drags it left
- **THEN** the photo moves with the pointer, revealing its right side, with no ghost image of the photo following the pointer.

#### Scenario: A tall document at Fit

- **GIVEN** a 1240 × 3200 slip page at Fit, which scrolls inside the stage
- **WHEN** the operator drags the page upward
- **THEN** the page scrolls down to show its lower part.

#### Scenario: A still press focuses the picture

- **GIVEN** the question picture dialog at 200 %
- **WHEN** the operator presses and releases on the picture without moving, then presses the right arrow key
- **THEN** nothing pans on the press, the picture takes focus, and the arrow key pans the picture rather than showing the next one.

#### Scenario: Pages change mid-drag

- **GIVEN** Review › Lots, reached by a link naming one page of a lot's evidence, with the viewer at 200 % and the operator dragging the photo
- **WHEN** the browser's back button returns to an address naming another page of the evidence
- **THEN** the drag ends, the other page opens at Fit, and wheel and drag work on it.

### Requirement: Zoom buttons step from any zoom

A zoomable preview's − and + buttons SHALL step to the next fixed level from any zoom, Fit SHALL return to the fitted size, and a zoom within half a percentage point of either end SHALL settle on that end.

#### Scenario: Buttons after a wheel zoom

- **GIVEN** the viewer at 172 % after a wheel zoom
- **WHEN** the operator presses +
- **THEN** the zoom moves to 200 %, and − from 172 % moves to 150 %.

#### Scenario: Arrow keys after a wheel zoom

- **GIVEN** the question picture dialog zoomed to 172 % by the wheel, with the picture focused
- **WHEN** the operator presses the left arrow key
- **THEN** the picture pans left. After Fit, the left arrow key shows the previous picture.
