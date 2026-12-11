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

A process SHALL write only records at or above its minimum level, `info` by default and set by `INTAKE_LOG_LEVEL`. Lifecycle records (startup refusal, drain and stop) SHALL be written whatever the minimum. An unknown value SHALL refuse startup with `invalid_log_level`.

#### Scenario: Level filter

- **GIVEN** a process started with `INTAKE_LOG_LEVEL=warn`
- **WHEN** it handles a request that completes normally
- **THEN** no request record is written, and a later `warn` record still is

#### Scenario: Drain at the highest minimum

- **GIVEN** the web process started with `INTAKE_LOG_LEVEL=error`
- **WHEN** it receives SIGTERM
- **THEN** it writes `web_draining` and exits with code 0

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

### Requirement: Error summaries hold only trusted values

An error SHALL be recorded only as a summary of its `type`, `code`, `sqlstate`, `syscall`, `errno`, source `frames` (up to eight) and its `cause`'s summary (at most three deep, stopping at a repeated error). Every string in a summary SHALL be a member of a set the code fixes in advance (registered codes, types, SQLSTATEs, system calls, source files, packages), and every number an integer. An unknown type SHALL read `external_error`. Summarising SHALL never throw.

#### Scenario: A PostgreSQL failure

- **GIVEN** a unique-constraint violation raised by `pg` inside a capture write
- **WHEN** the failure is logged
- **THEN** the summary has `type: "DatabaseError"`, `sqlstate: "23505"` and frames such as `intake-server/src/capture/repository.ts:412`, and no message, detail, constraint value or SQL

#### Scenario: A registered code in the message

- **GIVEN** `new Error('media_root_required')`, a registered code
- **WHEN** it is logged
- **THEN** the summary's `code` is `media_root_required`

#### Scenario: A secret shaped like a code

- **GIVEN** an error from a dependency whose `name`, `code` and message are each set to a credential-like value such as `abc_123`, with a cause carrying the same value
- **WHEN** it is logged
- **THEN** neither the summary nor its cause contains the value: `type` is `external_error` and `code` is absent

#### Scenario: A credential in system-error fields

- **GIVEN** an error with a string `syscall`, a numeric `errno` and a `code` set to a credential shaped like `EABC123`
- **WHEN** it is logged
- **THEN** the summary keeps `errno` and leaves out the `code`, and its `syscall` only if it is a listed system call

#### Scenario: A cause cycle and a thrown string

- **GIVEN** an error whose cause refers back to itself, and separately a thrown string
- **WHEN** each is logged
- **THEN** the first summary has one level of `cause` and no repeat, and the second is `type: "non_error"`

### Requirement: Source frames name files in the repository

Each frame SHALL be one of the repository's source files, as a repository-relative path, with its line number. A frame in an installed package SHALL be reduced to that package's name, and any other frame, including one naming a non-source file, to `<external>`. No absolute path, home directory or checkout location SHALL be recorded.

#### Scenario: Frames from three places

- **GIVEN** an error thrown through intake-server source, the `pg` package and Node's internals
- **WHEN** it is summarised
- **THEN** its frames read like `intake-server/src/capture/repository.ts:412`, `pg` and `<external>`

#### Scenario: A forged frame

- **GIVEN** an error whose message holds lines shaped like stack frames, one naming a path that holds a token and one naming an existing non-source file such as a saved log
- **WHEN** it is summarised
- **THEN** both frames are `<external>` and neither the token nor the file name appears

### Requirement: Web API request IDs and request records

The web API SHALL give each request a random UUID as its ID, ignoring any ID the client sends, and return it as `correlation_id` wherever a response carries one. Every request SHALL get exactly one record: `request_completed` (request ID, method, route pattern or null, status, milliseconds) when its response finishes or fails, or `request_aborted` when it closes first. Health, readiness and static assets SHALL log at `debug`.

#### Scenario: A normal request

- **GIVEN** the web process at the default level
- **WHEN** the browser reads `/api/v1/batches/7c1…/records`
- **THEN** one `request_completed` record names route `/api/v1/batches/:id/records`, status 200 and a duration, and holds no batch ID from the path, query or header

#### Scenario: A client-sent ID

- **GIVEN** a request carrying `x-request-id: abc`
- **WHEN** it is refused with 403
- **THEN** the response's `correlation_id` is a fresh UUID, not `abc`

#### Scenario: Upgrades and abandoned requests

