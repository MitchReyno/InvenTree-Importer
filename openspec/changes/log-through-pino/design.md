# Design assessment

## Context and grounding

`intake-server` logs through its own `EventLog` (`src/events/log.ts`), a declared event catalogue (`catalogue.ts`) and a Fastify adapter (`fastify-logger.ts`). Each process builds one root logger and passes it down through 68 source files. The [proposal](proposal.md) records the evidence and the probes that tested each Pino mechanism this design relies on.

Complexity: moderate. No stored state or contract changes. The work is one new module, a mechanical conversion of every call site and its tests, and the removal of about 780 lines. The risk is in the conversion's breadth and in a few Pino and Fastify details, which the decisions below pin down.

## Goals and constraints

- Any module writes a record with `import { log } from '#/events/log.ts'` and a Pino call.
- No logger parameter remains, and no code path discards a record because a logger was not supplied.
- Redaction by value and bounded error records behave as the `server-logging` spec already requires. Recording an error never throws.
- The `time`, `level` and `role` envelope, existing event codes and interface lines stay, so the dev launcher and its saved logs keep working.
- The setup stays small enough to read in one sitting: one module, one configuration call, one test helper.

## Decisions and alternatives

### D1. One module-level Pino instance

`src/events/log.ts` exports `log`, a Pino instance created when the module loads. It writes to stderr at `info` with role `unset` until the entry point calls `configureLog({ role, level })`. `runEntrypoint` makes that call, so each entry point changes in one place.

**Rationale.** A logger that works from import cannot lose a record to a missed setup step. The worst case is a record with role `unset`. The archived design rejected a module-level singleton for its "import-order state"; this one has none, because nothing depends on configuration having run.

**Rejected.**

- **Install-or-throw, like the clock.** A read with no clock must fail, because falling back to real time hides a test's mistake. A log write with no configuration has a safe default, and throwing from a log call can hide the failure being logged.
- **Keeping `EventLog` and installing it process-wide.** See the proposal's option table.

### D2. Record shape, reserved names and level

Pino options set the envelope the spec requires:

- `base: undefined`, with `role` added by the `mixin`;
- `timestamp` writing `time` as ISO 8601 from the installed process-wide clock (assumption 1 in the proposal);
- `formatters.level` writing the label;
- `messageKey: 'message'`.

**Reserved names.** `time`, `level` and `role` come only from the process. `formatters.log` drops a caller's field named `time` or `level`, and `mixinMergeStrategy` lets the mixin's `role` and bound identifiers replace a caller's field of the same name. Pino's default lets the caller win and can write a key twice, so both settings are required. No value in a record is then both caller-supplied and exempt from redaction.

**Level policy.** The method sets a record's level. The process minimum keeps today's rules:

- `parseLogLevel` still accepts only `debug`, `info`, `warn` and `error`. Pino's `trace`, `fatal` and `silent` are not accepted from `INTAKE_LOG_LEVEL`.
- An unknown value still refuses startup with `invalid_log_level`, and the environment's credentials are still registered with the redactor before the level is read.
- Fastify logs some lines at `trace` and `fatal`. They are written as `debug` and `error`, as the adapter does today. A minimum of `debug` is therefore set on Pino as `trace`, so those lines are not filtered before they can be relabelled.
- `configureLog` sets the level on both Pino instances the module owns (D7).
- The apply child, spawned without `INTAKE_LOG_LEVEL`, passes the level it receives over IPC.

`event` is an ordinary optional string field. The catalogue, its field allowlist, `dropped_fields`, the per-call level override and the `always` flag are removed.

**Trade-off accepted.** Nothing checks a field against a declaration. An `info` lifecycle record, such as `web_draining` or `vm_agent_drain_complete`, is hidden when the minimum is raised above `info`. The spec deltas and `docs/development.md` say so. The proposal records why Mitch accepted both.

### D3. Identifiers

Two mechanisms, each for what it does well:

- **The request's own logger.** Fastify builds `request.log` as a child of `log`. Setting `requestIdLogLabel: 'request_id'` binds the UUID that `genReqId` already makes. A bound field survives any callback, however late, so a socket error logged through `request.log` long after the response still carries the ID.
- **Code below the route.** The module holds one `AsyncLocalStorage` and exports `withLogContext(fields, run)`. An `onRequest` hook calls it with the request's ID around the hook's `done`, so the handler and everything it awaits run inside. The Pino `mixin` adds the store to each record, skipping any key the logger already has bound, so `request.log` never writes the ID twice.

What is and is not in a request's context:

| Code | Carries the request's ID? |
| --- | --- |
| The handler and the work it awaits | Yes, from the context |
| Anything logged through `request.log` | Yes, from the bound field |
| The request recorder's `finish`, `close` and upgrade paths | Yes: it keeps passing `request.id` explicitly, as it does today |
| An event listener or timer that fires after the handler returned | Only through `request.log` or an explicit field |
| Work started outside any request | No |

