# Capability delta

## ADDED Requirements

### Requirement: Records carry their request and work identifiers

Every log record a process writes while handling a web API request or a session tool request SHALL carry that request's ID as `request_id`, whichever module writes it, including any record written through the request's own logger. A media worker's records for a claimed command SHALL carry its `batch_id` the same way. A bound identifier SHALL override a caller's field of the same name. Other work SHALL get no identifier attached; a field a caller gives to name its record's subject is kept.

#### Scenario: A record from below the route

- **GIVEN** a web API request whose handler calls a service that absorbs a failed inventory read
- **WHEN** the service writes its `warn` record
- **THEN** the record's `request_id` equals the `correlation_id` the response carries

#### Scenario: Two requests at once

- **GIVEN** two requests in flight, each awaiting a database read
- **WHEN** each handler writes a record after its read resolves
- **THEN** each record carries its own request's ID

#### Scenario: A late socket callback

- **GIVEN** an accepted live-update socket whose request has long since been answered
- **WHEN** a socket error is logged through that request's logger
- **THEN** the record carries that request's ID

#### Scenario: A caller field named like a bound identifier

- **GIVEN** a request in flight, and code below its route that logs with its own `request_id` field
- **WHEN** the record is written
- **THEN** the line holds the request's ID once, not the caller's value

#### Scenario: Background work

- **GIVEN** a sweep whose timer was started at process start, running while a request is in flight
- **WHEN** the sweep writes a record naming the batch it worked on
- **THEN** the record carries no `request_id`, and the `batch_id` field the sweep itself gave is kept

#### Scenario: A media command and an idle pass

- **GIVEN** a media worker that claims a command for one batch, fails to decode it, and then runs a pass that finds no command
- **WHEN** it writes a record during the decode and one during the idle pass
- **THEN** the first carries that batch's `batch_id` and the second carries none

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

