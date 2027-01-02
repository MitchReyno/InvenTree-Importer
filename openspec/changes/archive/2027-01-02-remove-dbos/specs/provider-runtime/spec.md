## MODIFIED Requirements

### Requirement: Provider worker startup gates

Each agent worker SHALL be a separately started process that refuses to start unless its matching processing profile and channel secret are configured, its database URLs are loopback PostgreSQL, its agent state root is an absolute directory owned by the worker user with no group or other access and no symbolic link, and the database schema is compatible. Refusals SHALL report only a fixed safe code.

#### Scenario: Remote database

- **GIVEN** an agent database URL that is not on 127.0.0.1, localhost or ::1
- **WHEN** the worker starts
- **THEN** it stops with `local_agent_database_required` before connecting.

#### Scenario: Shared state directory

- **GIVEN** an agent state root readable by other users
- **WHEN** the worker starts
- **THEN** it stops with `private_agent_state_required`.

#### Scenario: Incompatible schema

- **GIVEN** a database whose schema version the worker does not support
- **WHEN** the worker starts
- **THEN** it stops with `database_version_quarantined` and claims no work.

### Requirement: Provider web process never launches inference

The web process SHALL only register Agent settings, session history and Processing routes and queue durable commands. In an enabled personal VM deployment it MAY relay authenticated operator credential-management requests to the paired runner without starting inference. It MUST NOT import or launch an agent worker, a provider CLI or the session tool server, whether on startup, page load, settings save or a Processing start.

#### Scenario: Save an agent default

- **GIVEN** the web process running with a native profile and no agent worker
- **WHEN** the operator saves a provider, authentication and model default
- **THEN** the settings are stored and no provider process is started.

#### Scenario: Start work with no worker running

- **GIVEN** no agent worker running
- **WHEN** the operator starts Processing for a lot
- **THEN** the lot's work is queued and stays queued; no inference happens until a separately started worker claims it.
