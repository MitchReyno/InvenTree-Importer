# capture-media Specification

## Purpose

Retain photo and document originals as private immutable bytes, decode them only in a bounded isolated worker, derive deterministic documentary crops, and freeze the attachments an operator selects. A receipt always means durable bytes, never that a file was readable or will be attached.

## Requirements

### Requirement: Media retained originals

An upload of at most 20 MiB SHALL be stored once, by its server-computed SHA-256 digest, in private content-addressed storage before the evidence version commits, under the media revision and a payload-bound idempotency key. A receipt SHALL mean the bytes are durable and owned by the batch, not that they decoded, and client labels and declared types SHALL be metadata only.

#### Scenario: Retain and replay an upload

- **GIVEN** an editable batch with media enabled
- **WHEN** a file is uploaded and the same request is replayed
- **THEN** the replay returns the original receipt with the server-computed digest and a `queued` version, the same key with different bytes is refused with 409, and a new key at the old media revision is refused with 412.

#### Scenario: Lost receipt

- **GIVEN** an upload whose response is lost after the bytes were retained
- **WHEN** the server restarts and the same request is sent again
- **THEN** the original evidence is adopted and exactly one evidence item exists for it.

#### Scenario: Shared bytes

- **GIVEN** two evidence items with identical bytes
- **WHEN** both are retained
- **THEN** one blob holds the bytes and each evidence item keeps its own identity, links and history.

### Requirement: Media private store binding

The media root SHALL be private and bound to one immutable database store identity, and startup SHALL refuse a root bound to another database, an unmarked non-empty root or media configuration without a database. Path traversal, symbolic links, public directories and oversized byte streams SHALL fail closed.

#### Scenario: Foreign database

- **GIVEN** a media root bound to one database
- **WHEN** the server starts against a different database with that root
- **THEN** it refuses before listening.

### Requirement: Media authorized byte reads

Original, preview, rendition and observation-crop bytes SHALL be returned only after the batch and object are authorized for the configured actor and target context, and a digest SHALL never act as an access token. Originals SHALL be served as attachments with a sandboxing content security policy. Image responses SHALL be cacheable only privately and SHALL be revalidated by digest on every use, so authorization is checked each time and stale bytes are never reused.

#### Scenario: Cross-batch download

- **GIVEN** a retained original in batch A
- **WHEN** its URL is requested under batch B
- **THEN** the response is 404 and no bytes are returned.

#### Scenario: Cross-batch rendition

- **GIVEN** a page with renditions in batch A
- **WHEN** any of its sizes is requested under batch B
- **THEN** the response is 404 and no bytes are returned.

#### Scenario: Private revalidated preview caching

- **GIVEN** an authorized request for a page preview or one of its renditions
- **WHEN** the bytes are returned and later requested again with their validator
- **THEN** the response is marked private and `no-cache` with its exact media type and an ETag, and the repeat request is authorized again before answering `304 Not Modified`.

#### Scenario: Cached bytes under another context

- **GIVEN** a browser that cached a preview while authorized for one target context
- **WHEN** the same URL is requested on the same origin under a configuration that is not authorized for that batch
- **THEN** the response is 404, not the cached bytes.

#### Scenario: Fallback not cached as a rendition

- **GIVEN** a browser that requested a page's `thumb` size before its renditions existed
- **WHEN** the page is backfilled and the same URL is requested again
- **THEN** the WebP rendition is returned, not the cached fallback.

#### Scenario: Revalidated observation crop

- **GIVEN** an observation crop that a browser has cached with its digest validator
- **WHEN** the observation's region changes and the crop is requested again
- **THEN** the new crop bytes are returned rather than the cached ones, and an unchanged region answers `304 Not Modified`.

### Requirement: Media isolated bounded decoding

JPEG, PNG and PDF originals SHALL be decoded only by an explicitly started worker in a pinned container with no network and with filesystem, memory, process, page, pixel and time limits. Each version SHALL end `ready`, `unsupported`, `encrypted`, `malformed`, `limit_exceeded` or `interrupted`, and a failed decode SHALL leave the original and all other evidence retained.