- **GIVEN** a refused WebSocket upgrade, an accepted live-update upgrade, a partial upload the client abandons, and a fully received request whose client disconnects while the handler is still working
- **WHEN** each ends
- **THEN** the refused upgrade has `request_completed` with its status, the accepted upgrade has `request_completed` with status 101, and each abandoned request has exactly one `request_aborted`

#### Scenario: Refused while draining

- **GIVEN** the web process has started draining
- **WHEN** Fastify answers a new request 503 before routing it
- **THEN** no request record is written for it, and the process's `web_draining` record marks the period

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

### Requirement: Session tool server requests are recorded

The session tool server SHALL give each request a random UUID and exactly one record: `tool_request_completed` with its status, or `tool_request_aborted`. When capability lookup or connecting the protocol server fails, it SHALL also write `tool_request_failed` with the summary and answer 500 `{"error":"tool_request_failed"}`, or close the connection if a response has started. A failing tool call SHALL write `session_tool_failed` with its summary.

#### Scenario: Capability lookup fails

- **GIVEN** the database is unreachable when an agent calls the tool server
- **WHEN** the capability lookup rejects
- **THEN** one `tool_request_failed` record carries the request ID and a summary, the agent receives 500 `tool_request_failed` instead of a hung connection, and one `tool_request_completed` records status 500

#### Scenario: The transport fails internally

- **GIVEN** a fault inside the protocol transport after capability lookup succeeds
- **WHEN** the transport answers 500 itself
- **THEN** one `tool_request_completed` records status 500

### Requirement: Retried and absorbed failures keep their cause

A process that absorbs a failure in its own work and carries on, by retrying, skipping, degrading or leaving work for a later pass, SHALL write a `warn` record naming what it absorbed with the error's summary. It SHALL write one when a run of failures starts rather than on every retry, and an `info` record when that work next succeeds. Cleanup failures that cannot affect the outcome MAY stay silent.

#### Scenario: A retry loop

- **GIVEN** the Match sweep's search fails three passes in a row with a connection error, then succeeds
- **WHEN** the passes run
- **THEN** one `match_sweep_failed` `warn` record carries the error summary, and one `match_sweep_recovered` `info` record follows the success

#### Scenario: A release write fails during a VM turn

- **GIVEN** a guest acknowledges a photo reply and the release write then fails in the database
- **WHEN** the coordinator carries on with the turn
- **THEN** a `warn` record names the failed release with the error summary, and the view stays uncitable

#### Scenario: A live-update socket fault

- **GIVEN** an open live-update socket whose projection read fails
- **WHEN** the server closes the socket
- **THEN** a `warn` record names the closed socket with the error summary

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

### Requirement: The media stop report keeps its specified fields

The development media process's `development_decoder_stopped` and `local_decoder_owner_failed` records SHALL keep their specified fields, including the bounded message and stack, as the one exception to the error summary rule. They SHALL still carry the envelope's `time`, `level` and `role`.

#### Scenario: The development decoder stops

- **GIVEN** the development media process
- **WHEN** an exception stops it
- **THEN** its stop record carries the envelope fields and its specified name, message, code and stack fields, bounded as today

### Requirement: The development launcher keeps recent logs privately

`pnpm dev` SHALL write each service's output lines unchanged to `dev-logs/<run>/<service>.log` under its state directory, only after verifying that root is no symlink, is owned by the user with mode `0700` and lies outside the repository. It SHALL keep the ten newest finished runs and never remove a running launcher's run. A file reaching 20 MiB SHALL end with one truncation line. A failure SHALL warn once and not stop the services.

#### Scenario: Reading a crashed run

- **GIVEN** a `pnpm dev` run whose agent worker exited with an error
- **WHEN** the developer opens the run's `agents.log`
- **THEN** it holds every line the worker wrote, including the final failure record

#### Scenario: Retention with a running launcher

- **GIVEN** eleven runs that each exited cleanly within the last hour, and an older run whose launcher is still running
- **WHEN** another `pnpm dev` starts in the same state directory
- **THEN** the oldest finished run is removed so ten remain, and the running launcher's run is kept

#### Scenario: Unsafe or unwritable directory

- **GIVEN** in turn: a log root inside the checkout, a log root that is a symlink, an existing log root with mode `0755`, and one that cannot be written
- **WHEN** `pnpm dev` starts
- **THEN** in each case nothing is saved, the terminal shows one warning, and the services start
