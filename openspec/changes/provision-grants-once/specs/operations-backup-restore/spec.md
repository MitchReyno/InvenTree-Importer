# Capability delta

## MODIFIED Requirements

### Requirement: Operations quarantined restore

Restore SHALL accept only a fresh empty `intake_restore_*` database that its role owns or that a superuser restores, and a new private blob root. It SHALL verify every archive digest and the external binding before restoring. After its final gate check it SHALL record completion: a fresh restore identifier as the database's comment, then a receipt in the new blob root naming that identifier, the blob root and the archive. It returns `restored-quarantined` without enabling apply.

#### Scenario: Successful restore

- **GIVEN** a valid archive and a fresh empty destination its role owns
- **WHEN** restore runs
- **THEN** it returns `restored-quarantined`, the restored schema is compatible, the original blob bytes are retained, activation remains disabled, and the database's comment and the blob root's receipt name the same restore identifier.

#### Scenario: Corrupt or mismatched archive

- **GIVEN** a corrupt dump or blob, an archive from an incompatible migration set, or an external binding with a different epoch
- **WHEN** restore runs
- **THEN** it fails with `database_archive_corrupt`, `archive_blob_corrupt`, `archive_version_quarantined` or `archive_external_binding_mismatch`, and the destination database has no tables.

#### Scenario: Non-fresh destination

- **GIVEN** a destination not named `intake_restore_*`, a nonempty database, an existing blob root or a symlinked parent
- **WHEN** restore runs
- **THEN** it is refused and the original archive is unchanged.

#### Scenario: A destination the restoring role does not own

- **GIVEN** a fresh empty `intake_restore_*` destination, a valid archive and a new blob-root path, and a restoring role that neither owns the destination nor is a superuser
- **WHEN** restore runs
- **THEN** it refuses with `restore_database_owner_required` before creating the blob root or running `pg_restore`, the blob-root path does not exist and the destination has no tables.

#### Scenario: Restore stopped before completion

- **GIVEN** a restore whose gate changes after blob publication
- **WHEN** its final gate check runs
- **THEN** it fails, and neither the database comment nor the receipt is written.
