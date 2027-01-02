# Capability delta

## ADDED Requirements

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

## REMOVED Requirements

### Requirement: Frames are sized before the image loads

**Reason**: No image is of unknown shape any more, so that case goes. "Frames take their size from listed dimensions" keeps the rest.

**Migration**: None.