#### Scenario: Encrypted PDF

- **GIVEN** a retained password-protected PDF
- **WHEN** it is decoded
- **THEN** the version reads `encrypted`, produces no previews, and the original remains downloadable.

#### Scenario: Decoder bounds

- **GIVEN** the decoder worker
- **WHEN** it runs
- **THEN** it has no network and a read-only root, renders at most 30 PDF pages, and refuses more than 52 million pixels per page or 104 million in total.

#### Scenario: Oversized document

- **GIVEN** a PDF with too many pages or pixels, or a photo above the pixel limit
- **WHEN** it is decoded
- **THEN** the version reads `limit_exceeded` with no pages, and is not reported as interrupted.

### Requirement: Media immutable derived crops

A derived image SHALL be produced from an immutable recipe naming the exact source version, digest, page and dimensions, with coordinates in the orientation-normalized source, and its output bytes, dimensions and decoder toolchain SHALL be retained. A recipe MAY also straighten by an angle of at most 15° and apply bounded light adjustments: contrast, gamma and sharpening that keep hue, and a white balance whose per-channel gains are bounded and scaled back so no saturated colour shifts more than 5° in hue. Hue is protected only where 8-bit pixels can carry it: a colour whose brightest channel or channel spread is below 16 levels has no hue protected, and the light adjustments MAY turn or erase it. A changed request SHALL create a new derivation rather than alter an old one.

#### Scenario: Crop then rotate

- **GIVEN** a retained photo with EXIF orientation
- **WHEN** a crop with one quarter turn is derived
- **THEN** the crop coordinates refer to the upright source, the output pixels are cropped then rotated, and the original version is unchanged.

#### Scenario: Rotated region

- **GIVEN** a `documentary-rotated-region/1` recipe for an oblique selection
- **WHEN** it is derived
- **THEN** the selection is extracted upright and the source image is not rotated.

#### Scenario: Restricted decoder

- **GIVEN** the decoder role
- **WHEN** it publishes derived bytes
- **THEN** it cannot edit drafts, links or attachment selections.

#### Scenario: Dark colour below the hue floor

- **GIVEN** a recipe with white balance on a photo with a warm cast and a near-black, fully saturated pixel of RGB 10, 4, 0
- **WHEN** it is derived
- **THEN** the white balance isn't held back for that pixel, whose brightest channel and channel spread are below 16 levels, and its hue may turn by more than 5°.

#### Scenario: Straightened, lit crop

- **GIVEN** a recipe with a quarter turn, −3.5° straightening and white balance on a photo of a resistor
- **WHEN** it is derived
- **THEN** the output is cut from the upright source, straightened without exposing unfilled corners, and the colour cast is reduced while the resistor's band colours shift at most 5° in hue.

### Requirement: Media orphan collection

Blob publication and collection SHALL take the same digest-level exclusion, so a failed publication MAY leave an unreferenced orphan but never a version that points to missing bytes. Collection SHALL remove only aged blobs with no committed reference, and SHALL never remove retained bytes, pins or history.

#### Scenario: Rollback during publication

- **GIVEN** a publisher whose transaction rolls back after writing bytes
- **WHEN** the collector later runs past the age cutoff
- **THEN** only that orphan is removed and every referenced blob remains readable.

#### Scenario: Recent cutoff

- **GIVEN** a collection request with a cutoff that is too recent
- **WHEN** it runs
- **THEN** it is refused and nothing is collected.

### Requirement: Media attachment selection

An operator SHALL select, decline or unset an original or derived version as a lot or Part attachment, as a versioned human choice refused for retired lots. Preparation SHALL freeze the selected versions, digests and destinations, and a later change to the current selection MUST NOT alter an approved plan.

#### Scenario: Retired lot

- **GIVEN** a lot retired by a split
- **WHEN** an attachment is selected for it or evidence is linked to it
- **THEN** the change is refused with `lot_retired`.

