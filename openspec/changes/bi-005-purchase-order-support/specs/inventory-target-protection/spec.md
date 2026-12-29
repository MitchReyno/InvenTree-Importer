# Capability delta

## ADDED Requirements

### Requirement: Purchase order sends are fixed

An order's sends SHALL be only: create one order, create one line, add one note, issue, receive one line, complete, and attach one file. A line SHALL always refuse merging and automatic pricing, and a receive SHALL always carry the lot's own key. Nothing SHALL edit, hold, cancel or delete an order or line, or complete one with lines outstanding.

#### Scenario: Receive without a key

- **GIVEN** a receive with no barcode, or with two lines
- **WHEN** it is requested
- **THEN** it is refused before any request is sent

#### Scenario: Accepting an incomplete order

- **GIVEN** a completion that accepts outstanding lines
- **WHEN** it is requested
- **THEN** it is refused before any request is sent

## MODIFIED Requirements

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, tagged stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and attachment metadata for a Part, stock item, manufacturer part, supplier part, company or purchase order. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- on the owned fake, the media plan's stock attachment by key, its file, and its lookup by artifact ID;
- the `list_locations`, `list_supplier_companies` and `list_categories` list reads;
- the manufacturer part and supplier part list reads for one Part, the attachment list read for one Part, stock item, manufacturer part, supplier part, company or purchase order, the category list read for one parent or the top level, the parameter template search read, and the company list read by name without a role filter, each bounded like the other list reads;
- one Part's stock created since a given day, newest first, in pages of at most 25;
- the Match search reads in "Match search reads";
- the server identity reads (API root, current user and current user's roles) and the one-row Part list, used for connection health, token checks and designation;
- one purchase order or one order line by primary key, the orders with one of the app's own order tags, one supplier's orders by a search, and one order's lines, each list bounded like the other list reads;
- one of the four global settings `PURCHASEORDER_AUTO_COMPLETE`, `PURCHASEORDER_CONVERT_CURRENCY`, `PURCHASEORDER_REQUIRE_RESPONSIBLE` and `INVENTREE_DEFAULT_CURRENCY`;
- the barcode scan of one run's own `bi1:` attribution key. That scan is a `POST /api/barcode/` with only that key in its body. It is classed as a read because it changes no inventory record, though the server may keep a scan-history row.

It MUST NOT accept a raw URL, path or HTTP action, or a barcode scan of any other value.

#### Scenario: Bounded list read

- **GIVEN** a `list_locations`, `list_supplier_companies` or `list_categories` read with `limit` 1–100, `offset` at most 10,000 and an optional search of at most 100 characters without control characters
- **WHEN** it is sent
- **THEN** the request uses the fixed path with `ordering=name` and an always-present limit, and a caller timeout may only shorten the five-second deadline.

#### Scenario: Non-semantic or malformed read

- **GIVEN** an unknown operation kind, a zero, negative, non-decimal or out-of-range PK, an over-limit page, an attachment path outside same-origin `/media/attachments/` or a Part image path outside same-origin `/media/part_images/`
- **WHEN** the read is requested
- **THEN** it is refused before any request is sent.

#### Scenario: Barcode scan of a foreign value

- **GIVEN** a barcode scan request whose value is not a well-formed `bi1:` key, or carries any body field besides `barcode`
- **WHEN** it is requested
- **THEN** it is refused before any request is sent.

#### Scenario: Tagged stock read

- **GIVEN** a confirmed stock item whose tags step needs confirming
- **WHEN** the tagged stock read is requested for its PK
- **THEN** it reads that item with `tags=true` at the fixed stock path, and no other query is accepted.

#### Scenario: Setting outside the list

- **GIVEN** a read of any other global setting, or an order tag the app didn't make
- **WHEN** it is requested
- **THEN** it is refused before any request is sent.

### Requirement: Target effect capability gating

Each effects send, and each stock attachment of the media plan, SHALL require a capability whose manifest admits its kind, held by the profile that sends it. The stock plan's create, which predates capabilities, SHALL be sent only by an `owned-disposable` profile.

- Owned-fake capabilities (`owned-fake-media/1`, `owned-fake-effects/1` to `/5`) SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/` capabilities SHALL be held only by `designated-inventree` profiles.
- The kinds each manifest admits:
  - location and company creation: `owned-fake-effects/2` and later, and every `inventree-effects/` version;
  - Part, parameter, manufacturer, supplier, stock and Part attachment effects: every effects capability;
  - stock attachments: `owned-fake-media/1`, `owned-fake-effects/4` and later, and every `inventree-effects/` version;
  - Part image and gaps fill effects: `owned-fake-effects/3` and later, and every `inventree-effects/` version;
  - the stock barcode link: `owned-fake-effects/4` and later, and every `inventree-effects/` version;
  - catalogue creation, stock tags and details, and existing-Part changes: `owned-fake-effects/5` and `inventree-effects/2`;
  - purchase orders, their lines, notes and attachments, issuing, receiving and completing, and a stock create that names an order: `owned-fake-effects/5` and `inventree-effects/2`;
  - attachments on manufacturer parts, supplier parts and companies (datasheets and provenance), and generated provenance attachments on Parts and stock: `owned-fake-effects/5` and `inventree-effects/2`.

A missing capability, or a capability held by the wrong profile kind, MUST refuse the send before transport.

#### Scenario: Record create under the first effects version

- **GIVEN** an owned loopback profile with `owned-fake-effects/1`
- **WHEN** a location or company create is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Gaps fill without the third effects version

- **GIVEN** an owned loopback profile with `owned-fake-effects/2`
- **WHEN** a gaps fill or Part image effect is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Owned-fake capability on a designated profile

- **GIVEN** a `designated-inventree` profile configured with `owned-fake-effects/4`
- **WHEN** any send is attempted
- **THEN** it is refused before transport, because owned-fake capabilities never authorize a write to a designated server.

#### Scenario: Barcode link before the fourth effects version

- **GIVEN** an owned loopback profile with `owned-fake-effects/3`
- **WHEN** a stock barcode link is attempted
- **THEN** it is refused before transport.

#### Scenario: Category create on the first designated version

- **GIVEN** a `designated-inventree` profile with `inventree-effects/1`
- **WHEN** a category create or a stock tags update is attempted
- **THEN** it is refused before transport.

#### Scenario: Company attachment without the fifth version

- **GIVEN** a `designated-inventree` profile with `inventree-effects/1`
- **WHEN** a provenance upload to a company is attempted
- **THEN** it is refused before transport.

#### Scenario: Order without the fifth version

- **GIVEN** a `designated-inventree` profile with `inventree-effects/1`
- **WHEN** a purchase order create or a receive is attempted
- **THEN** it is refused before transport.

### Requirement: Stock item notes are created and read back only

The transport SHALL accept one read of a note by its ID, bounded like the other record reads, and one send that creates a note on one stock item or one purchase order. The send SHALL need a capability that admits it: `owned-fake-effects/5` or `inventree-effects/2`. No other note request SHALL be accepted, including one that changes or deletes a note.

#### Scenario: Note create under the fourth version

- **GIVEN** a designated profile with `inventree-effects/1`
- **WHEN** a note create is attempted
- **THEN** it is refused before transport.

#### Scenario: Note change

- **GIVEN** any profile
- **WHEN** a change to an existing note is attempted
- **THEN** it is refused before transport.
