# server-logging Specification

## Purpose

Give every intake-server process one structured log record shape that carries each failure's full detail, so a developer can find out what failed, where and for which request without reproducing it, while auth tokens and keys never reach a log.

## Requirements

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
- **WHEN** it writes a record whose message contains `web` between other words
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

### Requirement: Error records carry full detail

An error SHALL be recorded with its type, message, code, stack, its PostgreSQL fields (`detail`, `hint`, `constraint`, `table`, `column`, `schema`, `where`) and its system-error fields (`syscall`, `errno`, `address`, `port`) when present, and its cause recorded the same way, at most five levels deep and stopping at a repeated error. A thrown non-error SHALL be recorded as its string form. Recording SHALL never throw.

#### Scenario: A PostgreSQL failure

- **GIVEN** a unique-constraint violation raised by `pg` inside a capture write
- **WHEN** the failure is logged
- **THEN** the `pg` error's record, under the capture error that leads, has `type: "DatabaseError"`, the message, `code: "23505"`, the `detail` naming the duplicate key and its values, the `constraint` and `table`, and the stack

#### Scenario: A cause chain with a cycle

- **GIVEN** an error whose cause is a connection error whose cause refers back to the first
- **WHEN** it is logged
- **THEN** the record holds both errors' detail once each and stops at the repeat

### Requirement: Logged failures lead with the server's own error

Every error a log record carries SHALL have one of the server's own error types at its top, with a code. An error from a library, the database or the runtime SHALL appear as that error's `cause`, never dropped except under the record size cap's final fallback. When a logging point catches an error that is not the server's own, it SHALL record it wrapped as `unexpected_error`, naming the event that caught it, with the original as the cause.

#### Scenario: A database error crossing a module boundary

- **GIVEN** a capture write that fails with a `pg` unique violation
- **WHEN** the failure reaches the route's error handler and is logged
- **THEN** the record leads with the capture module's error, its code and its context (such as the batch and lot), and the `pg` error with its `detail` follows as its cause

#### Scenario: An error nothing wrapped

- **GIVEN** a library error that reaches the web API's error handler unwrapped
- **WHEN** `request_failed` is written
- **THEN** its error is `unexpected_error` naming `request_failed`, with the library error and its detail as the cause

#### Scenario: A module still decides on the raw error

- **GIVEN** a session write that meets a lock held elsewhere (`55P03`)
- **WHEN** the session runner handles it
- **THEN** it still recognises the lock conflict and handles it as before, because wrapping happens only where the error leaves the module

### Requirement: Auth tokens and keys are redacted

Every dynamic string value a process logs SHALL pass one redactor before it is clipped and the line is formed, so each record stays valid JSON. It SHALL replace each auth token or key the process holds (inventory tokens, the development API key, session capabilities, provider keys, connection-string passwords) in raw, URL-encoded and JSON-escaped forms (to a bounded depth), and any `Bearer`, `Token`, `sk-`, InvenTree, JWT or URL-password credential.

#### Scenario: A token inside an error message

- **GIVEN** a target read that fails with an error whose message quotes the request's `Authorization: Token …` header, holding the registered inventory token
- **WHEN** the failure is logged
- **THEN** the record keeps the message with the token replaced by `[redacted: inventory token]`

#### Scenario: Saved replacement token

- **GIVEN** a saved replacement token, and a run that exercises Settings, connection status, a target read failure and an unexpected request error
- **WHEN** every record the web process wrote is inspected
- **THEN** none contains the token, raw, JSON-escaped or URL-encoded

#### Scenario: A rejected candidate token

- **GIVEN** Settings receives a candidate read token, and the probe fails with an error that quotes it
- **WHEN** the failure is logged
- **THEN** a record of the probe failure is written with the public refusal code, its message keeps its non-secret text, and the candidate is replaced by a marker, because it was registered once the validated replacement was admitted, before the probe

#### Scenario: Prose about authentication survives

- **GIVEN** an error message saying "Bearer authentication failed because the header was empty", a `detail` holding a long base64-like run that is not a credential, and a message quoting JSON with `\u00e9` and `\/` escapes
- **WHEN** it is logged
- **THEN** all three are kept byte for byte

#### Scenario: A connection string

- **GIVEN** an error whose message or detail includes `postgres://intake:s3cret@localhost/intake`
- **WHEN** it is logged
- **THEN** the URL is kept with its password replaced by a marker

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

### Requirement: Unexpected request errors are recorded under the client's ID

When a route fails unexpectedly and the server attempts an `internal_error` answer, it SHALL write one `request_failed` record at `error` with the request ID that response would carry as `correlation_id`, the route pattern and the error record, even if the client has gone. A command refused because stored data is damaged SHALL write the same record, although its answer is a 4xx or, for a credential command, a 503. Any other refusal the route answers deliberately, such as a 4xx with a domain code, SHALL NOT produce `request_failed`.

