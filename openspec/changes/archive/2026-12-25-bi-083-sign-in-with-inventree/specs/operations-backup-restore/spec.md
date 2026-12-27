## ADDED Requirements

### Requirement: Sign-in records are not backed up or revived

An archive SHALL keep the session and sign-in tables but none of their rows, and MUST NOT contain the key that protects stored InvenTree tokens or the sign-in client secret. A restored database SHALL give access to no earlier session or unfinished sign-in.

#### Scenario: Archive taken while signed in

- **GIVEN** a signed-in owner and an unfinished sign-in
- **WHEN** backup runs
- **THEN** the dump has no session or sign-in rows.

#### Scenario: Cookie from before the restore

- **GIVEN** a backup taken while the owner was signed in, then restored
- **WHEN** the browser uses its old cookie
- **THEN** it is asked to sign in, and the restored batches are available after that.

## MODIFIED Requirements

### Requirement: Operations liveness and readiness

`GET /api/v1/health` SHALL report liveness only, and `GET /api/v1/readiness` SHALL return 200 only when the chosen access mode is configured, the target context is current and the schema is compatible, otherwise 503 `readiness_unavailable`. Readiness SHALL report `identity: development_key` or `identity: inventree_login` for the access mode, and need no session. Readiness SHALL report `web: available` when the processing profile gives sessions web access, and `web: unavailable` otherwise. Readiness SHALL report `apply: separately-supervised` with `apply_target` set to `owned_test`, `local_inventree`, `designated_server` or `none` from the target's deployment. Readiness MUST NOT send inventory requests or publish database errors, connection settings or credentials.

#### Scenario: Ready local development

- **GIVEN** a server in development-key mode with a configured key, current target context and exact migrations
- **WHEN** readiness is requested
- **THEN** it returns 200 with `deployment: restricted-local-development`, `identity: development_key`, `web` set from the profile, `updates: websocket-with-polling-fallback`, `apply: separately-supervised` with `apply_target` from the deployment, and media `configured` or `disabled`, and no key or database URL.

#### Scenario: Apply target follows the deployment

- **GIVEN** the writable mock, the writable local development InvenTree, a designated external server, and a read-only target in turn
- **WHEN** readiness is requested
- **THEN** `apply_target` is `owned_test`, `local_inventree`, `designated_server` and `none` respectively, and no origin or token is included.

#### Scenario: Web state follows the profile

- **GIVEN** the `shared-vm-agent/4` profile, and separately the `synthetic-session/1` profile
- **WHEN** readiness is requested
- **THEN** it reports `web: available` for the first and `web: unavailable` for the second, and the local setup diagnostics show the same state instead of a fixed provider-qualification message

#### Scenario: Drifted schema or rotated context

- **GIVEN** a changed migration digest or a target whose current context differs from configuration
- **WHEN** readiness is requested
- **THEN** it returns 503 `readiness_unavailable` with recovery `wait`.

#### Scenario: Ready with sign-in

- **GIVEN** a complete sign-in configuration, current target context and exact migrations, and nobody signed in
- **WHEN** readiness is requested
- **THEN** it returns 200 with `identity: inventree_login`, and no issuer address, client identifier or user.
