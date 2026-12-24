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

#### Scenario: A page with a hidden layer

- **GIVEN** a retained PDF with a layer that is off by default
- **WHEN** a page that uses it is cut out
- **THEN** the extract still hides that layer when it is opened.

### Requirement: Datasheet copies fetched from a web address

The operator SHALL be able to fetch a Research datasheet URL as a retained PDF, under the research fetch policy's limits on hosts, redirects, size and time. The copy SHALL be kept only when its bytes are a PDF. A page that is HTML, a login wall or a viewer SHALL be refused and nothing retained. The retained copy SHALL record its URL and fetch time as its source, and be selectable as a datasheet like any other retained PDF.

#### Scenario: Fetch a datasheet

- **GIVEN** a Research datasheet URL that serves a PDF
- **WHEN** the operator chooses Fetch PDF
- **THEN** the PDF is retained with its URL and fetch time, and offered as the lot's datasheet for confirmation.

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
