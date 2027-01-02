# inventory-target-protection Specification

## Purpose

Keep every configured InvenTree target read-only from Bench Intake unless it is an owned disposable loopback fake or a server the operator has designated as writable, so development, tests and read-only profiles can never create, change or retry a remote inventory effect on any other server.

## Requirements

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

### Requirement: Target single send without retry or redirect

Each transport call SHALL emit at most one HTTP request, with no proxy discovery, retry or redirect following, and a deadline of at most five seconds, except that the two read-only connection-health requests using the active credential (API root and protected parts probe) SHALL allow ten seconds. A 3xx response MUST be refused as `target_redirect_refused` with its body discarded.

#### Scenario: Server answers 421

- **GIVEN** a controlled owned endpoint that answers an authorized POST with HTTP 421
- **WHEN** the call completes
- **THEN** the endpoint observed exactly one POST, unlike a Fetch implementation that would replay it.

#### Scenario: Redirect toward a protected sink

- **GIVEN** an owned endpoint that redirects to a protected controlled sink
- **WHEN** a read or write is made
- **THEN** the call fails with `target_redirect_refused` and the sink receives nothing.

#### Scenario: Health exception is confined to active credential observations

- **WHEN** the server checks an active target whose valid response takes nine seconds
- **THEN** the health read may succeed while candidate-token verification, catalogue and execution requests remain bounded by five seconds.

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, tagged stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and attachment metadata for a Part, stock item, manufacturer part, supplier part, company or purchase order. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- the `list_locations`, `list_supplier_companies`, `list_manufacturer_companies`, `list_categories` and `list_parameter_templates` list reads;
- the manufacturer part and supplier part list reads for one Part, the attachment list read for one Part, stock item, manufacturer part, supplier part, company or purchase order, the category list read for one parent or the top level, the parameter template search read, and the company list read by name without a role filter, each bounded like the other list reads;
- one Part's stock created since a given day, newest first, in pages of at most 25;
- the Match search reads in "Match search reads";
- the server identity reads (API root, current user and current user's roles) and the one-row Part list, used for connection health, token checks and designation;
- one purchase order or one order line by primary key, the orders with one of the app's own order tags, one supplier's orders by a search, and one order's lines, each list bounded like the other list reads;
- one of the four global settings `PURCHASEORDER_AUTO_COMPLETE`, `PURCHASEORDER_CONVERT_CURRENCY`, `PURCHASEORDER_REQUIRE_RESPONSIBLE` and `INVENTREE_DEFAULT_CURRENCY`;
- the barcode scan of one run's own `bi1:` attribution key. That scan is a `POST /api/barcode/` with only that key in its body. It is classed as a read because it changes no inventory record, though the server may keep a scan-history row.

It MUST NOT accept a raw URL, path or HTTP action, or a barcode scan of any other value.

#### Scenario: Bounded list read

- **GIVEN** a `list_locations`, `list_supplier_companies` or `list_categories` read with `limit` 1–100, `offset` at most 10,000 and an optional search of at most 100 characters without ASCII control characters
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

### Requirement: Target binding enforcement

Every transport call SHALL name the target and context its profile was built for, and server routes that read the target SHALL check the database's current target context before the read and again before publishing its result. A mismatched binding MUST fail before network traffic, and a rotated context MUST make the request fail with `target_context_changed` (HTTP 409).

#### Scenario: Wrong binding

- **GIVEN** a transport built for one target and context
- **WHEN** a call names a different target or context
- **THEN** it fails with `target_binding_mismatch` and sends nothing.

#### Scenario: Context rotates during a read

- **GIVEN** a catalogue or connection read in flight
- **WHEN** the target's current context changes before the result is published
- **THEN** the late result is discarded with `target_context_changed`, and the next request is refused before any target traffic.

### Requirement: Target effect capability gating

Each effects send SHALL require a capability held by the kind of profile that sends it. A capability admits every kind of effect, including purchase orders, their lines, notes and attachments, issuing, receiving and completing, and a stock create that names an order.

- `owned-fake-effects/5` SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/2` SHALL be held only by `designated-inventree` profiles.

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

- **GIVEN** a `designated-inventree` profile configured with `owned-fake-effects/5`
- **WHEN** any send is attempted
- **THEN** it is refused before transport, because an owned-fake capability never authorizes a write to a designated server.

#### Scenario: Barcode link before the fourth effects version

- **GIVEN** an owned loopback profile configured with `owned-fake-effects/3`, which is not a capability
- **WHEN** a stock barcode link is attempted
- **THEN** it is refused before transport.

#### Scenario: Category create on the first designated version

- **GIVEN** a `designated-inventree` profile configured with `inventree-effects/1`, which is not a capability
- **WHEN** a category create or a stock tags update is attempted
- **THEN** it is refused before transport.

#### Scenario: Company attachment without the fifth version

- **GIVEN** a `designated-inventree` profile with no capability
- **WHEN** a provenance upload to a company is attempted
- **THEN** it is refused before transport.

#### Scenario: Order without a capability

- **GIVEN** a `designated-inventree` profile with no capability
- **WHEN** a purchase order create or a receive is attempted
- **THEN** it is refused before transport.

### Requirement: Target web process read-only transport

The web API SHALL build its inventory transport only from server configuration as a read-only profile, accepting no browser-supplied origin, credential or action. Mutation capability SHALL exist only in the separately launched apply runner. The runner MUST refuse any profile that is neither an owned literal-loopback target nor a `designated-inventree` profile matching an active designation.

#### Scenario: Read origin configured for the web API

- **GIVEN** `INTAKE_READ_ORIGIN` and a configured development key
- **WHEN** the web API starts
- **THEN** capture, catalogue, header and preparation reads use the read-only transport, and any send through it is refused.

#### Scenario: Runner configured for a real server

- **GIVEN** a runner configuration whose profile is neither owned-disposable loopback HTTP nor `designated-inventree`, has no protected origins, or names an origin, target or capability that differs from its deployment's designation
- **WHEN** the apply runner starts
- **THEN** it refuses with `apply_runner_profile_refused` and receives no write closure.

#### Scenario: Web transport profile

- **GIVEN** the web API is started with a read origin, including a designated writable one
- **WHEN** its transport is constructed
- **THEN** the profile is `protected-read-only` and its protected set includes that read origin, so it cannot be used for a write even toward its own target.

### Requirement: Target development profiles

The development launcher SHALL default to the owned mock inventory and select the local or an external InvenTree only from explicit settings: `INTAKE_USE_LOCAL_INVENTREE=true` selects the local development InvenTree and `INTAKE_INVENTREE_URL` selects an external server. `INTAKE_USE_MOCK_INVENTREE=true` SHALL select the mock even when local or external settings are present. `INTAKE_INVENTREE_READ_ONLY` SHALL default to false for the mock and true otherwise.

The local development InvenTree with `INTAKE_INVENTREE_READ_ONLY=false` SHALL be provisioned as a designated writable target using the local stack's writer token, and SHALL start an apply runner. Read-only targets, and external targets that are not a designated live app, MUST start no apply worker and receive no executor deployment from the launcher. Local and external targets start no fake inventory service.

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

#### Scenario: Writes to a real server without complete live app settings

- **GIVEN** an external target, `INTAKE_INVENTREE_READ_ONLY=false`, and a live app setting that is missing or wrong
- **WHEN** the launcher resolves the target
- **THEN** it refuses with `inventree_writes_need_designation` before any setup, naming each such setting and the designation command.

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

### Requirement: Match search reads

The transport SHALL add bounded Match list reads: `search_parts`, `list_manufacturer_parts`, `list_supplier_parts`, `list_stock`, `list_part_parameters`, `list_part_attachments` and `list_category_parameters`. Each SHALL use a fixed path, a fixed ordering where offered, the same limit, offset and search bounds, and only named filters the pinned API offers: search text, MPN, SKU, batch code, `nsn:` stock tag, or a manufacturer, supplier, Part or category PK. Other filters SHALL be refused unsent.

#### Scenario: Stock by Part and batch

- **GIVEN** Match searching a candidate Part's stock for a batch code
- **WHEN** it sends `list_stock` with the Part PK and batch filters and a limit of 20
- **THEN** the request uses the fixed stock path with its fixed ordering and `include_variants=false`, exactly those filters, the limit and offset, so a variant's stock with the same batch code isn't returned.

#### Scenario: Missing category parameter

- **GIVEN** a candidate Part whose category maps a key parameter template it has no value row for
- **WHEN** Match runs its sufficiency check
- **THEN** it reads the mappings with `list_category_parameters` by category PK, keeps only mappings of that category or its ancestors, and lists that parameter as missing.

#### Scenario: Category gone

- **GIVEN** a candidate Part whose category can't be read, or was deleted
- **WHEN** Match runs its sufficiency check
- **THEN** the key parameters are reported as unavailable, and no mapping becomes a fill candidate.

#### Scenario: Unnamed filter refused

- **GIVEN** a `list_supplier_parts` read carrying an unnamed `ordering` or a raw query string
- **WHEN** it is requested
- **THEN** it is refused before any request is sent.

### Requirement: Category mappings in one response

`list_category_parameters` SHALL read a category's mappings in one bounded response, since the pinned API offers no ordering for them, and Match SHALL sort them locally. A response that is incomplete or over the bound SHALL make the key parameters unavailable.

#### Scenario: More mappings than one response holds

- **GIVEN** a category with more parameter mappings than the read's bound
- **WHEN** Match runs its sufficiency check
- **THEN** the key parameters are reported unavailable, and no page is merged.

### Requirement: Part-scoped reads name their model

`list_part_parameters` and `list_part_attachments` SHALL take a validated Part PK and send their own fixed `model_type` with it as `model_id`.

#### Scenario: Another model with the same id

- **GIVEN** a parameter on Part 12 and another on a different model with id 12
- **WHEN** Match sends `list_part_parameters` for Part 12
- **THEN** the request carries the Part model type and `model_id=12`, and only the Part's parameter is read.

### Requirement: Designating a writable InvenTree

An operator command SHALL designate an InvenTree server as writable for one target, making only the server identity reads. It SHALL refuse unless:

- the server reports a supported version, as "Supported InvenTree versions" defines;
- the writer token authenticates as a user other than the read token's;
- that user's roles grant add and change on parts, stock, stock locations and purchase orders, and view and add on Part categories. In InvenTree the part role covers parameters and the purchase order role covers companies.

An external origin SHALL also require the operator to retype it. A designation refused by any of these checks MUST create nothing. If it stops after recording the deployment, that deployment can't write until its activation is in place, and repeating the same designation finishes one that has none.

#### Scenario: Token missing a permission

- **GIVEN** a writer token whose roles lack add on stock
- **WHEN** designation runs
- **THEN** it refuses with `designation_permission_missing` naming the missing role, and no deployment, gate or activation exists afterwards.

#### Scenario: Activation can't be published

- **GIVEN** a designation that passed every check, and a gate directory that can't be written when the activation is published
- **WHEN** designation runs
- **THEN** it refuses with `designation_gate_refused`, the recorded deployment has no activation and so can't write, and repeating the same designation once the directory is writable completes it.

#### Scenario: Unsupported server version

- **GIVEN** a server whose API root reports InvenTree 1.5.0, or a 1.7 patch older than the oldest supported one
- **WHEN** designation runs
- **THEN** it refuses with `designation_version_unsupported` and sends no other request.

#### Scenario: External origin not confirmed

- **GIVEN** an external HTTPS origin
- **WHEN** the operator's retyped origin differs from it in any character
- **THEN** designation refuses with `designation_not_confirmed` before any request.

#### Scenario: Same token as reads

- **GIVEN** a writer token that authenticates as the same user as the web API's read token
- **WHEN** designation runs
- **THEN** it refuses with `designation_writer_not_separate`.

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

### Requirement: Runner write credential

A designated server's writer token SHALL be used only by the designation command and by the apply runner, through its private configuration, and SHALL never be saved in the app database, retained state, logs, readiness, connection status or Settings. Before claiming a dispatch, the runner SHALL send only its version and identity checks until it has confirmed that the server's version is supported and its token's user is the designated writer. It SHALL then start the dispatch by itself.

#### Scenario: Writer token replaced by another user's

- **GIVEN** a designated deployment bound to user `intake-writer`, and a runner configured with a token for `admin`
- **WHEN** a run starts
- **THEN** the runner sends nothing but its version and identity checks, the run stays queued and shows that the runner's token didn't identify as `intake-writer`, and once the runner restarts holding `intake-writer`'s token again the run starts by itself and is applied once.

#### Scenario: Writer identity unconfirmed

- **GIVEN** a designated deployment whose server does not answer the runner's `GET /api/user/me/`, refuses its token with 401, or answers with a reply that names no user
- **WHEN** a run starts
- **THEN** the runner sends nothing but its version and identity checks, and the run stays queued, showing that the runner couldn't confirm whose token it holds, with the server not answering, a refused token or an unreadable reply as possible causes
- **AND** once the check confirms the designated writer (after a runner restart, if the token was replaced) the run starts by itself and is applied once.

#### Scenario: Cancelled while waiting for the writer

- **GIVEN** a started run that is waiting because the writer check fails
- **WHEN** the operator cancels it
- **THEN** the round shows it is stopping, not waiting for the writer, and the runner settles it with none of the run's requests sent and its source released, even while another run's dispatch is waiting
- **AND** a later passing check does not start it.

#### Scenario: Check cancelled while waiting for the writer

- **GIVEN** a run that needs checking, whose chosen check is queued and waiting because the writer check fails, which the round shows as a request queued and waiting for the writer check
- **WHEN** the operator cancels it, which the round offers only while the request is queued
- **THEN** the round shows it is stopping and still warns that its results are unknown, and the runner settles the check with none of the run's requests sent
- **AND** the run then needs checking again and offers the check again, which runs once chosen.

#### Scenario: A request under way on a run that needs checking

- **GIVEN** a run that needs checking whose dispatch the runner is running: a check, a barcode resend or settle, or an ordinary apply whose create reply is outstanding
- **WHEN** the round is shown
- **THEN** it says the runner is working on the round, and the strip says it is working in InvenTree, without calling it a check
- **AND** it offers no cancellation.

#### Scenario: Token never exposed

- **GIVEN** a designated deployment
- **WHEN** readiness, connection status and Settings › InvenTree are read
- **THEN** none contains the writer token, and Settings shows only the writer user's name.

#### Scenario: Server upgraded to an unsupported version

- **GIVEN** a designated deployment, and a server that has since been upgraded to a version Bench Intake doesn't support
- **WHEN** a run starts
- **THEN** the runner sends nothing but its checks, and the run stays queued and shows that the server's version isn't supported, naming the versions that are
- **AND** once the server reports a supported version, the run starts by itself and is applied once.

#### Scenario: Server version unreadable

- **GIVEN** a designated deployment whose server answers the version read with no version, or doesn't answer it
- **WHEN** a run starts
- **THEN** the run stays queued and shows that the runner couldn't confirm the server's version.

### Requirement: Category list read

The transport SHALL accept a `list_categories` read with the bounds of the other catalogue list reads: a fixed path, `ordering=name`, an always-present `limit` of 1–100, an `offset` of at most 10,000 and an optional search of at most 100 characters without ASCII control characters. It SHALL take no other filter, so it covers the whole category tree.

#### Scenario: Searching the tree

- **GIVEN** a `list_categories` read with a limit of 50 and the search "diode"
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed category path with exactly the limit, offset, ordering and search

#### Scenario: Another filter

- **GIVEN** a `list_categories` read without a limit, or carrying an ASCII control character in its search
- **WHEN** it is requested
- **THEN** it is refused before any request is sent

### Requirement: Designation on the fifth version

Designation SHALL provision an `inventree-effects/2` deployment for a target with no designation. A database that still holds a designation on `inventree-effects/1` SHALL refuse the migration that ends that version, changing nothing, so a designated server is never moved to another version or forgotten in place.

#### Scenario: New designation on the fifth version

- **GIVEN** a target with no designation and a server that passes designation's checks
- **WHEN** the operator designates it
- **THEN** one `inventree-effects/2` deployment and its designation row are created.

#### Scenario: Target designated on the fourth version

- **GIVEN** an intake database whose target is designated on `inventree-effects/1`
- **WHEN** the intake server's migrations run
- **THEN** they fail, and the deployment, its designation and every other row stay as they were.

### Requirement: Supported InvenTree versions

A capability that writes to a designated server SHALL name the InvenTree versions it supports: an API version, a release series and the oldest patch of that series. A server is supported only when its API root reports that API version and a release of that series at that patch or later. A missing, malformed, development or pre-release version MUST count as unsupported.

#### Scenario: Later patch of the tested series

- **GIVEN** a capability that supports API 570 and InvenTree 1.7.8 or later in 1.7
- **WHEN** the server reports API 570 and 1.7.12
- **THEN** it is supported.

#### Scenario: Same API version, older patch

- **GIVEN** the same capability
- **WHEN** the server reports API 570 and 1.7.3
- **THEN** it is unsupported, although the API version is the same.

#### Scenario: Development build

- **GIVEN** the same capability
- **WHEN** the server reports `1.8.0 dev`, or no version text
- **THEN** it is unsupported.

### Requirement: Stock item notes are created and read back only

The transport SHALL accept one read of a note by its ID, bounded like the other record reads, and one send that creates a note on one stock item or one purchase order. The send SHALL need the capability its profile's kind holds. No other note request SHALL be accepted, including one that changes or deletes a note.

#### Scenario: Note create under the fourth version

- **GIVEN** a designated profile with no capability
- **WHEN** a note create is attempted
- **THEN** it is refused before transport.

#### Scenario: Note change

- **GIVEN** any profile
- **WHEN** a change to an existing note is attempted
- **THEN** it is refused before transport.

### Requirement: Launcher writes to an external server only as a live app

The launcher SHALL treat an external target as read-only, starting no apply worker and passing no executor deployment, unless complete live app settings name that server and it has been designated. Only then SHALL it start the designated apply runner. The launcher MUST NOT designate an external server when it starts, including when a designated server's gate is missing.

#### Scenario: Writes to a real server that isn't designated

- **GIVEN** an external target with complete live app settings, and no designation
- **WHEN** `pnpm dev` starts
- **THEN** it refuses, naming the designation command, and sends the server nothing.

#### Scenario: Writes to a designated real server

- **GIVEN** the same target after designation
- **WHEN** `pnpm dev` starts
- **THEN** the apply runner starts with the writer token, which no other app process receives, Settings names the server as where approvals write, and the runner's saved configuration is removed when the app stops.

#### Scenario: Designated server started read-only

- **GIVEN** a designated external server and `INTAKE_INVENTREE_READ_ONLY` unset
- **WHEN** `pnpm dev` starts
- **THEN** no apply runner starts, the app uses its own read-only data, and no run can be approved, started or resumed for that server.

#### Scenario: Gate missing

- **GIVEN** a designated external server whose gate directory was deleted
- **WHEN** `pnpm dev` starts with complete live app settings
- **THEN** it refuses, makes no new gate, and sends the server nothing.

### Requirement: Manufacturer and parameter template list reads

The transport SHALL accept a `list_manufacturer_companies` read and a `list_parameter_templates` read with the bounds of the other catalogue list reads: a fixed path, `ordering=name`, an always-present `limit` of 1–100, an `offset` of at most 10,000 and an optional search of at most 100 characters without ASCII control characters. The first SHALL always ask for manufacturers only, and the second for enabled templates that apply to Parts. Neither SHALL take any other filter.

#### Scenario: Searching manufacturers

- **GIVEN** a `list_manufacturer_companies` read with a limit of 50 and the search "nexp"
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed company path with `is_manufacturer=true` and exactly the limit, offset, ordering and search

#### Scenario: Searching templates

- **GIVEN** a `list_parameter_templates` read with a limit of 50
- **WHEN** it is sent
- **THEN** the request is a `GET` of the fixed template path with `enabled=true`, `for_model=part.part` and exactly the limit, offset and ordering

#### Scenario: Malformed read

- **GIVEN** either read without a limit, or carrying an ASCII control character in its search
- **WHEN** it is requested
- **THEN** it is refused before any request is sent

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