#### Scenario: Part attachment without the capability

- **GIVEN** a deployment with any supported capability
- **WHEN** a lot whose Part has a selected Part attachment is reviewed and prepared
- **THEN** both are accepted, and the plan attaches the file to that Part.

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

### Requirement: Media full-resolution crop source

Documentary crops and observation crops SHALL be cut only from the retained original or the full-resolution page decoded from it, and never from a rendition. Recipe and region coordinates SHALL continue to refer to the full-resolution, orientation-normalized page dimensions.

#### Scenario: Crop after renditions exist

- **GIVEN** a decoded photo whose page has renditions
- **WHEN** a documentary crop is derived or an observation region is cropped
- **THEN** the output pixels come from the full-resolution source at the requested coordinates: a full-size, unrotated observation crop has exactly the region's dimensions, a documentary crop has the output dimensions its recipe states, and a sized crop is that full-resolution cut downscaled.

#### Scenario: Coordinates unchanged

- **GIVEN** an observation region recorded against a page's full dimensions before this change
- **WHEN** its crop is requested after the page gains renditions
- **THEN** the crop is produced without `region_preview_mismatch`.

### Requirement: Media sized observation crops

An observation crop SHALL be requestable at the `thumb`, `card` or `view` size or at full resolution, cut from the full-resolution page and then downscaled to that long edge without upscaling. An unknown size SHALL be refused, and a request without a size SHALL return full resolution.

#### Scenario: Thumbnail crop

- **GIVEN** an observation whose region is 1800 × 1200 pixels of a photo
- **WHEN** its `thumb` crop is requested
- **THEN** a 320 × 213 image of exactly that region is returned.

#### Scenario: Small region

- **GIVEN** an observation whose region is 200 × 150 pixels
- **WHEN** its `card` crop is requested
- **THEN** the 200 × 150 region is returned unscaled.

#### Scenario: Region edited while shown

- **GIVEN** an observation crop shown on a mounted page
- **WHEN** the observation's region is edited
- **THEN** the page requests and shows the crop of the new region without a reload, and a request for the old region's revision is refused.

#### Scenario: Unknown size

- **GIVEN** an authorized observation crop
- **WHEN** it is requested with a size that is not `thumb`, `card`, `view` or `full`
- **THEN** the request is refused with 400 and no bytes are returned.

### Requirement: Media rendition backfill

Ready versions decoded before renditions existed SHALL gain renditions rendered from their retained page previews, without changing those previews' identifiers, dimensions or bytes, without operator action, delaying a new decode by at most one in-flight page backfill. Until a page has renditions, a requested size SHALL resolve to its full-resolution preview.

#### Scenario: Retained version upgraded

- **GIVEN** a ready version whose page has a full preview and no renditions
- **WHEN** the media worker runs
- **THEN** the page gains its renditions, and its `preview_id`, dimensions and preview bytes are unchanged.

#### Scenario: Request before backfill

- **GIVEN** a page that does not yet have renditions
- **WHEN** its `thumb` size is requested
- **THEN** the full-resolution preview is returned.

#### Scenario: Small page backfill settles

- **GIVEN** a retained version whose pages are all no larger than 320 pixels on their long edge
- **WHEN** the media worker runs repeatedly
- **THEN** the version is never selected for backfill, because no rendition is expected for it.

#### Scenario: Backfill interrupted

- **GIVEN** a backfill decode that is interrupted or fails
- **WHEN** the worker runs again
- **THEN** the page still has its full preview, no partial set of renditions is visible, and the version's decode state and version count are unchanged. The backfill is retried only after a backoff, up to a bounded number of attempts, so repeated polling cannot exhaust them at once.

#### Scenario: Renditions match the retained page

- **GIVEN** a retained page preview whose bytes no longer match its recorded digest or dimensions
- **WHEN** its backfill runs
- **THEN** no renditions are recorded for it, its existing preview is unchanged, and it is not selected again.

