## ADDED Requirements

### Requirement: Launcher writes to an external server only as a live app

The launcher SHALL treat an external target as read-only, starting no apply worker and passing no executor deployment, unless complete live app settings name that server and it has been designated. Only then SHALL it start the designated apply runner. This is the one exception to external targets being read-only under "Target development profiles". The launcher MUST NOT designate an external server when it starts, including when a designated server's gate is missing.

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
