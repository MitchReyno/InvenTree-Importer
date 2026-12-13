# Capability delta

## MODIFIED Requirements

### Requirement: Media previews fit their surface

The frontend SHALL offer each image surface the sizes suited to its display and pixel density, request full resolution only to inspect detail beyond the largest rendition (judged at the viewer's settled zoom rounded up to a 0.5 step) or to open the image on its own, and fall back to the next size up or the full page. While a sharper image loads, the viewer SHALL keep showing the one it has, never a blank frame, and if the sharper image fails it SHALL keep showing the one it has. Images SHALL declare their intrinsic size, except one drawn whole or cropped in a fixed box (the batch-list thumbnail, for one, requests `thumb` directly).

#### Scenario: Thumbnail surfaces

- **GIVEN** a batch with decoded 4032 × 3024 photos and observations of roughly square regions, shown on a 1× screen
- **WHEN** the batch list, observation thumbnails or proposed-lot crops are shown
- **THEN** they load `thumb` renditions or `thumb` crops, not full-resolution pages.

#### Scenario: Narrow region on a high-density screen

- **GIVEN** an observation of a 3600 × 400 region shown in a 64 px high region chip, 192 px wide with the region fitted whole, at a device pixel ratio of 3
- **WHEN** the chip renders
- **THEN** it loads the `card` crop, because the fitted image needs about 576 pixels of width, and not the `view` or full-resolution crop.

#### Scenario: Small source thumbnail

- **GIVEN** a 200 × 150 observation region, or a page no larger than the `thumb` size
- **WHEN** its thumbnail renders
- **THEN** it loads the unscaled image, which is no larger than a `thumb` would be.

#### Scenario: Evidence cards

- **GIVEN** decoded evidence shown in Capture cards and file tiles
- **WHEN** the cards render
- **THEN** they load a `card`-sized or smaller rendition for the device's pixel density.

#### Scenario: Viewer zoom

- **GIVEN** the evidence viewer open on a 4032 × 3024 photo
- **WHEN** its Fit width × its settled zoom rounded up to the next 0.5 step × device pixel ratio is at or below the `view` rendition's 2048 px width, and later exceeds it
- **THEN** it shows the `view` rendition or smaller while at or below that width, and loads the full-resolution page once it exceeds it.

#### Scenario: A smooth zoom requests images by step

- **GIVEN** the evidence viewer whose page renders 345 px wide at Fit, at a device pixel ratio of 3, showing its `view` rendition
- **WHEN** a pinch zoom moves smoothly from 100 % to 240 % and stops
- **THEN** no larger image is requested during the pinch; once it stops, the request follows 250 %, the next 0.5 step, which needs 2588 pixels and so the full-resolution page, and the photo keeps showing the `view` rendition until the full-resolution page has loaded.

#### Scenario: Viewer on a high-density screen

- **GIVEN** the evidence viewer whose page, fitted at zoom 1, renders 900 CSS pixels wide at a device pixel ratio of 3
- **WHEN** it first renders at zoom 1
- **THEN** it loads the full-resolution page immediately, because 2700 pixels exceeds the `view` width.

#### Scenario: Fitted portrait page on a high-density screen

- **GIVEN** the evidence viewer showing a 3024 × 4032 photo fitted at zoom 1 into a stage 460 px high, so it renders about 345 px wide, at a device pixel ratio of 3
- **WHEN** it first renders
- **THEN** it loads the `view` rendition or smaller, because 1035 pixels is within the `view` width, and the full-resolution page only once zoom takes it beyond.

#### Scenario: Crop selection

- **GIVEN** the crop dialog on a photo
- **WHEN** the operator selects a region over a displayed rendition
- **THEN** the recorded selection is in full-resolution page coordinates, identical to a selection made over the full page.

#### Scenario: Open on its own

- **GIVEN** a page in the Processing images list
- **WHEN** the operator follows its "Open exact original preview" link
- **THEN** the full-resolution page opens.

#### Scenario: Missing rendition

- **GIVEN** a page that has no renditions yet
- **WHEN** any surface shows it
- **THEN** the image still displays, using the full-resolution page.
