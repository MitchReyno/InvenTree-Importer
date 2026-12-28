# Capability delta

## ADDED Requirements

### Requirement: Category list read

The transport SHALL accept a `list_categories` read with the bounds of the other catalogue list reads: a fixed path, `ordering=name`, an always-present `limit` of 1–100, an `offset` of at most 10,000 and an optional search of at most 100 characters without control characters. It SHALL take no other filter, so it covers the whole category tree.

#### Scenario: Searching the tree

- **GIVEN** a `list_categories` read with a limit of 50 and the search "diode"
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed category path with exactly the limit, offset, ordering and search

#### Scenario: Another filter

- **GIVEN** a `list_categories` read without a limit, or carrying a control character in its search
- **WHEN** it is requested
- **THEN** it is refused before any request is sent

## MODIFIED Requirements

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and Part or stock attachment metadata. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- on the owned fake, the media plan's stock attachment by key, its file, and its lookup by artifact ID;
- the `list_locations`, `list_supplier_companies` and `list_categories` list reads;
- the Match search reads in "Match search reads";
- the server identity reads (API root, current user and current user's roles) and the one-row Part list, used for connection health, token checks and designation;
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
