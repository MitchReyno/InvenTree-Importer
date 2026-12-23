## RENAMED Requirements

- FROM: `### Requirement: Target writes only to owned disposable loopback targets`
- TO: `### Requirement: Target writes only to owned or designated targets`

## MODIFIED Requirements

### Requirement: Target writes only to owned or designated targets

The inventory transport SHALL refuse every mutation call unless its profile names a nonempty protected-origin deny set that excludes the destination, and either:

- the profile is `owned-disposable` and targets a literal loopback HTTP origin (`127.0.0.1` or `[::1]`); or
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

### Requirement: Target effect capability gating

Each effects send, and each stock attachment of the media plan, SHALL require a capability whose manifest admits its kind, held by the profile that sends it. The stock plan's create, which predates capabilities, SHALL be sent only by an `owned-disposable` profile.

- Owned-fake capabilities (`owned-fake-media/1`, `owned-fake-effects/1` to `/4`) SHALL be held only by `owned-disposable` profiles.
- `inventree-effects/` capabilities SHALL be held only by `designated-inventree` profiles.
- The kinds each manifest admits:
  - location and company creation: `owned-fake-effects/2` and later, and `inventree-effects/1`;
  - Part, parameter, manufacturer, supplier, stock and Part attachment effects: every effects capability;
  - stock attachments: `owned-fake-media/1`, `owned-fake-effects/4` and `inventree-effects/1`;
  - Part image and gaps fill effects: `owned-fake-effects/3` and later, and `inventree-effects/1`;
  - the stock barcode link: `owned-fake-effects/4` and `inventree-effects/1`.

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

### Requirement: Target semantic read allowlist

The transport SHALL accept only named semantic reads. A read by primary key SHALL take a validated positive key no larger than the signed 64-bit maximum. Those reads are Part, tagged Part, location, stock, category, parameter template, category parameter, parameter, company, manufacturer part, supplier part, and Part or stock attachment metadata. It SHALL also accept:

- an attachment's file under same-origin `/media/attachments/`, and a Part's image under same-origin `/media/part_images/`;
- on the owned fake, the media plan's stock attachment by key, its file, and its lookup by artifact ID;
- the `list_locations` and `list_supplier_companies` list reads;
- the Match search reads in "Match search reads";
- the server identity reads (API root, current user and current user's roles) and the one-row Part list, used for connection health, token checks and designation;
- the barcode scan of one run's own `bi1:` attribution key. That scan is a `POST /api/barcode/` with only that key in its body. It is classed as a read because it changes no inventory record, though the server may keep a scan-history row.

It MUST NOT accept a raw URL, path or HTTP action, or a barcode scan of any other value.

#### Scenario: Bounded list read

- **GIVEN** a `list_locations` or `list_supplier_companies` read with `limit` 1–100, `offset` at most 10,000 and an optional search of at most 100 characters without control characters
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

The local development InvenTree with `INTAKE_INVENTREE_READ_ONLY=false` SHALL be provisioned as a designated writable target using the local stack's writer token, and SHALL start an apply runner. External targets and read-only targets MUST start no apply worker and receive no executor deployment from the launcher; an external server becomes writable only through designation. Local and external targets start no fake inventory service.

The mock SHALL be provisioned on `owned-fake-effects/4` in a new namespace. Development setup MUST NOT migrate a retained mock namespace whose runner holds an earlier effects capability; such a namespace fails setup's normal validation (`invalid_dev_profile`), and the developer starts with a fresh namespace.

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
- **THEN** reads still use the reader token. The local writer token is used only to designate and in the apply runner's private configuration. The deployment is designated for `http://127.0.0.1:4320` with `inventree-effects/1`, and the runner starts.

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

## ADDED Requirements

### Requirement: Designating a writable InvenTree

An operator command SHALL designate an InvenTree server as writable for one target, making only the server identity reads. It SHALL refuse unless:

- the server reports a supported API version;
- the writer token authenticates as a user other than the read token's;
- that user's roles grant add and change on parts, stock, stock locations and purchase orders, and view on Part categories. In InvenTree the part role covers parameters and the purchase order role covers companies.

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

- **GIVEN** a server whose API root reports a version the capability manifest does not list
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
- **THEN** it reads the API version and the token's user and roles, and creates one `inventree-effects/1` deployment with an enabled activation bound to that origin and user.

#### Scenario: Designating again

- **GIVEN** a designated target whose deployment has a queued run
- **WHEN** designation runs again for that target
- **THEN** it refuses with `designation_exists` and changes nothing.

### Requirement: Runner write credential

A designated server's writer token SHALL be used only by the designation command and by the apply runner, through its private configuration, and SHALL never be saved in the app database, retained state, logs, readiness, connection status or Settings. Before it claims a dispatch, the runner SHALL send nothing but that identity check while its token's user differs from the designated writer or can't be read, and SHALL start the dispatch by itself once the check passes.

#### Scenario: Writer token replaced by another user's

- **GIVEN** a designated deployment bound to user `intake-writer`, and a runner configured with a token for `admin`
- **WHEN** a run starts
- **THEN** the runner sends nothing but its identity check, the run stays queued and shows that the runner's token didn't identify as `intake-writer`, and once the runner restarts holding `intake-writer`'s token again the run starts by itself and is applied once.

#### Scenario: Writer identity unconfirmed

- **GIVEN** a designated deployment whose server does not answer the runner's `GET /api/user/me/`, refuses its token with 401, or answers with a reply that names no user
- **WHEN** a run starts
- **THEN** the runner sends nothing but its identity check, and the run stays queued, showing that the runner couldn't confirm whose token it holds, with the server not answering, a refused token or an unreadable reply as possible causes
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
