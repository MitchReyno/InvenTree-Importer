# Capability delta

## ADDED Requirements

### Requirement: Records carry their request and work identifiers

Every log record a process writes while it handles a web API request or a session tool request SHALL carry that request's ID as `request_id`, whichever module writes it, without the module being handed the ID. A media worker's records for a command SHALL carry its `batch_id` the same way. A record written outside any request or command SHALL carry no such identifier.

#### Scenario: A record from below the route

- **GIVEN** a web API request whose handler calls a service that absorbs a failed inventory read
- **WHEN** the service writes its `warn` record
- **THEN** the record's `request_id` equals the `correlation_id` the response carries

#### Scenario: Two requests at once

- **GIVEN** two requests in flight, each awaiting a database read
- **WHEN** each handler writes a record after its read resolves
- **THEN** each record carries its own request's ID

#### Scenario: Background work

- **GIVEN** a sweep whose timer was started at process start, running while a request is in flight
- **WHEN** the sweep writes a record
- **THEN** the record carries no `request_id`

### Requirement: A minimum level set by configuration

A process SHALL write only records at or above its minimum level, `info` by default and set by `INTAKE_LOG_LEVEL`. An unknown value SHALL refuse startup with `invalid_log_level`.

#### Scenario: Level filter

- **GIVEN** a process started with `INTAKE_LOG_LEVEL=warn`
- **WHEN** it handles a request that completes normally
- **THEN** no request record is written, and a later `warn` record still is

#### Scenario: Drain at the default level

- **GIVEN** the web process started with no `INTAKE_LOG_LEVEL`
- **WHEN** it receives SIGTERM
- **THEN** it writes `web_draining` and exits with code 0

#### Scenario: Invalid level

- **GIVEN** `INTAKE_LOG_LEVEL=verbose`
- **WHEN** the web process starts
- **THEN** it refuses with `invalid_log_level` and writes no other record

## MODIFIED Requirements

### Requirement: One record envelope

Every log record an intake-server process writes SHALL be one JSON line on stderr holding `time` (ISO 8601 UTC), `level` (`debug`, `info`, `warn` or `error`) and `role` (the process's fixed role name, such as `web`, `session-worker` or `apply`). It SHALL also hold `event` (a fixed snake_case code), `message` (fixed text), or both, plus any fields the caller gives, each a string, number, boolean, null, error record or JSON value built from them. A string SHALL be clipped to 4096 characters, a stack to 16384, with a marker saying how much was cut. A record SHALL NOT exceed 65536 bytes.

#### Scenario: A record from a worker

- **GIVEN** the session worker running with the default level
- **WHEN** it logs that a lot claim pass will be retried
- **THEN** stderr gets one JSON line with `time`, `level: "warn"`, `role: "session-worker"`, `event: "lot_claim_retrying"` and an `error` record

#### Scenario: A message with no event

- **GIVEN** code that logs the sentence "media drain started" at `info` with no event code
- **WHEN** the record is written
- **THEN** the line holds `time`, `level: "info"`, `role` and `message: "media drain started"`, and no `event`

#### Scenario: An oversized value

- **GIVEN** a record whose `detail` field is a 10,000-character string
- **WHEN** it is written
- **THEN** the field holds its first 4096 characters and a marker naming the 5,904 cut

## REMOVED Requirements

### Requirement: Fields are declared

**Reason**: The allowlist kept undeclared data out of logs. Only auth tokens and keys need keeping out, and the redaction requirement covers those by value in every field. Declaring each event's fields made every new log line a two-file change.

**Migration**: None for stored data. Clipping moves to "One record envelope". Records no longer carry `dropped_fields`; nothing reads it.

### Requirement: A configured minimum level

**Reason**: Its rule that lifecycle records are written whatever the minimum is dropped. Honouring it needs a second logger held below the process minimum, which Mitch judged not worth the complexity: the default level is `info`, and lifecycle records are `info` or above. "A minimum level set by configuration" keeps the rest. OpenSpec cannot drop a scenario from a modified requirement, so the requirement is replaced.

**Migration**: None. A process run with `INTAKE_LOG_LEVEL=warn` or `error` no longer writes `info` lifecycle records such as `web_draining`.
