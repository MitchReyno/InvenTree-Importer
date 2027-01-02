# Capability delta

## ADDED Requirements

### Requirement: Sized photo views in session history

A session history entry for a photo prepared for the agent SHALL list the sizes its recut image is served at, and the route SHALL serve each of them, from the same cut and at the same shape. Without a size, or with one the image is no larger than, the route SHALL serve the image at the size sent to the agent. Every request SHALL pass the same access and removal checks, whether or not the image was made before.

#### Scenario: Tall photo in history

- **GIVEN** a whole 3024 × 4032 page sent to the agent at 576 × 768
- **WHEN** its history entry is read and its `thumb` is requested
- **THEN** the entry lists `thumb` 240 × 320 and `full` 576 × 768, and the route serves a 240 × 320 WebP.

#### Scenario: Same photo viewed again

- **GIVEN** a photo view whose `thumb` was served before
- **WHEN** it is requested again
- **THEN** the same bytes are served without cutting or encoding the page again.

#### Scenario: Photo removed since

- **GIVEN** a photo view served before its photo was removed from the batch
- **WHEN** any size is requested
- **THEN** it is not found, and the history entry lists no image.

#### Scenario: Unknown size

- **GIVEN** a photo view
- **WHEN** a size other than `thumb`, `card`, `view` or `full` is requested
- **THEN** the request is refused as invalid.

## MODIFIED Requirements

### Requirement: Media preview renditions

Every ready page of an original or derived version SHALL have aspect-preserving WebP renditions with long edges of at most 320 (`thumb`), 960 (`card`) and 2048 (`view`) pixels, produced by the bounded decoder and committed with the page. A size SHALL be omitted when the page is no larger than it, and the full-resolution preview SHALL stay unchanged. Which sizes exist, and their dimensions, SHALL follow from the page dimensions alone. Every read that gives a present file's page for display SHALL list the sizes it has, smallest first and ending with the full page, each with its pixel dimensions.

#### Scenario: Photo renditions

- **GIVEN** a retained 4032 × 3024 JPEG photo
- **WHEN** it is decoded
- **THEN** its page keeps its 4032 × 3024 full preview and gains `thumb` 320 × 240, `card` 960 × 720 and `view` 2048 × 1536 WebP renditions, and the media snapshot lists those four sizes with their dimensions.

#### Scenario: Small source

- **GIVEN** a retained 800 × 600 PNG
- **WHEN** it is decoded
- **THEN** its page has only a `thumb` rendition, and requests for the `card` and `view` sizes return the full page.

#### Scenario: Multi-page document

- **GIVEN** a retained three-page PDF
- **WHEN** it is decoded
- **THEN** each page has its own renditions, and the version's page count and page numbering are unchanged.

#### Scenario: Derived crop renditions

- **GIVEN** a documentary crop derived from a photo
- **WHEN** the derivation is decoded
- **THEN** the derived version's page has its own renditions sized from the crop output, not from the source page.

#### Scenario: Failed decode

- **GIVEN** an encrypted PDF or a photo above the pixel limit
- **WHEN** it is decoded
- **THEN** the version has no previews and no renditions, and the original remains downloadable.

#### Scenario: Encoder failure is not a limit

- **GIVEN** a decode whose rendition encoding fails for a reason other than a resource limit
- **WHEN** the result is recorded
- **THEN** the version reads `interrupted`, not `limit_exceeded`, and no previews or renditions are committed.

#### Scenario: Rendition within decoder bounds

- **GIVEN** a 50-megapixel photo decoded with the existing time, memory and output limits
- **WHEN** its renditions are produced
- **THEN** the decode completes within those limits. A decode that exceeds the output-byte or pixel limits ends `limit_exceeded`, and one stopped by the time limit or the container's memory bound ends `interrupted`. Either way, no partial previews or renditions are committed.

#### Scenario: Rendition not made yet

- **GIVEN** a page retained before renditions existed, whose backfill has not run
- **WHEN** the media snapshot is read and one of its listed sizes is requested
- **THEN** the snapshot lists the sizes the page will have, and the request is answered with the full page.

### Requirement: Media previews fit their surface

The frontend SHALL offer each image surface the sizes that suit its display and pixel density, from those its read lists or, for an observation crop, those that follow from its region, request full resolution only to inspect detail beyond the largest rendition (judged at the viewer's settled zoom rounded up to a 0.5 step) or to open the image on its own, and fall back to the next size up or the full page. While a sharper image loads, the viewer SHALL keep showing the one it has, never a blank frame, and if the sharper image fails it SHALL keep showing the one it has. Images SHALL declare their intrinsic size, except one drawn in a box that is already sized without it: the whole page behind a question picture, a file in a delete confirmation and a deleted file. The last two request `thumb` directly, which is the only size a deleted file keeps.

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

#### Scenario: Continue card on a high-density screen

- **GIVEN** the most recent batch's first photo is 4032 × 3024, shown 200 px wide and 180 px high on the Continue card at a device pixel ratio of 2
- **WHEN** the card renders
- **THEN** it loads the `card` rendition, because covering that box needs 480 pixels of width.

#### Scenario: Question picture

- **GIVEN** a question picture rendered as a 1024 px `view` and a 480 px `thumb`
- **WHEN** it shows 200 px wide at a device pixel ratio of 2, and then opens in the larger view
- **THEN** it first loads the `thumb`, and the larger view loads the `view`.
