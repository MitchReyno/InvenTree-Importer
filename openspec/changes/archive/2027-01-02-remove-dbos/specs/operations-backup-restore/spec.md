## ADDED Requirements

### Requirement: Operations injected maintenance configuration

Backup and restore SHALL run only through the explicit `operations backup` or `operations restore` command with injected database, gate-root and archive settings, refusing defaults or discovery. The database URL MUST name a local database, either the packaged deployment's `intake` or an `intake_*` one, and native tools MUST receive credentials only through a scrubbed private environment.

#### Scenario: Connected to the wrong database

- **GIVEN** a pool whose current database differs from the configured name
- **WHEN** backup or restore runs
- **THEN** it fails with `operational_database_mismatch`.

#### Scenario: Maintenance failure output

- **GIVEN** any refused or failed maintenance run
- **WHEN** the command exits
- **THEN** it prints only an `operations_refused` record with a fixed recovery hint, and native-tool stderr is bounded and redacted.

#### Scenario: Packaged database name

- **GIVEN** the packaged deployment's database, named `intake`, and apply externally disabled
- **WHEN** backup runs against it
- **THEN** the name is accepted and the archive is written.

#### Scenario: Missing or non-local configuration

- **GIVEN** a missing `INTAKE_OP_DATABASE_URL`, `INTAKE_OP_GATE_ROOT` or `INTAKE_OP_ARCHIVE`, or a URL that is not loopback, lacks credentials, has a query or names a database other than `intake` or `intake_*`
- **WHEN** the command runs
- **THEN** it refuses before touching any database or archive.

## MODIFIED Requirements

### Requirement: Operations coherent archive

Backup SHALL capture one consistent cut of the application database, without the rows of `agent_session_raw_output`, `access_login` and `access_session`, and every retained blob, and write a canonical `bench-intake-archive/2` manifest that binds them. Archive files SHALL be created exclusively in a new private directory, so an existing archive is never overwritten.

#### Scenario: Successful backup

- **GIVEN** apply externally disabled and one retained blob
- **WHEN** backup runs
- **THEN** the archive contains `database.dump`, `blobs/<digest>` and `manifest.json`, and activation is still disabled.

#### Scenario: Existing destination

- **GIVEN** an archive path that already exists
- **WHEN** backup runs again
- **THEN** it fails without changing the existing archive.

#### Scenario: Archive limits

- **GIVEN** more than 10,000 blobs, more than 8 GiB of blob bytes, a dump over 8 GiB, a manifest over 2 MiB or a native tool running over 120 seconds
- **WHEN** backup or restore runs
- **THEN** it fails and leaves any incomplete destination for inspection.

#### Scenario: Consistent cut

- **GIVEN** apply externally disabled
- **WHEN** backup runs
- **THEN** it share-locks every table in one repeatable-read transaction, verifies schema compatibility, size-checks and copies every blob, dumps the exported snapshot, and records the dump digest, external binding digest, media store ID, blob and migration digests with `credentials: excluded` and `activation: externally-disabled`.

#### Scenario: Raw agent output is not archived

- **GIVEN** stored raw agent output records
- **WHEN** backup runs and the archive is later restored
- **THEN** the dump keeps the `agent_session_raw_output` table and none of its rows, and the restored table is empty.

#### Scenario: Archive of the earlier format

- **GIVEN** an archive whose manifest is `bench-intake-archive/1`
- **WHEN** restore runs
- **THEN** it fails with `invalid_archive` before changing any database or blob store.

## REMOVED Requirements

### Requirement: Operations explicit maintenance configuration

**Reason**: the scheduler database no longer exists, so its setting and the check that both URLs name one database go.

**Migration**: "Operations injected maintenance configuration" keeps every other rule. A scheduler URL left set does nothing.
