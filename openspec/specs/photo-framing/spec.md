# photo-framing Specification

## Purpose

Photos and regions of any shape — portrait, landscape, tall document pages, wide strips and thin regions — are shown in frames chosen by the surface that shows them, never sized by the image itself. Frames take their size before the image loads, so layouts stay stable while the operator moves between photos, lots and questions, and no evidence is cropped where it must be seen whole.

## Requirements

### Requirement: The stage fits the whole photo over its own blurred copy

A stage SHALL show the whole image at Fit, centred and as large as fits its box, with its spare area showing a blurred, dimmed, decorative copy of the same image. Stages SHALL frame the evidence viewer (where a document fits the stage's width instead), Processing › Images cards, the region editor, the Capture file viewer, question pictures in cards and session history crops.

#### Scenario: Blurred copy stays decorative

- **GIVEN** any stage showing a photo on its blurred copy
- **WHEN** assistive technology or the keyboard moves through the page
- **THEN** the copy is hidden from it and never takes focus, and the browser fetches one image for both layers.

#### Scenario: Landscape photo in a Processing › Images card

- **GIVEN** a 4032 × 3024 photo in Processing › Images
- **WHEN** its card renders
- **THEN** the card's stage is 4:3, the photo fills it, and every card in the row has the same stage height.

#### Scenario: Portrait photo in a 4:3 stage

- **GIVEN** a 3024 × 4032 photo in Processing › Images
- **WHEN** its card renders
- **THEN** the whole photo shows centred at the stage's full height, and the bands either side show the blurred copy, not empty stage.

#### Scenario: Region editor on a portrait photo

- **GIVEN** Examine's "Adjust regions" open on a 3024 × 4032 photo in a 720 px wide column on a 900 px tall window
- **WHEN** the editor renders
- **THEN** the photo is no taller than the editor's height cap, its region outlines stay on the regions they mark, and the editor's controls are visible without scrolling past the photo.

### Requirement: Processing › Images cards open the viewer

Opening a Processing › Images card SHALL show that file in the evidence viewer, with its versions, pages and zoom.

#### Scenario: Open a Processing › Images card

- **GIVEN** a card for a photo with an original and a documentary crop
- **WHEN** the operator opens the card
- **THEN** a dialog shows the file in the evidence viewer with its version and page choices and zoom, and the card still links "Open exact original preview" and "Open exact crop preview".

### Requirement: Tiles fill a fixed shape without cutting a region to a sliver

A region tile (the lot queue, Changes lot rows and the Capture proposed-lots glance) SHALL fill its fixed shape. A region crop whose ratio is more than twice as wide, or more than twice as tall, as the tile SHALL fit whole on the stage's blurred copy instead of being cropped.

#### Scenario: Square region in a square tile

- **GIVEN** a lot whose first observation is a 400 × 360 region
- **WHEN** the lot queue shows it in its 48 px square tile
- **THEN** the crop fills the tile.

#### Scenario: Thin tall region

- **GIVEN** a lot whose first observation is a 300 × 2100 region of a glass tube
- **WHEN** the lot queue shows it
- **THEN** the whole tube shows top to bottom in the tile, on the blurred copy, rather than its middle seventh.

### Requirement: Region chips take their width from the region

An observation shown beside its reading (Examine regions at 56 px, Review observations and unassigned observations at 64 px) SHALL use a chip of fixed height whose width is that height times the region's width-to-height ratio, kept between three quarters of the height and three times the height. A region outside those limits SHALL fit whole on the chip's blurred copy.

#### Scenario: Label region

- **GIVEN** an observation of a 1500 × 1000 label region shown in a 64 px high chip
- **WHEN** Review shows the lot's observations
- **THEN** the chip is 96 px wide and the label fills it.

#### Scenario: Wide slip line

- **GIVEN** an observation of a 2720 × 300 packing slip line
- **WHEN** Review shows it in a 64 px high chip
- **THEN** the chip is 192 px wide and the whole line shows, fitted on the blurred copy.

#### Scenario: Narrow chip text stays readable

- **GIVEN** a chip at its widest beside a long reading in a narrow column
- **WHEN** the row renders
- **THEN** the reading wraps below the chip rather than being squeezed beside it.

### Requirement: Capture shows evidence in justified rows of whole photos

Capture's evidence grids SHALL lay tiles in rows of one height, each tile's preview as wide as its page's ratio, so every full row ends flush with the grid's right edge unless that would stretch its tiles beyond 1.5 times their width at the row height. Ratios SHALL be clamped to between 0.75 and 2.4, so a tile has room for its controls; a clamped tile SHALL show its top (tall) or centre (wide) and say "Tall" or "Wide". Uploading, preparing and failed tiles SHALL take 4:3.

#### Scenario: Controls on the narrowest tile

- **GIVEN** a clamped PDF page tile, the narrowest tile a row can hold
- **WHEN** it renders
- **THEN** its corner holds only the drag handle and checkbox, and its caption names the kind, "Document".

#### Scenario: Mixed orientations

- **GIVEN** an ungrouped grid holding eight 3:4 photos and five 4:3 photos
- **WHEN** Capture renders at 1440 px
- **THEN** each row's tiles share one height, every full row ends at the grid's right edge, landscape tiles are wider than portrait ones, and no photo is cropped or shows a band of empty stage.

#### Scenario: Lone tile before a wide one

- **GIVEN** a 3:4 photo followed by a 16:9 photo on a 390 px phone
- **WHEN** the wide photo wraps to the next row
- **THEN** the portrait grows to 1.5 times its width at the row height and no further, leaving the rest of its row empty, rather than growing three times taller than the other rows.

#### Scenario: Receipt PDF

- **GIVEN** a one-page receipt PDF of 1240 × 3200 among photos
- **WHEN** Capture renders it
- **THEN** its preview is 0.75 wide for its height, shows the top of the page, its caption says "Document · Tall", and its row stays the same height as the others.

#### Scenario: Phone

- **GIVEN** Capture at 390 px wide
- **WHEN** the grid renders
- **THEN** a row holds at least two portrait photos; on the narrowest tile the 44 px handle and checkbox sit apart without overlapping, and the actions button stays whole in the caption, with the file name shortened.

#### Scenario: Selection and dragging unchanged

- **GIVEN** a tile selected and then dragged to another group
- **WHEN** the operator drops it
- **THEN** selection, the drag handle and the move behave as before the layout change.

### Requirement: The evidence viewer fits by the page's shape

The evidence viewer SHALL keep one stage height for portrait, landscape and document pages and, at Fit, show the whole page. A document (narrower than 0.6 of its height) SHALL fit the stage's width with its top in view; a strip (more than twice as wide as tall) SHALL show at full width with the stage shortened to it. Zoom SHALL enlarge from the fitted size.

#### Scenario: Portrait photo at 100 %

- **GIVEN** Review › Lots in a 680 px evidence column showing a 3024 × 4032 photo
- **WHEN** the viewer opens at Fit
- **THEN** the whole photo shows without scrolling.

#### Scenario: Landscape photo

- **GIVEN** the same column showing a 4032 × 3024 photo
- **WHEN** the viewer opens at Fit
- **THEN** the whole photo shows across the stage, and the stage is the same height as for the portrait photo.

#### Scenario: Stepping between lots keeps the details still

- **GIVEN** a portrait lot followed by a landscape lot in the queue
- **WHEN** the operator presses J to move to the next lot
- **THEN** the viewer's stage keeps its height.

#### Scenario: Strip page

- **GIVEN** a 3000 × 1000 strip in a 640 px wide stage
- **WHEN** the viewer opens it at Fit
- **THEN** the strip shows at 640 px wide and the stage shortens to about 213 px, never below 160 px. A strip that would be taller than the normal stage at full width fits by height instead.

#### Scenario: Document page

- **GIVEN** a 1240 × 3200 slip page
- **WHEN** the viewer opens it at Fit
- **THEN** the page fills the stage's width with its top in view and the rest reachable by scrolling inside the stage. This is the one case where a stage does not show the whole page at Fit.

#### Scenario: Zoom from fit

- **GIVEN** a portrait photo shown at Fit
- **WHEN** the operator zooms to 200 % and then presses Fit
- **THEN** the photo shows at twice its fitted size, scrollable within the stage, and then returns to the whole photo.

### Requirement: Review places observations beside portrait pages

Review › Lots SHALL place the lot's observations beside the viewer's stage when the viewer is at least 560 px wide and the page is portrait or a document, and below the stage otherwise.

#### Scenario: Portrait photo in a wide column

- **GIVEN** Review › Lots in a 680 px evidence column showing a 3024 × 4032 photo
- **WHEN** the viewer renders
- **THEN** the lot's observations sit beside the stage.

#### Scenario: Landscape photo

- **GIVEN** the same column showing a 4032 × 3024 photo
- **WHEN** the viewer renders
- **THEN** the observations sit below the stage.

#### Scenario: Narrow column or phone

- **GIVEN** the evidence column below 560 px wide
- **WHEN** a portrait photo is shown
- **THEN** the observations sit below the stage.

### Requirement: Question pictures keep a bounded size

A question picture shown in a card (the drawer, step page, session page and Answered line) SHALL fit within a height cap with its marks staying on the points they mark, and thumbnails in one strip SHALL share one height, their widths following each picture's ratio between 0.6 and 2.4 times the height, and on compact screens tall enough that the narrowest stays a 44 px touch target. The larger dialog SHALL fit each picture in its stage.

#### Scenario: Portrait figure in the drawer

- **GIVEN** an open question with one 3:4 figure in the session drawer
- **WHEN** the drawer shows it
- **THEN** the picture is no taller than the cap, sits centred on its blurred copy, and its marks are over the same features as at full size.

#### Scenario: Mixed thumbnails

- **GIVEN** a question with a 3:4 photo, a 1:2.6 slip page and a 4:3 photo
- **WHEN** its thumbnail strip renders
- **THEN** all three thumbnails have the same height, and the slip page's thumbnail is clamped to 0.6 wide for its height with the page fitted inside it.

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

### Requirement: Images show a skeleton until they load

Every image SHALL show the loading skeleton in its own box until its file has loaded, and SHALL NOT show it afterwards. An image of which nothing can be shown SHALL stop showing it and show its surface's fallback. When a surface changes to another picture, the skeleton SHALL replace the earlier picture. While another size of the same picture loads, the picture SHALL stay, and if that size fails it SHALL stay on the one that loaded. The skeleton SHALL be still when the operator prefers reduced motion.

#### Scenario: Slow connection

- **GIVEN** a Capture tile whose image takes three seconds to arrive
- **WHEN** the page opens
- **THEN** the tile shows the skeleton at its final size for those three seconds, and then the photo, and nothing around it moves.

#### Scenario: Image fails

- **GIVEN** a region chip showing its skeleton
- **WHEN** its image request fails
- **THEN** the skeleton goes and the chip shows its fallback.

#### Scenario: Another picture on the same surface

- **GIVEN** the region editor showing page 1 of a document
- **WHEN** the operator changes to page 2 and its image has not arrived
- **THEN** the skeleton shows, not page 1.

#### Scenario: Zooming in

- **GIVEN** the evidence viewer showing a page's `view` size
- **WHEN** the operator zooms in far enough to need the full page
- **THEN** the page stays visible until the full page replaces it, with no skeleton.

#### Scenario: Another size fails

- **GIVEN** the Continue card showing its photo
- **WHEN** the window moves to a denser screen and the sharper size fails to load
- **THEN** the card keeps the photo it has, and it still opens larger.

### Requirement: Small images open a larger view

An image shown smaller than it can be seen SHALL open a larger view of itself when clicked, or with Enter or Space, unless it is part of another control, such as a link or a checkbox's label, or its surface already opens a viewer. The crop and region editors, deleted files and the files named in a delete confirmation are also left out. The larger view SHALL zoom and pan as other zoomable previews do, name the image, and return focus to the image when it closes.

#### Scenario: History photo

- **GIVEN** a session history entry showing a photo prepared for the agent
- **WHEN** the operator clicks it
- **THEN** the photo opens in a dialog as large as fits, at a size sharp enough for the screen, and Esc closes it and returns focus to the photo.

#### Scenario: Where images open larger

- **GIVEN** session history photos and crops, cited observations, region chips, proposed crops, a file's pages, a prepared crop, and the Continue card's photo
- **WHEN** the operator points at one or reaches it with Tab
- **THEN** it is a button that says it opens the image larger.

#### Scenario: Crop in a source's details

- **GIVEN** a source chip's details open on a reading, with its crop
- **WHEN** the operator opens the crop's larger view and closes it
- **THEN** the source's details are still open.

#### Scenario: Image in a row that is a link

- **GIVEN** the batch list, whose rows each open a batch
- **WHEN** the operator clicks a row's thumbnail
- **THEN** the batch opens, and no larger view does.

#### Scenario: Larger image can't be loaded

- **GIVEN** a region chip whose larger image fails to load
- **WHEN** its larger view is open
- **THEN** the view says the image couldn't be loaded.

### Requirement: Frames take their size from listed dimensions

Every evidence image surface SHALL take its box size from the layout and the dimensions its read lists, never from the loaded image. A surface whose image has not loaded, or failed to load, SHALL keep the same box.

#### Scenario: Image arrives late

- **GIVEN** a session history entry showing an observation crop of a 1200 × 400 region
- **WHEN** the entry renders before the crop has loaded, and again after it loads
- **THEN** the crop sits in the same fixed box both times, at most 240 px wide and 160 px high, so the entry keeps its height.

#### Scenario: Tall photo in a wide box

- **GIVEN** a session history entry for a whole 576 × 768 photo sent to the agent
- **WHEN** it renders in its box, 240 px wide and 160 px high
- **THEN** the whole photo shows, 120 px wide and 160 px high, on its blurred copy.

#### Scenario: Image fails

- **GIVEN** a Processing › Images card whose preview request fails
- **WHEN** the card renders the failure
- **THEN** the card keeps its 4:3 stage and shows the file's name on it.
