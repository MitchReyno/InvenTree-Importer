## MODIFIED Requirements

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

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, tagged stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and attachment metadata for a Part, stock item, manufacturer part, supplier part or company. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- on the owned fake, the media plan's stock attachment by key, its file, and its lookup by artifact ID;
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

### Requirement: Target development profiles

The development launcher SHALL default to the owned mock inventory and select the local or an external InvenTree only from explicit settings: `INTAKE_USE_LOCAL_INVENTREE=true` selects the local development InvenTree and `INTAKE_INVENTREE_URL` selects an external server. `INTAKE_USE_MOCK_INVENTREE=true` SHALL select the mock even when local or external settings are present. `INTAKE_INVENTREE_READ_ONLY` SHALL default to false for the mock and true otherwise.

The local development InvenTree with `INTAKE_INVENTREE_READ_ONLY=false` SHALL be provisioned as a designated writable target using the local stack's writer token, and SHALL start an apply runner. External targets and read-only targets MUST start no apply worker and receive no executor deployment from the launcher; an external server becomes writable only through designation. Local and external targets start no fake inventory service.

The mock SHALL be provisioned on `owned-fake-effects/5` in a new namespace. Development setup MUST NOT migrate a retained mock namespace whose runner holds an earlier effects capability; such a namespace fails setup's normal validation (`invalid_dev_profile`), and the developer starts with a fresh namespace.

#### Scenario: External read-only target

- **GIVEN** `INTAKE_INVENTREE_URL` set to a canonical HTTP(S) server origin without path, userinfo, query or fragment, and a printable `INTAKE_INVENTREE_TOKEN`
- **WHEN** `pnpm dev` starts
- **THEN** the token reaches only the API process, is not saved in retained state, and the namespace is bound to the origin and credential reference so changing either selects a different default namespace.

#### Scenario: Derived credential reference

- **GIVEN** an external URL and no `INTAKE_CREDENTIAL_REF`
- **WHEN** the launcher resolves the target
- **THEN** the credential reference is `inventree_` followed by the URL's host name, without the port, with characters outside `[A-Za-z0-9_-]` replaced by `_`, truncated to 128 characters; an explicit valid `INTAKE_CREDENTIAL_REF` is used instead.

#### Scenario: Local development InvenTree

- **GIVEN** `INTAKE_USE_LOCAL_INVENTREE=true`
- **WHEN** the launcher starts
- **THEN** it reads only from `http://127.0.0.1:4320` with the view-only reader token from private state, binds the namespace to the local instance ID, and refuses any supplied URL, credential reference, token or admin URL.

#### Scenario: Writable local development InvenTree

- **GIVEN** `INTAKE_USE_LOCAL_INVENTREE=true` and `INTAKE_INVENTREE_READ_ONLY=false`
- **WHEN** `pnpm dev` starts
- **THEN** reads still use the reader token. The local writer token is used only to designate and in the apply runner's private configuration. The deployment is designated for `http://127.0.0.1:4320` with `inventree-effects/2`, and the runner starts.

#### Scenario: Mock takes precedence

- **GIVEN** `INTAKE_USE_MOCK_INVENTREE=true` together with `INTAKE_USE_LOCAL_INVENTREE=true` or an external URL
- **WHEN** the launcher resolves the target
- **THEN** it selects the mock, ignores the local and external settings, and names the ignored settings in its startup output.

#### Scenario: Mock explicitly disabled without a server

- **GIVEN** `INTAKE_USE_MOCK_INVENTREE=false` and neither the local switch nor a URL
- **WHEN** the launcher resolves the target
- **THEN** it refuses with `inventree_server_required`.

#### Scenario: Read-only mock

- **GIVEN** the mock target and `INTAKE_INVENTREE_READ_ONLY=true`
- **WHEN** `pnpm dev` starts
- **THEN** the fake inventory serves reads, the API receives no executor deployment and no apply worker starts, so preparation cannot authorize an effect; the retained mock namespace is the same one the writable mock uses.

#### Scenario: Writes to a real server

- **GIVEN** an external target and `INTAKE_INVENTREE_READ_ONLY=false`
- **WHEN** the launcher resolves the target
- **THEN** it refuses with `inventree_writes_need_designation` before any setup, naming the designation command.

#### Scenario: Owned fake target label

- **GIVEN** the writable mock, the writable local development InvenTree, a designated external server, or any read-only target, the mock included
- **WHEN** connection status is read
- **THEN** `target.kind` is `owned_test` for the mock, `configured` otherwise, and `target.writes` is `owned_test`, `local_inventree`, `designated_server` or `none` respectively.

#### Scenario: Incomplete external settings

- **GIVEN** a URL without a token, a token without a URL, a non-origin URL, an invalid credential reference, or both the local switch and a URL without the mock override
- **WHEN** the launcher resolves the target
- **THEN** it refuses with a fixed error code that does not include the supplied values; the local switch with a URL fails with `conflicting_development_target_settings`.

#### Scenario: Profile selection

- **GIVEN** no inventory settings, `INTAKE_USE_LOCAL_INVENTREE=true`, or `INTAKE_INVENTREE_URL` with a token
- **WHEN** the launcher resolves the target
- **THEN** it selects the mock, the local development InvenTree or the external server respectively, and passes the child processes the same internal target values (`fake`, `local-inventree`, `read-only`) as before, so existing namespaces stay bound.

### Requirement: Designation creates one bound deployment

A successful designation SHALL create the deployment, the private external gate and then its enabled activation, published last, bound to the target and context, the exact origin, the writer user's identity, and the build and capability.

A second designation for the same target SHALL be refused while a deployment for it still holds write authority.

#### Scenario: Designate the local development InvenTree

- **GIVEN** the local stack at `http://127.0.0.1:4320` with its `intake-writer` token
- **WHEN** designation runs
- **THEN** it reads the API version and the token's user and roles, and creates one `inventree-effects/2` deployment with an enabled activation bound to that origin and user.

#### Scenario: Designating again

- **GIVEN** a designated target whose deployment has a queued run
- **WHEN** designation runs again for that target
- **THEN** it refuses with `designation_exists` and changes nothing.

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
