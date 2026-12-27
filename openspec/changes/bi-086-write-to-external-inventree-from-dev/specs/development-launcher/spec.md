## ADDED Requirements

### Requirement: Live app settings are named and complete

The launcher SHALL write to an external InvenTree only when `INTAKE_INVENTREE_READ_ONLY` is `false`, `INTAKE_INVENTREE_WRITE_ORIGIN` equals `INTAKE_INVENTREE_URL` exactly, `INTAKE_INVENTREE_WRITER_TOKEN_FILE` names a private file outside the repository, sign-in with InvenTree is on, agents are real and `INTAKE_BACKUP_DIR` is set. Otherwise it SHALL refuse before starting any service or touching any state, naming each setting but no value.

#### Scenario: Only the address changed

- **GIVEN** live settings for one server
- **WHEN** only `INTAKE_INVENTREE_URL` is changed to another server and the launcher starts
- **THEN** it refuses, naming `INTAKE_INVENTREE_WRITE_ORIGIN`, and nothing has started.

#### Scenario: Scripted agents

- **GIVEN** live settings with scripted agents
- **WHEN** the launcher starts
- **THEN** it refuses, naming `INTAKE_USE_MOCK_AI_AGENTS`.

#### Scenario: Data moved elsewhere

- **GIVEN** live settings together with `INTAKE_APP_STATE` or `INTAKE_DEV_ADMIN_URL`
- **WHEN** the launcher starts
- **THEN** it refuses, naming that setting.

### Requirement: Live app runs only code on main

The live app and its designation and backup commands SHALL refuse unless the checkout has no uncommitted or untracked source changes and its commit is on `origin/main` as last fetched. While the live app runs, a source change SHALL stop it as an operator's stop does, and MUST NOT restart it or apply a migration.

#### Scenario: Unmerged branch

- **GIVEN** a clean checkout of a commit that isn't on `origin/main`
- **WHEN** the live app starts
- **THEN** it refuses before touching the live database, and says which commit it found.

#### Scenario: Source edited while running

- **GIVEN** a running live app with an idle runner
- **WHEN** a source file changes
- **THEN** the app stops, says why, and doesn't start again by itself.

### Requirement: Live data is out of reach of development commands

The live app's database SHALL be on its own database server, with its own volume and secrets. No repository command SHALL delete that volume. The batch wipe SHALL refuse a database that holds an external designation.

#### Scenario: Development database reset

- **GIVEN** a live app that is stopped and has history
- **WHEN** the operator resets the local InvenTree and the shared database server
- **THEN** the live app's history is unchanged.

#### Scenario: Batch wipe with live settings

- **GIVEN** a stopped live app and its settings
- **WHEN** the batch wipe runs with its write flags
- **THEN** it refuses and removes nothing.

### Requirement: Live app backs up before an upgrade

When a live start finds migrations to apply, the launcher SHALL first write a backup to a new directory under `INTAKE_BACKUP_DIR`, and SHALL stop without migrating if that fails. A command SHALL also take one while the app is stopped. Writing to InvenTree SHALL be turned off during a backup and turned on again only if the launcher turned it off. No backup SHALL be deleted automatically.

#### Scenario: Upgrade

- **GIVEN** a stopped live app whose database is one migration behind the code
- **WHEN** it starts
- **THEN** a backup of the database as it was exists before the migration is applied, and the app then starts with writing on.

#### Scenario: Backup directory unavailable

- **GIVEN** the same app and a backup directory that can't be written
- **WHEN** it starts
- **THEN** it stops with the database unchanged, and writing is still on for the next start.

#### Scenario: Stopped during a backup

- **GIVEN** a start that was killed while writing was turned off for a backup
- **WHEN** the live app starts again
- **THEN** it takes the backup it still needs, turns writing on again and starts.

#### Scenario: Writing turned off by a person

- **GIVEN** a live app whose activation the operator disabled
- **WHEN** it starts, or a backup runs
- **THEN** writing stays off.