#### Scenario: An unexpected failure

- **GIVEN** a route whose repository call throws a database error
- **WHEN** the client receives 500 `internal_error` with a `correlation_id`
- **THEN** exactly one `request_failed` record has that ID, the route pattern and the error's full record

#### Scenario: A deliberate refusal

- **GIVEN** a write to an archived batch
- **WHEN** the route answers 409 with its refusal code
- **THEN** the request's only record is `request_completed` with status 409

#### Scenario: A refusal caused by damaged data

- **GIVEN** an approval whose stored plan no longer matches its digest
- **WHEN** the route answers 409 `stored_data_damaged`
- **THEN** exactly one `request_failed` record has the response's `correlation_id` and the route pattern, and its error's cause names the check that failed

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

### Requirement: Retried and absorbed failures keep their cause

A process that absorbs a failure in its own work and carries on, by retrying, skipping, degrading or leaving work for a later pass, SHALL write a `warn` record naming what it absorbed with the error's record. It SHALL write one when a run of failures starts rather than on every retry, and an `info` record when that work next succeeds. Cleanup failures that cannot affect the outcome MAY stay silent.

#### Scenario: A retry loop

- **GIVEN** the Match sweep's drift scan fails three passes in a row with a connection error, then succeeds
- **WHEN** the passes run
- **THEN** one `match_scan_failed` `warn` record carries the error record, and one `match_scan_recovered` `info` record follows the success

#### Scenario: Other work settling is not recovery

- **GIVEN** a Match request whose settlement failed and is waiting out its backoff
- **WHEN** idle passes run and another request settles, then the failed request's retry fails, then it settles
- **THEN** one `match_settle_failed` is written, no `match_settle_recovered` appears until the failed request settles, and none is written twice

#### Scenario: A release write fails during a VM turn

- **GIVEN** a guest acknowledges a photo reply and the release write then fails in the database
- **WHEN** the coordinator carries on with the turn
- **THEN** a `warn` record names the failed release with the error record, and the view stays uncitable

#### Scenario: A live-update socket fault

- **GIVEN** an open live-update socket whose projection read fails
- **WHEN** the server closes the socket
- **THEN** a `warn` record names the closed socket with the error record

### Requirement: Interface lines keep their text and stream

Ready markers, the VM guest's `bench-turn-claimed` line and command results SHALL keep their exact text, shape and stream. They are not log records and are exempt from the envelope. Their fixed text SHALL never be redacted; their dynamic values SHALL be. Startup, drain and refusal records SHALL keep their fixed event codes.

#### Scenario: Launcher readiness

- **GIVEN** the migrated web, media, processing and worker processes
- **WHEN** `pnpm dev` starts them
- **THEN** it detects each one's readiness by the same marker it matches today

#### Scenario: Guest protocol line

- **GIVEN** a VM guest claiming a turn
- **WHEN** the relay reads its stderr
- **THEN** a line exactly equal to `bench-turn-claimed` arrives, and the guest's log records arrive as other lines

### Requirement: The development launcher keeps recent logs

`pnpm dev` SHALL write each service's output lines unchanged to `dev-logs/<run>/<service>.log` under its state directory, refusing a root whose real path is inside the checkout, after passing each line through the same redactor. It SHALL keep the ten newest finished runs, never remove a running launcher's run or one it cannot prove it made, and never follow a symlink. A file reaching 20 MiB SHALL end with one truncation line. A saving failure SHALL warn once and SHALL NOT stop the services.

#### Scenario: Reading a crashed run

- **GIVEN** a `pnpm dev` run whose agent worker exited with an error
- **WHEN** the developer opens the run's `agents.log`
- **THEN** it holds every line the worker wrote, including the final failure record

#### Scenario: A raw library print

- **GIVEN** a service whose library prints a raw error containing the development API key and a `Bearer` header
- **WHEN** the launcher saves that line
- **THEN** the saved line has both replaced by markers

#### Scenario: Retention with a running launcher

- **GIVEN** eleven runs that each exited cleanly within the last hour, and an older run whose launcher is still running
- **WHEN** another `pnpm dev` starts in the same state directory
- **THEN** the oldest finished run is removed so ten remain, and the running launcher's run is kept

#### Scenario: Symlinked entries and an unwritable root

- **GIVEN** in turn: a state directory reached through a symlinked folder that points into the checkout, a run entry in the log root that is a symlink to another directory, and a log root that cannot be written
- **WHEN** `pnpm dev` starts
- **THEN** the root in the checkout and the unwritable root each save nothing, with one warning, and the services start; the symlinked entry's target is never touched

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