#### Scenario: Large retained page

- **GIVEN** a retained page preview of about 25 MiB from a 50-megapixel photo
- **WHEN** its backfill runs
- **THEN** its renditions are produced, even though the page is larger than the upload size limit.

#### Scenario: Concurrent workers

- **GIVEN** two media workers running at once
- **WHEN** both look for backfill work
- **THEN** each page is upgraded at most once, and neither worker's attempt is counted against the other.

#### Scenario: Other workspaces untouched

- **GIVEN** a media worker configured for one actor, target and target context, and a ready version in a batch bound to another
- **WHEN** the worker looks for backfill work
- **THEN** it never claims, recovers or publishes renditions for that version.

#### Scenario: Worker killed after claiming

- **GIVEN** a worker killed after claiming a page's backfill, with attempts remaining
- **WHEN** another worker runs after the claim has expired and its backoff has passed
- **THEN** the abandoned attempt is recorded as interrupted and the page is upgraded on a later attempt.

#### Scenario: Attempts exhausted

- **GIVEN** a page whose third backfill attempt was interrupted
- **WHEN** the media worker runs again
- **THEN** the page is not claimed again automatically, and every size keeps resolving to its full-resolution preview.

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

### Requirement: Media removed evidence

A removed evidence item SHALL keep its retained bytes and history. Only its thumbnail preview SHALL be served, to the operator, for "Deleted files" and the delete confirmation; its original, other previews and region crops SHALL be refused, and nothing of it SHALL reach agents or new processing inputs. Review projections SHALL omit observations on its versions. Edits that act on it (move, move of several files, link, attachment selection, derive, evidence note) SHALL be refused with `media_evidence_removed` (409) until it is restored. Ungrouping a group SHALL move its removed members to ungrouped too. A removed item SHALL NOT count as supporting evidence for a lot. Observations SHALL NOT be recorded or edited on a removed version, and the Examine lead's batch view SHALL omit observations on removed versions. Removed items SHALL keep counting towards the batch's 200-item capacity, so the snapshot bounds hold.

#### Scenario: Edit a removed file

- **GIVEN** a removed photo
- **WHEN** a request moves it to a group or selects it as an attachment
- **THEN** the request is refused with `media_evidence_removed` and nothing changes

#### Scenario: Original of a removed file

- **GIVEN** a removed photo
- **WHEN** its original or a region crop is requested
- **THEN** the request is refused, while its thumbnail still loads in "Deleted files"

#### Scenario: Observation on a removed photo

- **GIVEN** an Examine turn still running when its photo is removed
- **WHEN** it records an observation on that photo
- **THEN** the observation is refused with `media_evidence_removed` and no lot is linked to it

### Requirement: Media decodes wait for a busy decoder

A decode that finds the decoder busy with other work for its whole bounded wait SHALL NOT end `interrupted`, since nothing ran. Its command SHALL be deferred durably and taken again by a later worker run, and its version SHALL read `queued` until a decode runs. A decode that ran, or whose decoder failed otherwise, SHALL end as before. Waiting SHALL NOT take a second database connection per worker.

#### Scenario: Decoder busy throughout

- **GIVEN** an uploaded photo whose media worker finds the decoder busy with another worker's decode for its whole wait
- **WHEN** the worker stops waiting
- **THEN** the photo reads `queued`, not `interrupted`, and the next worker run decodes it to `ready`.

#### Scenario: A real failure after a busy reply

- **GIVEN** a decode whose decoder was busy at first and then failed without a result
- **WHEN** the worker records it
- **THEN** the version reads `interrupted`, as before, and is not taken again.

#### Scenario: One worker takes a deferred decode

- **GIVEN** a deferred decode and two media workers looking for work at once
- **WHEN** both claim
- **THEN** only one of them takes the deferred decode.

### Requirement: Bounded parallel processing of retained photos

