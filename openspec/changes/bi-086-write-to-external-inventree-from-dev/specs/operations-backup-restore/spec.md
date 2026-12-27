## ADDED Requirements

### Requirement: Backup of a database older than the code

When its caller asks for a backup before an upgrade, backup SHALL accept a database whose applied migrations are exactly the first part of the shipped list, with matching digests, and SHALL record the migrations that database has. Any other difference MUST still fail. Restore SHALL accept such an archive only with code whose shipped migrations are exactly those recorded.

#### Scenario: One migration behind

- **GIVEN** a database that lacks only the newest shipped migration, with apply externally disabled
- **WHEN** a backup before an upgrade runs
- **THEN** the archive is written, and its manifest lists the migrations the database has.

#### Scenario: Changed migration

- **GIVEN** a database with an applied migration whose digest differs from the shipped file
- **WHEN** a backup before an upgrade runs
- **THEN** it fails with `database_version_quarantined`.

#### Scenario: Restore with newer code

- **GIVEN** an archive taken before an upgrade
- **WHEN** restore runs from the upgraded code
- **THEN** it fails with `archive_version_quarantined`, and succeeds from the code before the upgrade.
