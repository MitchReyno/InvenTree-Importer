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

### Requirement: At most one live app

The designation command SHALL refuse when a live app or a copy of one already exists, saying what it found, unless the operator asks to start again. Starting again SHALL set the earlier live app aside whole, and MUST NOT delete it or let it write again. It SHALL refuse while that app holds a writer claim.

#### Scenario: Server address changed

- **GIVEN** a live app with history, and settings changed to the same server's new address
- **WHEN** the designation command runs
- **THEN** it refuses, names the existing live app, and creates nothing.

#### Scenario: Start again stopped part-way

- **GIVEN** a start again that was killed after setting the earlier app aside
- **WHEN** the operator runs it again
- **THEN** one new live app exists and starts, and the earlier one is still whole.

#### Scenario: Start again during an interrupted run

- **GIVEN** a live app whose writer claim was left by a crash
- **WHEN** the operator asks to start again
- **THEN** it refuses, names the command that releases the writer, and changes nothing.

### Requirement: Old live data is refused

A live start and every copy SHALL first check that the live app's data is current, and refuse when its gate is missing or incomplete, when any of its copies holds a witness that the gate lacks, when any copy came from a live app designated later, or when its state directory isn't the original one. The marked last copy made when starting again is the one exception. A start MUST NOT designate a server again.

#### Scenario: Gate missing

- **GIVEN** a designated live app whose gate directory was deleted
- **WHEN** it starts
- **THEN** it refuses and points to recovery, and no new gate exists.

#### Scenario: Old disk backup put back

- **GIVEN** a state directory restored from before the newest copy, which holds later witnesses
- **WHEN** the live app starts
- **THEN** it refuses and says that records may have been added since.

#### Scenario: Copy requested from old data

- **GIVEN** that same restored state directory
- **WHEN** the operator asks for a copy and then starts the live app
- **THEN** both refuse, and no new copy exists.

#### Scenario: Earlier app after starting again

- **GIVEN** a live app that was replaced by starting again under a new address
- **WHEN** the operator starts, or copies, with the old settings
- **THEN** both refuse, and only the newer app can write.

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

The launcher SHALL copy the live app's database, state, gate and photos to `INTAKE_BACKUP_DIR` at every live start, before anything is migrated, and after every clean stop that a source change didn't cause. A start SHALL stop, with nothing changed, when its copy fails. A copy SHALL be visible under its final name only when it is complete and its digests were checked. It MUST NOT hold an InvenTree token, a sign-in secret or a session. No copy SHALL be deleted automatically.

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
- **THEN** it makes a new complete copy, and the partial one can't be opened.

### Requirement: Copies are only for reading

A command SHALL open a copy as a history app with its own database and state directory, after checking its digests and that its migrations are the first part of the checkout's list. A history app SHALL show its batches and what was added. It MUST NOT approve or deliver a run, start an apply runner or agents, or change the live app's data. No command SHALL make a copy or a history app writable.

#### Scenario: Read what was added after a lost disk

- **GIVEN** a copy, and no surviving live app
- **WHEN** the operator opens it
- **THEN** its Changes show what was added up to the copy, and nothing can be approved.

#### Scenario: Copy with a queued run

- **GIVEN** a copy made while an approved run was waiting for InvenTree
- **WHEN** it is opened
- **THEN** the run isn't delivered, and InvenTree receives no change.

#### Scenario: Beside a live app

- **GIVEN** a stopped live app and one of its copies
- **WHEN** the copy is opened and closed, and the live app is started
- **THEN** the live app's history, gate, database roles and passwords are as they were.

#### Scenario: Changed file

- **GIVEN** a copy in which one file was altered
- **WHEN** it is opened
- **THEN** the command refuses and creates nothing.

### Requirement: Interrupted writer is cleared only when it can't send

A command SHALL clear a writer claim left by a crash only while the app is stopped, no database connection of a runner, apply or scheduler role exists, and that is still so after longer than one request can last. Otherwise it SHALL refuse and change nothing.

#### Scenario: Power lost during a run

- **GIVEN** a live app that lost power while sending, and has been stopped since
- **WHEN** the operator clears the writer and starts the app
- **THEN** the interrupted request is unknown and isn't sent again by itself, and new runs can start once it is settled.

#### Scenario: Writer still running

- **GIVEN** a claim whose apply process is still connected
- **WHEN** the command runs
- **THEN** it refuses and the claim stays.