Qualified hosts SHALL support two simultaneous independent photo decodes under one shared capacity limit. One-slot operation SHALL remain supported. Ordered uploads and revision checks, durable claim identity, per-job isolation, original evidence, and all-or-nothing publication SHALL be preserved. Saturation SHALL leave excess work eligible without allocating an additional decoder or failing a valid photo.

#### Scenario: Several photos in one batch

- **GIVEN** two available slots and three separately retained photos
- **WHEN** workers process that batch
- **THEN** two decodes can overlap, the third waits for capacity, and each result is published once against its own version even when the second finishes first.

#### Scenario: Competition and interruption

- **GIVEN** simultaneous decode, figure and backfill demand
- **WHEN** slots fill or a worker stops after claiming a command
- **THEN** aggregate use stays bounded, waiting work survives, an ambiguous claim retains its existing interruption policy, and unrelated work can finish without partial publication.

#### Scenario: Qualification under interactive load

- **GIVEN** matched runs with one and two slots on the same host using the design's mixed workload
- **WHEN** selecting the host default
- **THEN** two slots are enabled only if batch completion improves by at least 20%, interactive read p95 regresses by at most 10%, liveness p95 stays below one second, and all integrity and aggregate resource checks pass.

### Requirement: Datasheet page extracts

A retained PDF with a confirmed page range SHALL get a derived extract holding exactly those pages, in order, made by the media decoder. The decoder SHALL copy the pages without rendering them or running document scripts. The extract SHALL be a new immutable version beside the original, with its range and source digest recorded. An empty, inverted or out-of-range range, or a PDF the decoder can't open, SHALL fail with a named reason and leave the original selected as the whole datasheet.

#### Scenario: Three pages of a data book

- **GIVEN** a retained 190-page PDF and the confirmed range `140-142`
- **WHEN** the extract is derived
- **THEN** a three-page PDF is retained as a new version naming the original's digest and the range, and opening it shows those pages.

#### Scenario: Range past the end

- **GIVEN** a 12-page PDF and the range `10-14`
- **WHEN** the extract is requested
- **THEN** it fails with `page_range_out_of_bounds`, and the whole document stays the datasheet.

#### Scenario: A data book too long to preview

- **GIVEN** a retained 190-page PDF, over the decoder's 30-page preview limit
- **WHEN** the operator links it to a lot, cuts pages from it or chooses it whole as a datasheet
- **THEN** each is accepted without page previews, and the lot isn't held up as waiting for the file.

#### Scenario: What a page says of a long data book

- **GIVEN** the same PDF
- **WHEN** its Capture tile, its dialog or an evidence picker shows it
- **THEN** each says it is too long or too large to preview, and none says a preview couldn't be made or that the file failed.

#### Scenario: The page numbers of an extract

- **GIVEN** an extract of pages `140-142`
- **WHEN** its previews are shown
- **THEN** they are labelled page 140, 141 and 142, while evidence that cites one still names page 1, 2 or 3 of the extract.

#### Scenario: A page with a hidden layer

- **GIVEN** a retained PDF with a layer that is off by default
- **WHEN** a page that uses it is cut out
- **THEN** the extract still hides that layer when it is opened.

### Requirement: Datasheet copies fetched from a web address

The operator SHALL be able to fetch a Research datasheet URL as a retained PDF, under the research fetch policy's limits on hosts, redirects, size and time. The copy SHALL be kept only when its bytes are a PDF. A page that is HTML, a login wall or a viewer SHALL be refused and nothing retained. The retained copy SHALL record its URL and fetch time as its source, and be selectable as a datasheet like any other retained PDF.

#### Scenario: Fetch a datasheet

- **GIVEN** a Research datasheet URL that serves a PDF
- **WHEN** the operator chooses Fetch PDF
- **THEN** the PDF is retained with its URL and fetch time, and offered as the lot's datasheet for confirmation
- **AND** its dialog in Capture says where it was fetched from, with a link, and when.

#### Scenario: PDF served as another type

