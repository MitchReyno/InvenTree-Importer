## ADDED Requirements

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

## MODIFIED Requirements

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
