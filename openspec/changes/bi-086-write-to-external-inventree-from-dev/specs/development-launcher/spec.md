## ADDED Requirements

### Requirement: Live app settings are named and complete

The launcher SHALL write to an external InvenTree only when `INTAKE_INVENTREE_READ_ONLY` is `false`, `INTAKE_INVENTREE_WRITE_ORIGIN` equals `INTAKE_INVENTREE_URL` exactly, `INTAKE_INVENTREE_WRITER_TOKEN_FILE` names a private file outside the repository, sign-in with InvenTree is on and agents are real. Otherwise it SHALL refuse before starting any service or touching any state, naming each setting but no value.

#### Scenario: Only the address changed

- **GIVEN** live settings for one server
- **WHEN** only `INTAKE_INVENTREE_URL` is changed to another server and the launcher starts
- **THEN** it refuses, naming `INTAKE_INVENTREE_WRITE_ORIGIN`, and nothing has started.

#### Scenario: Scripted agents

- **GIVEN** live settings with scripted agents
- **WHEN** the launcher starts
- **THEN** it refuses, naming `INTAKE_USE_MOCK_AI_AGENTS`.

### Requirement: Live app runs only code on main

The live app and its designation command SHALL refuse unless the source of the app, its packages and its tooling has no uncommitted or untracked files, and the commit is on `origin/main` as last fetched. A change to any of that source after the check SHALL stop the app as an operator's stop does. It MUST NOT restart the app or apply a migration.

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

### Requirement: Live app keeps its own data

The live app SHALL use a state directory and database that no other start opens, including a read-only start for the same server. A start SHALL refuse a state directory made for the other kind.

#### Scenario: Read-only start for the same server

- **GIVEN** a stopped live app with an approved run
- **WHEN** `pnpm dev` starts read-only for the same server with a development key
- **THEN** the live app's batches and runs aren't there, so none can be started, resumed or approved.

#### Scenario: State directory of the other kind

- **GIVEN** `INTAKE_APP_STATE` naming the live app's directory
- **WHEN** `pnpm dev` starts read-only
- **THEN** it refuses and changes nothing.

### Requirement: Interrupted designation can be finished

Running the designation command again with the same settings SHALL finish one that stopped part-way. When a finished designation's gate has since been deleted, the command SHALL refuse and make no new gate.

#### Scenario: Stopped before the end

- **GIVEN** a designation that was killed after it was recorded
- **WHEN** the command runs again with the same settings
- **THEN** the live app can start, and the server has one designation.

#### Scenario: Gate deleted later

- **GIVEN** a live app that has started before, and whose gate was deleted
- **WHEN** the designation command runs
- **THEN** it refuses and no gate exists.
