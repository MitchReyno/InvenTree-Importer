## MODIFIED Requirements

### Requirement: Operations coherent archive

Backup SHALL capture one consistent cut of the application and scheduler database, without the rows of `agent_session_raw_output`, `access_login` and `access_session`, and every retained blob, and write a canonical `bench-intake-archive/1` manifest that binds them. Archive files SHALL be created exclusively in a new private directory, so an existing archive is never overwritten.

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
