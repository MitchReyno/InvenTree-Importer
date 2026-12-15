# Design assessment

## Context and grounding

`intake-server` logs through its own `EventLog` (`src/events/log.ts`), a declared event catalogue (`catalogue.ts`) and a Fastify adapter (`fastify-logger.ts`). Each process builds one root logger and passes it down through 68 source files. The [proposal](proposal.md) records the evidence and the probe that tested the earlier objections to Pino.

Complexity: moderate. No stored state or contract changes. The work is one new module, a mechanical conversion of every call site and its tests, and the removal of about 800 lines. The risk is in the conversion's breadth, not its design.

## Goals and constraints

- Any module writes a record with `import { log } from '#/events/log.ts'` and a Pino call.
- No logger parameter remains, and no code path discards a record because a logger was not supplied.
- Redaction by value and bounded error records behave as the `server-logging` spec already requires.
- The `time`, `level` and `role` envelope, existing event codes and interface lines stay, so the dev launcher and its saved logs keep working.
- The setup stays small enough to read in one sitting: one module, one configuration call, one test helper.

## Decisions and alternatives

### D1. One module-level Pino instance

`src/events/log.ts` exports `log`, a Pino instance created when the module loads. It writes to stderr at `info` with role `unset` until the entry point calls `configureLog({ role, level })`, which sets the role and `log.level`. `runEntrypoint` makes that call, so each entry point changes in one place. The apply child, which is spawned without `INTAKE_LOG_LEVEL`, passes the level it receives over IPC.

**Rationale.** A logger that works from import cannot lose a record to a missed setup step. The worst case is a record with role `unset`. The archived design rejected a module-level singleton for its "import-order state"; this one has none, because nothing depends on configuration having run.

**Rejected.**

- **Install-or-throw, like the clock.** A read with no clock must fail, because falling back to real time hides a test's mistake. A log write with no configuration has a safe default, and throwing from a log call can hide the failure being logged.
- **Keeping `EventLog` and installing it process-wide.** See the proposal's option table.

### D2. Record shape and level

Pino options set the envelope the spec requires:

- `base: undefined`, with `role` added by the `mixin`;
- `timestamp` writing `time` as ISO 8601 from the installed process-wide clock (assumption 1 in the proposal);
- `formatters.level` writing the label, with Fastify's `trace` shown as `debug` and `fatal` as `error`;
- `messageKey: 'message'`.

The method sets the level. `event` is an ordinary optional string field. The catalogue, its field allowlist, `dropped_fields`, the per-call level override and the `always` flag are removed.

**Trade-off accepted.** Nothing checks a field against a declaration, and an `info` lifecycle record is hidden when the minimum is raised above `info`. The proposal records why Mitch accepted both.

### D3. Identifiers through `AsyncLocalStorage`

The module holds one `AsyncLocalStorage` and exports `withLogContext(fields, run)`. The Pino `mixin` adds the current store to every record.

- **Web API and tool server:** an `onRequest` hook runs the rest of the request inside `withLogContext({ request_id })`, using the UUID `genReqId` already makes.
- **Media worker:** the command dispatch wraps its work in `withLogContext({ batch_id })`, replacing the one `child()` call.
- **`request.log`:** Fastify builds it with `child({ reqId })`, which would add a second ID key. `childLoggerFactory` returns the root logger instead, so `request.log` and `log` are the same object and the context supplies the ID.

**Rationale.** This is the only way a record written below a route can carry the request's ID without passing something down. The archived design rejected `AsyncLocalStorage` as unproven across DBOS workflows. Here a lost context costs one missing field and never a record, and those records carry no ID today.

**Rejected.** Passing `request.log` into services is the threading this change removes.

### D4. Redaction, clipping and the write happen in the output stream

Pino writes each finished line to one stream object the module owns. For each line it:

1. parses the line and walks its values, passing every string through `processRedactor()` and clipping it (4096 characters, 16384 for a stack);
2. shortens stacks and causes until the line fits 65536 bytes, as `log.ts` does today;
3. writes it with the existing synchronous `writeWhole`, and stops writing after a failed write (a closed stderr) without throwing.

**Rationale.** Every record passes this point: application calls, Fastify's own lines and any child logger. Redaction therefore cannot be bypassed by a call shape. Walking parsed values keeps each line valid JSON and reuses the redactor unchanged. The envelope's `time`, `level` and `role` are fixed text and are not redacted.

**Rejected.**

- **Pino's `redact` option.** It removes values at named paths. A token inside an error message or URL has no path.
- **`hooks.streamWrite` on the raw string.** A secret containing a quote or backslash is JSON-escaped in the line and would not match.
- **`formatters.log`.** It does not see the message or bound fields.

**Trade-off accepted.** Each record is serialized, parsed and serialized again. Log volume is a few records per request, and the write is already synchronous. Task 1 measures it.

### D5. Error records

`formatters.log` replaces any `error` or `err` value with `errorRecord(value, caughtBy)` and writes it as `error`. `caughtBy` is the record's `event`, or `log` when it has none. This keeps "Logged failures lead with the server's own error" and the five-level cause bound. Pino's own `err` serializer never runs. Pino copies an `err` value's message into `message` when the call gives none; that text passes the redactor like any other string.

