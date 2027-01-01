## MODIFIED Requirements

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, tagged stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and attachment metadata for a Part, stock item, manufacturer part, supplier part or company. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- the `list_locations`, `list_supplier_companies` and `list_categories` list reads;
- the manufacturer part and supplier part list reads for one Part, the attachment list read for one Part, stock item, manufacturer part, supplier part or company, the category list read for one parent or the top level, the parameter template search read, and the company list read by name without a role filter, each bounded like the other list reads;
- one Part's stock created since a given day, newest first, in pages of at most 25;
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

#### Scenario: Tagged stock read

- **GIVEN** a confirmed stock item whose tags step needs confirming
- **WHEN** the tagged stock read is requested for its PK
- **THEN** it reads that item with `tags=true` at the fixed stock path, and no other query is accepted.

### Requirement: Target effect capability gating

Each effects send SHALL require a capability whose manifest admits its kind, held by the profile that sends it. The capabilities are `owned-fake-effects/4`, `owned-fake-effects/5`, `inventree-effects/1` and `inventree-effects/2`.

- `owned-fake-effects/` capabilities SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/` capabilities SHALL be held only by `designated-inventree` profiles.
- The kinds each manifest admits:
  - Part, parameter, manufacturer, supplier, stock, location and company creation, Part and stock attachments, Part images, gaps fills and the stock barcode link: every capability;
  - catalogue creation, stock tags and details, and existing-Part changes: `owned-fake-effects/5` and `inventree-effects/2`;
  - attachments on manufacturer parts, supplier parts and companies (datasheets and provenance), and generated provenance attachments on Parts and stock: `owned-fake-effects/5` and `inventree-effects/2`.

A missing capability, or a capability held by the wrong profile kind, MUST refuse the send before transport.

#### Scenario: Record create under the first effects version

- **GIVEN** an owned loopback profile configured with `owned-fake-effects/1`, which is not a capability
- **WHEN** a location or company create is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Gaps fill without the third effects version

- **GIVEN** an owned loopback profile with no capability
- **WHEN** a gaps fill or Part image effect is attempted
- **THEN** it is refused before transport and no request reaches any target.

#### Scenario: Owned-fake capability on a designated profile

- **GIVEN** a `designated-inventree` profile configured with `owned-fake-effects/4`
- **WHEN** any send is attempted
- **THEN** it is refused before transport, because owned-fake capabilities never authorize a write to a designated server.

#### Scenario: Barcode link before the fourth effects version

- **GIVEN** an owned loopback profile configured with `owned-fake-effects/3`, which is not a capability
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

### Requirement: Target writes only to owned or designated targets

The inventory transport SHALL refuse every mutation call unless its profile names a nonempty protected-origin deny set that excludes the destination, and either:

- the profile is `owned-disposable` and targets an HTTP origin on literal `127.0.0.1`; or
- the profile is `designated-inventree` and targets exactly the origin its deployment was designated for.

A designated origin SHALL be either the local development InvenTree origin `http://127.0.0.1:4320` or an HTTPS origin. For a designated profile, the destination and the protected set SHALL be compared by exact origin, never by loopback grouping. A refused mutation MUST fail with `mutation_target_refused` before any request is sent.

#### Scenario: Owned fake accepts one write

- **GIVEN** an `owned-disposable` profile for `http://127.0.0.1:<port>` with a nonempty protected set that does not include it
- **WHEN** the apply process sends one retained stock request
- **THEN** exactly one POST reaches the owned fake.

#### Scenario: Designated server accepts one write

- **GIVEN** a `designated-inventree` profile whose origin equals its deployment's designated HTTPS origin, with a nonempty protected set that does not include it
- **WHEN** the apply process sends one stock create
- **THEN** exactly one POST reaches that origin.

#### Scenario: Protected, DNS or public destination

- **GIVEN** a `protected-read-only` profile, an empty protected set, an undesignated DNS name, LAN or public origin, or a destination grouped with a protected origin
- **WHEN** a stock, Part, parameter, company, location or attachment send is attempted
- **THEN** it fails before the transport is called and the protected endpoint records no request.

#### Scenario: Designated profile aimed elsewhere

- **GIVEN** a `designated-inventree` profile for `https://inventory.example` and a call whose destination is `https://other.example`, an HTTP form of the designated host, or the designated host on another port
- **WHEN** a send is attempted
- **THEN** it fails with `mutation_target_refused` before transport.

#### Scenario: Local designated server beside the app

- **GIVEN** a `designated-inventree` profile for `http://127.0.0.1:4320` whose protected set holds the app's and the fake's loopback origins on other ports
- **WHEN** a send to `http://127.0.0.1:4320` is attempted, and then a send to `http://localhost:4320`
- **THEN** the first reaches the local server, and the second is refused before transport.

### Requirement: Target protected loopback grouping

Protected-host classification SHALL use the WHATWG-canonical hostname without its terminal dot and SHALL group `localhost`, IPv4 `127.0.0.0/8`, IPv6 `::1` and IPv4-mapped IPv6 `127.0.0.0/8` as one host across all ports. It MUST NOT resolve DNS or widen the set of writable destinations.

#### Scenario: Loopback alias of a protected origin

- **GIVEN** a protected origin spelled `localhost.`, `127.0.0.2`, `127.1`, `[::1]` or an IPv4-mapped `[::ffff:127.0.0.1]`, on the destination's port or another port
- **WHEN** an owned-disposable write targets `http://127.0.0.1:<port>`
- **THEN** the write is refused with `mutation_target_refused` before transport, because any protected loopback spelling denies the whole loopback group.

#### Scenario: Loopback alias as the destination

- **GIVEN** an owned-disposable profile whose destination is `localhost.`, `[::1]`, `[::ffff:127.0.0.1]` or `127.0.0.2`
- **WHEN** a write is attempted
- **THEN** it is refused, because only literal `127.0.0.1` HTTP origins are writable.

#### Scenario: Nearby addresses stay distinct

- **GIVEN** a protected loopback origin
- **WHEN** the protected origin is instead `126.255.255.255`, `128.0.0.1`, their IPv4-mapped forms or `localhost.invalid`
- **THEN** it is not treated as a loopback alias, and an owned write to `127.0.0.1` proceeds with exactly one request.
