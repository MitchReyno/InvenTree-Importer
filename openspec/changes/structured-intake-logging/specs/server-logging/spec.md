# Capability delta

## Purpose

Give every intake-server process one safe, structured log record shape, so a developer can find out what failed, where and for which request without reproducing it, and without the logs ever carrying secrets, user data or free-text error messages.

## ADDED Requirements

### Requirement: One record envelope

Every log record an intake-server process writes SHALL be one JSON line on stderr holding `time` (ISO 8601 UTC), `level` (`debug`, `info`, `warn` or `error`), `role` (the process's fixed role name, such as `web`, `session-worker` or `apply`) and `event` (a fixed snake_case code), plus only the fields that event declares.

#### Scenario: A record from a worker

- **GIVEN** the session worker running with the default level
- **WHEN** it logs that a lot claim pass will be retried
- **THEN** stderr gets one JSON line with `time`, `level: "warn"`, `role: "session-worker"`, `event: "lot_claim_retrying"` and an `error` summary, and nothing else

### Requirement: A configured minimum level

A process SHALL write only records at or above its minimum level, `info` by default and set by `INTAKE_LOG_LEVEL`. An unknown value SHALL refuse startup with `invalid_log_level`.

#### Scenario: Level filter

- **GIVEN** a process started with `INTAKE_LOG_LEVEL=warn`
- **WHEN** it handles a request that completes normally
- **THEN** no request record is written, and a later `warn` record still is

#### Scenario: Invalid level

- **GIVEN** `INTAKE_LOG_LEVEL=verbose`
- **WHEN** the web process starts
- **THEN** it refuses with `invalid_log_level` and writes no other record

### Requirement: Fields are declared, never passed through

A record SHALL carry only fields its event declares, with each value a string, number, boolean or null, or an error summary. Strings SHALL be at most 256 characters and SHALL escape control characters. No record SHALL carry a credential, the read token or a candidate token, an API key, a connection string, request headers, query strings, request or response bodies, SQL text, or an absolute filesystem path.

#### Scenario: A secret-bearing value is offered

- **GIVEN** code that passes an object holding a saved read token as a record field
- **WHEN** the record is written
- **THEN** typechecking refuses the undeclared field, and at runtime an undeclared field is dropped and the record carries `dropped_fields` with its count

#### Scenario: Saved replacement token

- **GIVEN** a saved replacement token, and a run that exercises Settings, connection status, a target read failure and an unexpected request error
- **WHEN** every record the web process wrote is inspected
- **THEN** none contains the token, raw or JSON-escaped

### Requirement: Error summaries carry codes and locations, not messages

An error SHALL be recorded only as a summary of its `type`, a code-shaped `code`, a PostgreSQL `sqlstate`, a system error's `syscall` and `errno`, its `message` only when that matches `^[a-z][a-z0-9_]{0,63}$`, up to eight source `frames`, and the same summary of its `cause` at most three levels deep, stopping at a repeated error. A thrown non-error SHALL be `type: "non_error"`. Summarising SHALL never throw.

#### Scenario: A PostgreSQL failure

- **GIVEN** a unique-constraint violation raised by `pg` inside a capture write
- **WHEN** the failure is logged
- **THEN** the summary has `type: "DatabaseError"`, `sqlstate: "23505"` and frames such as `intake-server/src/capture/repository.ts:412`, and no message, detail, constraint value or SQL

#### Scenario: A code-shaped message

- **GIVEN** `new Error('media_root_required')`
- **WHEN** it is logged
- **THEN** the summary's `message` is `media_root_required`

#### Scenario: A free-text message, a cause cycle and a thrown string

- **GIVEN** an error whose message holds a connection string and whose cause refers back to itself, and separately a thrown string
- **WHEN** each is logged
- **THEN** the first summary has no message, one level of `cause` and no repeat, and the second is `type: "non_error"`

### Requirement: Source frames stay inside the repository

Each frame SHALL be a repository-relative source path and line. A dependency's frame SHALL be reduced to its package name, and any other frame to `<external>`, so no absolute path, home directory or checkout location is recorded.

#### Scenario: Frames from three places

- **GIVEN** an error thrown through intake-server source, the `pg` package and Node's internals
- **WHEN** it is summarised
- **THEN** its frames read like `intake-server/src/capture/repository.ts:412`, `pg` and `<external>`

### Requirement: Request IDs and request records

The web API and the session tool server SHALL give each request a random UUID as its ID, ignoring any ID the client sends, and return it as `correlation_id` wherever a response carries one. When a request finishes, the server SHALL write one `request_completed` record with the request ID, method, route pattern (null when no route matched), status and duration in milliseconds. Health, readiness and static asset requests SHALL be written at `debug`, and others at `info`.

#### Scenario: A normal request

- **GIVEN** the web process at the default level
- **WHEN** the browser reads `/api/v1/batches/7c1…/records`
- **THEN** one `request_completed` record names route `/api/v1/batches/:id/records`, status 200 and a duration, and holds no batch ID from the path, query or header

#### Scenario: A client-sent ID

- **GIVEN** a request carrying `x-request-id: abc`
- **WHEN** it is refused with 403
- **THEN** the response's `correlation_id` is a fresh UUID, not `abc`

### Requirement: Unexpected request errors are recorded under the client's ID

When a route fails unexpectedly and the client receives `internal_error`, the server SHALL write one `request_failed` record at `error` with the same request ID as the response's `correlation_id`, the route pattern and the error summary. A refusal the route answers deliberately, such as a 4xx with a domain code, SHALL NOT produce `request_failed`.

#### Scenario: An unexpected failure

- **GIVEN** a route whose repository call throws a database error
- **WHEN** the client receives 500 `internal_error` with a `correlation_id`
- **THEN** exactly one `request_failed` record has that ID, the route pattern and a summary with the error's type, `sqlstate` and frames

#### Scenario: A deliberate refusal

- **GIVEN** a write to an archived batch
- **WHEN** the route answers 409 with its refusal code
- **THEN** the request's only record is `request_completed` with status 409

### Requirement: Retried and absorbed failures keep their cause

A process that absorbs a failure in its own work and carries on, by retrying, skipping, degrading or leaving work for a later pass, SHALL write a `warn` record naming what it absorbed with the error's summary. It SHALL write one when a run of failures starts rather than on every retry, and an `info` record when that work next succeeds. Failures in cleanup that cannot affect the outcome, such as a rollback, closing a client or deleting a temporary file, MAY stay silent.

#### Scenario: A retry loop

- **GIVEN** the Match sweep's search fails three passes in a row with a connection error, then succeeds
- **WHEN** the passes run
- **THEN** one `match_sweep_failed` `warn` record carries the error summary, and one `match_sweep_recovered` `info` record follows the success

#### Scenario: A release write fails during a VM turn

- **GIVEN** a guest acknowledges a photo reply and the release write then fails in the database
- **WHEN** the coordinator carries on with the turn
- **THEN** a `warn` record names the failed release with the error summary, and the view stays uncitable

### Requirement: Interface lines keep their text and stream

Ready markers, the VM guest's `bench-turn-claimed` line and command results SHALL keep their exact text, shape and stream. They are not log records and are exempt from the envelope. Startup, drain and refusal records SHALL keep their fixed event codes and SHALL NOT carry error summaries, so they hold no raw error, SQL, path, key or connection string.

#### Scenario: Launcher readiness

- **GIVEN** the migrated web, media, processing and worker processes
- **WHEN** `pnpm dev` starts them
- **THEN** it detects each one's readiness by the same marker it matches today

#### Scenario: Guest protocol line

- **GIVEN** a VM guest claiming a turn
- **WHEN** the relay reads its stderr
- **THEN** a line exactly equal to `bench-turn-claimed` arrives, and the guest's log records arrive as other lines

### Requirement: The development launcher keeps recent logs

`pnpm dev` SHALL write each service's output lines, unchanged, to `.temp/dev-logs/<run>/<service>.log`, where `<run>` is the run's start time. It SHALL keep the ten most recent runs and remove older ones at start. A file reaching 20 MiB SHALL get one truncation line and no further lines. Failing to write logs SHALL be reported once and SHALL NOT stop the services. The terminal SHALL render new-envelope records with their level, service and fields, as it renders today's lines.

#### Scenario: Reading a crashed run

- **GIVEN** a `pnpm dev` run whose session worker exited with an error
- **WHEN** the developer opens the run's `session-worker.log`
- **THEN** it holds every line the worker wrote, including the final failure record

#### Scenario: Retention and an unwritable directory

- **GIVEN** ten earlier runs saved, and separately a `.temp/dev-logs` that cannot be written
- **WHEN** `pnpm dev` starts
- **THEN** the oldest run is removed so ten remain, and with the unwritable directory the services start with one warning in the terminal
