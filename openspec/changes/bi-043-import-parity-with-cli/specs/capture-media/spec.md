## ADDED Requirements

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