### D6. Fastify takes the instance

Both servers pass `loggerInstance: log` and keep `SilentLogController`, `genReqId` and the request recorder. The instance carries `req` and `res` serializers that keep only the method and the status code. The probe showed the instance's serializers take precedence over Fastify's. `fastify-logger.ts` is deleted, and Fastify's own lines become plain `message` records with no `framework_*` event.

### D7. Raw-output events

`agents/raw-output-events.ts` formats a line without writing it, then queues it to its own writer. The module exports `formatRecord(level, fields)`, backed by a second Pino instance with the same options whose stream hands the finished line back. `attach(log)` becomes `enable()`. The session worker, guest, credential and tool-worker entry points call it. The web process and `dev/setup.ts` do not, so the events stay off there (assumption 2).

### D8. Tests

- **Capturing:** `captureLogs(t)` in `tests/support` swaps the module's stream for one that keeps each parsed record, and restores it when the test ends. It replaces `recordingLog` in 43 files.
- **Quiet by default:** the test scripts already preload `tooling/test-placement/guard.mjs`. A second preload sets the stream to discard, so the 92 files that pass `discardLog` today need nothing. Under Vitest this becomes a `setupFiles` entry.
- **Level:** captured records include `debug`, as `recordingLog` does.

**Rejected.** Detecting the test runner inside `log.ts` would put a test switch in production code.

### D9. The dev launcher's renderer

`tooling/dev/log-format.cjs` treats a line as a structured record when `time`, `level` and `role` are strings and it has `event` or `message`. It shows `event` when present and `message` after it. `line-redaction.cjs` already redacts `message` as a dynamic value and leaves `event` alone.

### D10. Delivery through the old interface

PR-A adds the new module and re-implements `processLog`, `recordingLog`, `discardLog` and `EventLog` on top of it, so every existing call site and test keeps compiling and writes through Pino. PR-B to PR-D then convert call sites by area with a codemod:

```typescript
// before
log.write('prepare_target_read_failed', { issue_code, error })
// after
log.warn({ event: 'prepare_target_read_failed', issue_code, error })
```

The codemod reads each event's level from the catalogue. PR-E deletes the old interface and the catalogue once nothing imports them.

**Rationale.** Each PR is reviewable and leaves `main` working. A single PR would touch about 200 files.

## State, authority and failure behavior

No persisted state is added or altered. The module holds three process-local values:

| Value | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| role and level | The process's role name and minimum level | `configureLog`, once at the entry point | Never | Every record | A record before configuration has role `unset` and level `info` |
| context store | The identifiers of the request or command in progress | `withLogContext`, for the duration of its callback | The callback's end | The `mixin`, per record | Never visible outside its own async call chain |
| output stream | Where finished lines go | Module load (stderr); `captureLogs` and the test preload | The helper's cleanup | Every record | Production code never swaps it |

Failure behaviour:

- A failed stderr write stops further writes and never reaches the caller, as today.
- A value that cannot be serialized is recorded as its string form.
- A record written with no clock installed throws `clock_not_installed` (assumption 1).

## Verification strategy

- **Unit, the module:** envelope shape, level filter, `message`-only records, clipping, the size cap, redaction of each credential form in fields, messages and error text, error records, and a write to a closed stream.
- **Unit, context:** two interleaved async chains keep their own identifiers; work outside a chain carries none.
- **Functional, web API:** a record written by a service below a route carries the response's `correlation_id`; a request with an `Authorization` header and a query string leaks neither through `request.log`.
- **Existing suites:** the redaction property test, the request-recorder sequence test and the process logging tests keep passing, adapted only where they named `framework_*` events or `dropped_fields`.
- **Guest:** `scripts/build-guest.cjs` builds, and the bundled guest's records arrive through the relay beside `bench-turn-claimed`.
- **Launcher:** `pnpm test:dev`, with new cases for `message` records.
- **Not verified by tests:** context across a DBOS workflow. Task 1 checks it by hand and records the result.
- **Left to CI:** the full PostgreSQL and process tiers.

## Migration, rollout and recovery

No database migration and no stored-shape change. Rollout is the PR order in `tasks.md`. Each PR can be reverted alone, because the old interface keeps working until PR-E. Saved dev logs from earlier runs stay readable, since the launcher renders both record shapes.

## Risks and open decisions

- **Context across DBOS workflows is unproven.** Mitigation: the request-scoped requirement is tested at the web API, and a missing identifier is the only cost.
- **A resource created during a request keeps that request's context.** A timer, socket or pooled connection first created inside a request can write later records with that request's ID. Mitigation: long-lived resources are created at start-up, outside any request; task 2 tests a pool error raised after its creating request ended, and wraps the creation in an empty context if the ID leaks.
- **The guest bundle grows.** Task 1 measures the size and start-up, and falls back to a minimal writer for the guest if either is unacceptable.
- **Free fields can log anything.** Accepted: only tokens and keys must stay out, and redaction is by value.
- **Three overlapping changes** (`inject-the-clock`, `group-source-folders`, `node-tests-on-vitest`) edit the same files. Delivery waits for the first two and coordinates test wiring with the third.
- **Open decisions:** the three assumptions in the proposal await Mitch's answer. Each changes one decision above (D2, D7, D2) and no task boundary.