**Media worker.** The context opens when a command is claimed and closes when it settles, so decoding, publication and their failures all carry `batch_id`. This replaces the one `child()` call, which is made only after a decode has failed. An idle pass runs outside it.

**Rationale.** A record written below a route can carry the request's ID only through context, since nothing is passed down. The archived design rejected `AsyncLocalStorage` as unproven across DBOS workflows. Here a lost context costs one missing field and never a record, and those records carry no ID today.

**Rejected.**

- **Passing `request.log` into services.** That is the threading this change removes.
- **Returning the root logger from `childLoggerFactory`.** It removes the bound ID from late callbacks, which run outside the context.

### D4. Redaction, clipping and the write happen in the output stream

Pino writes each finished line to one stream object the module owns. For each line it:

1. parses the line and walks its values, passing every string through `processRedactor()` and clipping it (4096 characters, 16384 for a stack);
2. holds the line to 65536 bytes, measured in bytes after each step: first by shortening stacks and causes as `log.ts` does today, then by the final fallback the spec defines (`time`, `level`, `role`, bound identifiers, `event`, `message` clipped to 256 characters, the leading error's type and code, and `truncated_bytes`);
3. writes it with the existing synchronous `writeWhole`, and stops writing after a failed write (a closed stderr) without throwing.

Only `time` and `level` skip redaction. The logger produces both, and D2 keeps callers from supplying them.

**Rationale.** Every record passes this point: application calls, Fastify's own lines and any child logger. Redaction therefore cannot be bypassed by a call shape. Walking parsed values keeps each line valid JSON and reuses the redactor unchanged.

**Rejected.**

- **Pino's `redact` option.** It removes values at named paths. A token inside an error message or URL has no path.
- **`hooks.streamWrite` on the raw string.** A secret containing a quote or backslash is JSON-escaped in the line and would not match.
- **`formatters.log`.** It does not see the message or bound fields.

**Trade-off accepted.** Each record is serialized, parsed and serialized again. Log volume is a few records per request, and the write is already synchronous. Task 1 measures it.

### D5. Error records

`hooks.logMethod` runs before Pino touches a call's arguments. It turns a bare error argument into `{ error }`, and replaces any `error` or `err` value with `errorRecord(value, caughtBy)` under `error`. `caughtBy` is the call's `event`, or `log` when it has none.

**Rationale.** Pino reads `.message` from an `err` value to fill a missing message, before any formatter or serializer runs, and a throwing getter escapes. `errorRecord` already guards every read, so converting first keeps "Recording SHALL never throw", "Logged failures lead with the server's own error" and the five-level cause bound. The hook is inherited by Fastify's child loggers. Pino's own `err` serializer never sees an error.

**Rejected.** `formatters.log` and a custom `err` serializer both run after Pino has read the message.

### D6. Fastify takes the instance

Both servers pass `loggerInstance: log` with `requestIdLogLabel: 'request_id'`, and keep `SilentLogController`, `genReqId` and the request recorder. The instance carries `req` and `res` serializers that keep only the method and the status code; an instance's serializers take precedence over Fastify's. `fastify-logger.ts` is deleted, and Fastify's own lines become plain `message` records with no `framework_*` event.

The request recorder (`events/request-recorder.ts`) writes through `log` and keeps its explicit `request_id` fields and its level choices (health, readiness and static assets at `debug`).

### D7. Raw-output events

`agents/raw-output-events.ts` formats a line without writing it, then queues it to its own writer. The module exports `formatRecord(level, fields)`, backed by a second Pino instance with the same options whose stream hands the finished line back. It follows the configured minimum, so an event below it yields no line, as today. `attach(log)` becomes `enable()`. The session worker, guest, credential and tool-worker entry points call it. The web process and `dev/setup.ts` do not, so the events stay off there (assumption 2).

### D8. Tests

- **Capturing:** `captureLogs(t)` in `tests/support` swaps the module's stream for one that keeps each parsed record, and restores it when the test ends. It captures everything written through the module, Fastify's lines included.
- **Quiet by default:** the test scripts already preload `tooling/test-placement/guard.mjs`. A second preload sets the stream to discard, so tests that pass `discardLog` today need nothing. Under Vitest this becomes a `setupFiles` entry.
- **Level:** captured records include `debug`, as `recordingLog` does.

**Rejected.** Detecting the test runner inside `log.ts` would put a test switch in production code.

### D9. The dev launcher's renderer

`tooling/dev/log-format.cjs` keeps its current rule: a line with string `event`, `level` and `role` is a structured record, with or without `time`. It gains a second: a line with string `level`, `role` and `message` and no `event` is one too. A record with both shows the event and then the message. `line-redaction.cjs` already redacts `message` as a dynamic value and leaves `event` alone.

### D10. Delivery through the old interface

PR-A adds the new module and makes the old names work on top of it:

- **`EventLog`, `processLog` and `discardLog`** write through the module. `discardLog` still writes nothing.
- **`recordingLog`** returns the records `captureLogs` collects, so a test that inspects it also sees what Fastify and other modules wrote through the root logger.
- **Shared helpers** (`runEntrypoint`, the failure-run helpers and the server factories) take their logger parameter as optional and ignore it. Callers in other areas keep compiling until their own PR stops passing it.

PR-B to PR-D then convert call sites by area with a codemod:

```typescript
// before
log.write('prepare_target_read_failed', { issue_code, error })
// after
log.warn({ event: 'prepare_target_read_failed', issue_code, error })
```

The codemod reads each event's level from the catalogue. PR-E deletes the old names, the optional parameters and the catalogue once nothing uses them.

**Rationale.** Each PR is reviewable and leaves `main` working. A single PR would touch about 200 files.

## State, authority and failure behavior

No persisted state is added or altered. The module holds three process-local values:

| Value | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| role and level | The process's role name and minimum level | `configureLog`, once at the entry point | Never | Every record, on both Pino instances | A record before configuration has role `unset` and level `info` |
| context store | The identifiers of the request or command in progress | `withLogContext`, for its callback and the work that callback awaits | The end of that async chain | The `mixin`, per record | Never visible to work started outside the chain |
| output stream | Where finished lines go | Module load (stderr); `captureLogs` and the test preload | The helper's cleanup | Every record | Production code never swaps it |

Failure behaviour:

- A failed stderr write stops further writes and never reaches the caller, as today.
- An error whose properties throw when read is recorded through `errorRecord`'s guards (D5).
- A value that cannot be serialized is recorded as its string form.
- A record written with no clock installed throws `clock_not_installed` (assumption 1).

## Verification strategy

- **Unit, the module:** envelope shape; the level filter and each rule of the level policy; `message`-only records; reserved-name collisions; clipping; both stages of the size cap; redaction of each credential form in fields, messages and error text; error records, including an error with a throwing `message` getter through `log.error(err)` and `log.error({ err })`; a write to a closed stream.
- **Unit, context:** two interleaved async chains keep their own identifiers; work outside a chain carries none; a bound identifier replaces a caller's field.
- **Integration, web API:** a record written by a service below a route carries the response's `correlation_id`; a request with an `Authorization` header and a query string leaks neither through `request.log`; a socket error after the response, and an aborted request, each carry the request's ID.
- **Existing suites:** the redaction property test, the request-recorder sequence test, the failure-run tests and the process logging tests keep passing, adapted only where they named `framework_*` events, `dropped_fields` or an always-written record.
- **Guest:** the guest build leaves third-party packages external and loads them from the runner image. The check is that `scripts/build-guest.cjs` resolves `pino`, and that the built guest, started in the runner image, writes its JSON records and `bench-turn-claimed` to stderr.
- **Launcher:** `pnpm test:dev`, with new cases for `message` records and the unchanged case of an event record with no `time`.
- **Not verified by tests:** context across a DBOS workflow. Task 1 checks it by hand and records the result.
- **How tests are run:** unit files with `npx tsx --test <file>`; integration and functional files with `pnpm db:intake test:files <file>...`; the full PostgreSQL and process tiers in CI.

## Migration, rollout and recovery

No database migration and no stored-shape change. Rollout is the PR order in `tasks.md`. Each PR can be reverted alone, because the old names keep working until PR-E. Saved dev logs from earlier runs stay readable, since the launcher renders both record shapes.

One operator-visible change lands with PR-A: lifecycle records obey the minimum level. `docs/development.md` tells an operator draining a VM deployment to wait for `vm_agent_drain_complete`; PR-A adds that the record needs the default level.

## Risks and open decisions

- **Context across DBOS workflows is unproven.** Mitigation: the request-scoped requirement is tested at the web API, and a missing identifier is the only cost.
- **A resource created during a request keeps that request's context.** A timer, socket or pooled connection first created inside a request can write later records with that request's ID. Mitigation: long-lived resources are created at start-up, outside any request; task 2 tests a pool error raised after its creating request ended, and wraps the creation in an empty context if the ID leaks.
- **The guest loads Pino from the runner image.** Task 1 confirms the build resolves it, and task 5 confirms the built guest runs in the image.
- **Free fields can log anything.** Accepted: only tokens and keys must stay out, and redaction is by value.
- **Three overlapping changes** (`inject-the-clock`, `group-source-folders`, `node-tests-on-vitest`) edit the same files. Delivery waits for the first two and coordinates test wiring with the third.
- **Open decisions:** the three assumptions in the proposal await Mitch's answer. Each changes one decision above (D2, D7, D2) and no task boundary.
