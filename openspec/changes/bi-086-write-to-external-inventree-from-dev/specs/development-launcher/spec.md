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

The live app and every command that uses its data SHALL refuse unless the source of the app, its packages and its tooling has no uncommitted or untracked files, and the commit is on `origin/main` as last fetched. A change to any of that source after the check SHALL stop the app as an operator's stop does. It MUST NOT restart the app or apply a migration.

#### Scenario: Unmerged branch

- **GIVEN** a clean checkout of a commit that isn't on `origin/main`
- **WHEN** the live app starts
- **THEN** it refuses before touching the live database, and says which commit it found.

#### Scenario: Frontend edited while running

- **GIVEN** a running live app with an idle runner
- **WHEN** a frontend source file changes
- **THEN** the app stops, says why, and doesn't start again by itself.

#### Scenario: Source edited during startup

- **GIVEN** a live app that passed the code check and is still starting
- **WHEN** a source file changes before the runner starts
- **THEN** the runner doesn't start and the app stops.

### Requirement: Live app history isn't replaced by accident

The designation command SHALL refuse when a live app already exists, naming it, unless the operator asks to start again. A designated live app whose gate is missing or incomplete MUST refuse to start, and MUST NOT be designated again by a start.

#### Scenario: Server address changed

- **GIVEN** a live app with history, and settings changed to the same server's new address
- **WHEN** the designation command runs
- **THEN** it refuses, names the existing live app, and creates nothing.

#### Scenario: Gate missing

- **GIVEN** a designated live app whose gate directory was deleted
- **WHEN** it starts
- **THEN** it refuses and points to recovery, and no new gate exists.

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

### Requirement: Live data is copied while the app is stopped

The launcher SHALL copy the live app's database, state, gate and photos to `INTAKE_BACKUP_DIR` at every live start, before anything is migrated, and after every clean stop. A start SHALL stop, with nothing changed, when its copy fails. A copy SHALL be visible under its final name only when it is complete and its digests were checked. It MUST NOT hold an InvenTree token, a sign-in secret or a session. No copy SHALL be deleted automatically.

#### Scenario: Upgrade

- **GIVEN** a stopped live app whose database is one migration behind the code
- **WHEN** it starts
- **THEN** a complete copy of the data as it was exists before the migration is applied.

#### Scenario: Backup directory unavailable

- **GIVEN** a stopped live app and a backup directory that can't be written
- **WHEN** it starts
- **THEN** it stops with the database unchanged, and names the setting.

#### Scenario: Stopped during a copy

- **GIVEN** a start that was killed while copying
- **WHEN** the live app starts again
- **THEN** it makes a new complete copy, and the partial one can't be restored.

### Requirement: Restored live data can't send twice

The restore command SHALL make a copy usable for writing only when the surviving gate holds exactly the witnesses that the copy's gate holds. Otherwise it SHALL restore it as frozen: its history can be read, nothing can be approved, no apply runner starts, and no command makes it writable again. It MUST keep the data it replaces.

#### Scenario: Bad upgrade, nothing sent since

- **GIVEN** an upgraded live app that has sent nothing since its start, and the copy taken at that start
- **WHEN** the operator returns to the earlier commit and restores the copy
- **THEN** the app starts with its earlier history and can write.

#### Scenario: Records sent after the copy

- **GIVEN** a live app that created stock after its last copy
- **WHEN** that copy is restored
- **THEN** the app is frozen, says that records may have been added since, and starts no runner.

#### Scenario: Lost disk

- **GIVEN** a copy, and no surviving gate
- **WHEN** it is restored
- **THEN** the app is frozen and its history can be read.

### Requirement: Interrupted writer is cleared only when it can't send

A command SHALL clear a writer claim left by a crash only while the app is stopped, no database connection of a runner or apply role exists, and longer than one request can last has passed since that was checked. Otherwise it SHALL refuse and change nothing.

#### Scenario: Power lost during a run

- **GIVEN** a live app that lost power while sending, and has been stopped since
- **WHEN** the operator clears the writer and starts the app
- **THEN** the interrupted request is unknown and isn't sent again by itself, and new runs can start once it is settled.

#### Scenario: Writer still running

- **GIVEN** a claim whose apply process is still connected
- **WHEN** the command runs
- **THEN** it refuses and the claim stays.