Every log record an intake-server process writes SHALL be one JSON line on stderr holding `time` (ISO 8601 UTC), `level` (`debug`, `info`, `warn` or `error`) and `role` (the process's fixed role name, such as `web`, `session-worker` or `apply`). It SHALL also hold `event` (a fixed snake_case code), `message` (fixed text), or both, and a call that gives neither gets the message `unlabelled record`. It MAY hold any fields the caller gives, each a string, number, boolean, null, error record or JSON value built from them. `time`, `level` and `role` SHALL come only from the process: a caller's field of one of those names is dropped. They are fixed text and SHALL NOT be redacted; `event` and every other value a caller gives SHALL be. A string SHALL be clipped to 4096 characters, a stack to 16384, with a marker saying how much was cut. A record SHALL NOT exceed 65536 bytes. One that would is first shortened in its stacks and causes, and failing that is cut down to a fixed set: `time`, `level`, `role`, `event`, `message`, the identifiers `request_id`, `batch_id`, `lot_id`, `session_id` and `job_id` whether bound or given by the caller, `route`, the leading error's type and code, each clipped to 256 characters, and a `truncated_bytes` count.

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

#### Scenario: An error logged with nothing else

- **GIVEN** code that logs only an error object, with no event code and no message
- **WHEN** the record is written
- **THEN** the line holds the error record and `message: "unlabelled record"`

#### Scenario: A credential that spells the role

- **GIVEN** a process whose role is `web`, holding a registered database password that is also the string `web`
- **WHEN** it writes a record whose message contains ` web `
- **THEN** the line keeps `role: "web"` unchanged, and the message has the password replaced by a marker

#### Scenario: A credential in the event field

- **GIVEN** a registered credential `sample_password`, and code that passes it as a record's `event`
- **WHEN** the record is written
- **THEN** the line's `event` holds a redaction marker, not the credential

#### Scenario: A field that cannot be read

- **GIVEN** code that logs an object with a `detail` property whose getter throws
- **WHEN** the record is written
- **THEN** the call does not throw, and one line is written with `detail` replaced by a marker and its other fields kept

#### Scenario: A caller field named like the envelope

- **GIVEN** code that logs with fields `role: "other"`, `level: "other"` and `time: "other"`
- **WHEN** the record is written
- **THEN** the line holds the process's own `time`, `level` and `role`, each once

#### Scenario: A record too large to shorten

- **GIVEN** a `request_failed` record, and a record with only a message, each carrying enough ordinary fields to pass 65536 bytes
- **WHEN** each is written
- **THEN** each line is under 65536 bytes and valid JSON; the first keeps its `event`, its `request_id`, its `route` and its error's type and code, the second keeps its clipped `message`, and both carry `truncated_bytes`

### Requirement: Web API request IDs and request records

The web API SHALL give each request a random UUID as its ID, ignoring any ID the client sends, and return it as `correlation_id` wherever a response carries one. Every request that reaches the recorder's `onRequest` hook SHALL get exactly one terminal classification, written subject to its level (a request the server refuses before that hook, such as the drain-time 503, has none): `request_completed` (request ID, method, route pattern or null, status, milliseconds) when its response finishes or fails, or `request_aborted` when it closes first. Health, readiness and static assets SHALL log at `debug`.

#### Scenario: A normal request

- **GIVEN** the web process at the default level
- **WHEN** the browser reads `/api/v1/batches/7c1…/records`
- **THEN** one `request_completed` record names route `/api/v1/batches/:id/records`, status 200 and a duration, and holds no batch ID from the path, query or header

#### Scenario: A client-sent ID

- **GIVEN** a request carrying `x-request-id: abc`
- **WHEN** it is refused with 403
- **THEN** the response's `correlation_id` is a fresh UUID, not `abc`

#### Scenario: Upgrades and abandoned requests

- **GIVEN** an upgrade the app refuses with 403, an upgrade the WebSocket library refuses for a malformed key, a valid upgrade sent to an ordinary route, an accepted live-update upgrade, a partial upload the client abandons, and a fully received request whose client disconnects while the handler is still working
- **WHEN** each ends
- **THEN** the 403 has `request_completed` with status 403, the library's refusal has `request_completed` with `upgrade_refused: true` and no status, the upgrade sent to an ordinary route has that route's ordinary HTTP status, the accepted upgrade has status 101, and each abandoned request has exactly one `request_aborted`

#### Scenario: Refused while draining

- **GIVEN** the web process has started draining
- **WHEN** Fastify answers a new request 503 before routing it
- **THEN** no request record is written for it, and the process's `web_draining` record, written subject to the minimum level, marks the period

### Requirement: Session tool server requests are recorded

The session tool server SHALL give each request a random UUID and, subject to the minimum level, exactly one record: `tool_request_completed` with its status, or `tool_request_aborted`. When capability lookup or connecting the protocol server fails, it SHALL also write `tool_request_failed` with the error record and answer 500 `{"error":"tool_request_failed"}`, or close the connection if a response has started. A failing tool call SHALL write `session_tool_failed` with its error record, subject to the minimum level.

#### Scenario: Capability lookup fails

- **GIVEN** the database is unreachable when an agent calls the tool server
- **WHEN** the capability lookup rejects
- **THEN** one `tool_request_failed` record carries the request ID and the error record, the agent receives 500 `tool_request_failed` instead of a hung connection, and one `tool_request_completed` records status 500

#### Scenario: The transport fails internally

- **GIVEN** a fault inside the protocol transport after capability lookup succeeds
- **WHEN** the transport answers 500 itself
- **THEN** one `tool_request_completed` records status 500

#### Scenario: Two requests on one connection

- **GIVEN** an agent sends two tool requests on one keep-alive connection, and the second ends in a 500 the transport writes itself
- **WHEN** both responses have finished and the connection is still open
- **THEN** each request already has its own `tool_request_completed`, with status 200 and 500

## REMOVED Requirements

### Requirement: Fields are declared

**Reason**: The allowlist kept undeclared data out of logs. Only auth tokens and keys need keeping out, and the redaction requirement covers those by value in every field. Declaring each event's fields made every new log line a two-file change.

**Migration**: None for stored data. Clipping moves to "One record envelope". Records no longer carry `dropped_fields`; nothing reads it.

### Requirement: A configured minimum level

**Reason**: Its rule that lifecycle records are written whatever the minimum is dropped. Honouring it needs a second logger held below the process minimum, which Mitch judged not worth the complexity: the default level is `info`, and lifecycle records are `info` or above. "A minimum level set by configuration" keeps the rest. OpenSpec cannot drop a scenario from a modified requirement, so the requirement is replaced.

**Migration**: None. A process run with `INTAKE_LOG_LEVEL=warn` or `error` no longer writes `info` lifecycle records such as `web_draining`.