- **GIVEN** a URL that serves a PDF as `application/octet-stream`, or with no type
- **WHEN** the operator chooses Fetch PDF
- **THEN** the PDF is retained, since its bytes are one.

#### Scenario: The site is slow

- **GIVEN** a site that sends nothing for the whole of the fetch's time limit
- **WHEN** the operator chooses Fetch PDF
- **THEN** the record says the site took too long, and nothing is retained.

#### Scenario: The operator's page loses its connection

- **GIVEN** a fetch that finishes after the page lost its connection
- **WHEN** the operator tries the same fetch again
- **THEN** it answers with the copy already retained, and no second one is kept.

#### Scenario: URL serves a viewer page

- **GIVEN** a URL that answers with HTML
- **WHEN** the operator chooses Fetch PDF
- **THEN** nothing is retained, and the record says the address doesn't serve a PDF.

#### Scenario: One of the server's own names can't be looked up

- **GIVEN** the app's or InvenTree's own host name doesn't resolve, so the address can't be compared with it
- **WHEN** the operator chooses Fetch PDF
- **THEN** nothing is asked of the site, the record blames the server and not the site, and the log names the host.

### Requirement: Advice about a datasheet fits its file

Text telling the operator to choose, attach, cut or fetch a datasheet SHALL fit what preparation then does with it. A PDF over 10 MiB SHALL be called too large for InvenTree, with cutting its pages as the way on, and never be offered whole. The advice SHALL name the Part's attachment, and SHALL say to confirm the Part first when there is none.

#### Scenario: A long data book over 10 MiB

- **GIVEN** a 12 MiB PDF too long to preview
- **WHEN** the operator opens it in Capture
- **THEN** it says the whole file is over 10 MiB and to cut out the pages needed.

#### Scenario: A proposed Part

- **GIVEN** an AI lot with no Part, whose Research found only a datasheet address
- **WHEN** its record is shown
- **THEN** it offers Fetch PDF, and says to confirm the Part and then choose the PDF as the Part's attachment.

#### Scenario: A confirmed Part before anything is fetched

- **GIVEN** a confirmed Part whose Research found only a datasheet address
- **WHEN** its record is shown
- **THEN** it says to use Fetch PDF on this record, then choose the PDF as the attachment under "Edit shared Part" in Lots, or choose none there.

#### Scenario: A cut that failed and was tried again

- **GIVEN** cutting pages `300-302` of a file failed
- **WHEN** the operator asks for any other cut of that file, such as `140-142`
- **THEN** the earlier failure is no longer shown, whatever becomes of the new cut.

### Requirement: Delete confirms a current removal impact

A delete request SHALL carry the removal impact it was confirmed against, as part of its idempotency identity. An exact retry of a committed delete SHALL return its receipt. For a new delete, under its lock, the server SHALL recompute the impact and refuse, with nothing removed, if it differs. The browser SHALL enable Delete only while the removal-impact read it shows is current after the latest relevant hint.

#### Scenario: Relink changes the impact

- **GIVEN** a delete dialog showing that removing a photo leaves no lot without evidence
- **WHEN** a lot is relinked in another tab so that the photo becomes its only supporting evidence, and the operator confirms before the hint arrives
- **THEN** the server refuses the delete as stale, and nothing is removed.

#### Scenario: Retry after a lost response

- **GIVEN** a committed delete whose response was lost
- **WHEN** the browser retries with the same key and confirmed impact
- **THEN** the server returns the original receipt without recomputing the impact; the same key with a different confirmed impact is refused as a conflict.

#### Scenario: Retry of a delete that never arrived

- **GIVEN** a retained delete whose outcome is unknown, which the server never received
- **WHEN** the operator retries it after a lot's evidence changed what it would do
- **THEN** the server refuses it, nothing is removed, and the browser says that what it would do changed; if nothing changed, the files are removed.

#### Scenario: Impact unchanged

- **GIVEN** a delete dialog whose impact is still current
- **WHEN** the operator confirms
- **THEN** the photo is removed as before.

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
