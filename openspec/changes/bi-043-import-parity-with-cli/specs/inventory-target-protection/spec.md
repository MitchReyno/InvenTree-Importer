## MODIFIED Requirements

### Requirement: Target effect capability gating

Each mutation kind SHALL require a capability whose manifest admits that kind, held by the profile that sends it.

- Owned-fake capabilities (`owned-fake-media/1`, `owned-fake-effects/1` to `/5`) SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/` capabilities SHALL be held only by `designated-inventree` profiles.
- The kinds each manifest admits:
  - location and company creation: `owned-fake-effects/2` and later, and every `inventree-effects/` version;
  - Part, parameter, manufacturer, supplier, stock and Part attachment effects: every effects capability;
  - stock attachments: `owned-fake-media/1`, `owned-fake-effects/4` and later, and every `inventree-effects/` version;
  - Part image and gaps fill effects: `owned-fake-effects/3` and later, and every `inventree-effects/` version;
  - the stock barcode link: `owned-fake-effects/4` and later, and every `inventree-effects/` version;
  - catalogue creation, stock tags and details, and existing-Part changes: `owned-fake-effects/5` and `inventree-effects/2`;
  - attachments on manufacturer parts, supplier parts and companies (datasheets, provenance and the import archive), and generated provenance attachments on Parts and stock: `owned-fake-effects/5` and `inventree-effects/2`.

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

#### Scenario: Archive upload without the fifth version

- **GIVEN** a `designated-inventree` profile with `inventree-effects/1`
- **WHEN** an attachment upload to a company is attempted
- **THEN** it is refused before transport.

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads with a validated positive primary key no larger than the signed 64-bit maximum. The reads are Part, tagged Part, location, stock, tagged stock, category, parameter template, category parameter, Part parameter, company, manufacturer part, supplier part, and attachment metadata or file for a Part, stock item, manufacturer part, supplier part or company. It SHALL also accept:

- the `list_locations` and `list_supplier_companies` list reads;
- the manufacturer part and supplier part list reads for one Part, the attachment list read for one manufacturer part, the category list read for one parent or the top level, the parameter template search read, and the company list read by name without a role filter, each bounded like the other list reads;
- the Match search reads in "Match search reads";
- the server identity reads (API root, current user and current user's roles) used to designate a server;
- the barcode scan of one run's own `bi1:` attribution key. That scan is a `POST /api/barcode/` with only that key in its body. It is classed as a read because it changes no inventory record, though the server may keep a scan-history row.

It MUST NOT accept a raw URL, path or HTTP action, or a barcode scan of any other value.

#### Scenario: Bounded list read

- **GIVEN** a `list_locations` or `list_supplier_companies` read with `limit` 1–100, `offset` at most 10,000 and an optional search of at most 100 characters without control characters
- **WHEN** it is sent
- **THEN** the request uses the fixed path with `ordering=name` and an always-present limit, and a caller timeout may only shorten the five-second deadline.

#### Scenario: Non-semantic or malformed read

- **GIVEN** an unknown operation kind, a zero, negative, non-decimal or out-of-range PK, an over-limit page or an attachment path outside same-origin `/media/attachments/`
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

## ADDED Requirements

### Requirement: Designation on the fifth version

Designation SHALL provision an `inventree-effects/2` deployment for a target with no designation. A target already designated on `inventree-effects/1` MUST NOT be moved to `/5` in place: designating it again SHALL refuse with `designation_exists`, creating nothing. It reaches `/5` only after the intake database holding its designation is wiped and it is designated again.

#### Scenario: New designation on the fifth version

- **GIVEN** a target with no designation and a server that passes designation's checks
- **WHEN** the operator designates it
- **THEN** one `inventree-effects/2` deployment and its designation row are created.

#### Scenario: Target designated on the fourth version

- **GIVEN** a target designated on `inventree-effects/1`
- **WHEN** the operator designates it again
- **THEN** it refuses with `designation_exists`, creates nothing, and the target stays on `/4` until its intake database is wiped.
