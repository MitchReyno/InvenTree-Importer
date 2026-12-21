# Design assessment

## Context and grounding

`intake-server` logs through its own `EventLog` (`src/events/log.ts`), a declared event catalogue (`catalogue.ts`) and a Fastify adapter (`fastify-logger.ts`). Each process builds one root logger and passes it down through 68 source files. The [proposal](proposal.md) records the evidence and the probes that tested each Pino mechanism this design relies on.

Complexity: moderate. No stored state or contract changes. The work is one new module, a mechanical conversion of every call site and its tests, and the removal of about 765 lines. The risk is in the conversion's breadth and in a few Pino and Fastify details, which the decisions below pin down.

## Goals and constraints

- Any module writes a record with `import { log } from '#/events/log.ts'` and a Pino call.
- No logger parameter remains, and no code path discards a record because a logger was not supplied.
- Redaction by value and bounded error records behave as the `server-logging` spec already requires. Recording an error never throws.
- The `time`, `level` and `role` envelope, existing event codes and interface lines stay, so the dev launcher and its saved logs keep working.
- The setup stays small enough to read in one sitting: one module, one configuration call, one test helper.

## Decisions and alternatives

### The guarantees, and how they are proven

Pino's defaults are looser than this server's logging rules, and two review rounds each found another call shape that slipped through a hook. The plan therefore fixes the guarantees and proves them with one contract test. The hooks in D2 to D5 are the expected implementation; the test is what decides.

Every record written through `log`, `request.log` or `fastify.log`, by any call shape, inside or outside a request:

|    | Guarantee                                                             |
| -- | --------------------------------------------------------------------- |
| G1 | holds `time`, `level` and `role` once each, from the process          |
| G2 | holds `event`, `message` or both                                      |
| G3 | holds each bound identifier once, with the bound value                |
| G4 | is written without throwing, whatever the logged value does when read |
| G5 | has every string redacted and clipped                                 |
| G6 | is valid JSON of at most 65536 bytes                                  |

The contract test (task 1) runs every combination of:

- **call shape:** message only; fields and message; fields with `event` only; fields with neither; a bare error; `{ err }`; `{ error }`; an error whose `message` getter throws; an aggregate error holding an entry that throws when read; fields named `time`, `level`, `role` and `request_id`; a registered credential equal to the role; a registered credential passed as `event`; a field whose getter throws, at the top level and nested; a record over the size cap;
- **logger:** `log`, a request's `request.log`, and `fastify.log`, each built by the real server factory with the real log controller;
- **context:** outside any request, inside one, and from a callback that runs after the response.

For each row it asserts, on the raw line as written:

- exactly one line per call at or above the minimum, and none below it;
- G1 to G6, counting key occurrences in the raw text, because parsing a line hides a key written twice;
- on error rows, the expected error record: its type, code and message, and `caught_by`.

The error rows include an aggregate error holding an entry that throws when read: its record keeps the aggregate's own detail and its readable entries. A new call shape found later is added to the matrix.

### D1. One module-level Pino instance

`src/events/log.ts` exports `log`, a Pino instance created when the module loads. It writes to stderr at `info` with role `unset` until the entry point calls `configureLog({ role, level })`. `runEntrypoint` makes that call, so each entry point changes in one place.

**Rationale.** A logger that works from import cannot lose a record to a missed setup step. The worst case is a record with role `unset`. The archived design rejected a module-level singleton for its "import-order state"; this one has none, because nothing depends on configuration having run.

**Rejected.**

- **Install-or-throw, like the clock.** A read with no clock must fail, because falling back to real time hides a test's mistake. A log write with no configuration has a safe default, and throwing from a log call can hide the failure being logged.
- **Keeping `EventLog` and installing it process-wide.** See the proposal's option table.

### D2. Record shape, reserved names and level

Pino options set the envelope the spec requires:

- `base: undefined`, with `role` added by the `mixin`;
- `timestamp: false`, with `time` added by the output stream (D4) as ISO 8601 from the installed process-wide clock (assumption 1 in the proposal). Pino calls a timestamp function once while it constructs a logger, which would read the clock when the module loads, before any entry point or test has installed one;
- `formatters.level` writing the label;
- `messageKey: 'message'`.

**Reserved names (G1, G3).** `hooks.logMethod` runs before Pino touches a call's arguments. It removes a caller's field named `time`, `level` or `role`, and any field whose name the logger already has bound, such as `request_id` on `request.log`. `mixinMergeStrategy` lets the mixin's `role` and context identifiers replace a caller's field of the same name. Pino's default lets the caller win and writes a bound key twice. No value in a record is then both caller-supplied and exempt from redaction.

**Event or message (G2).** The same hook gives a call with no string `event` and no message the fixed message `unlabelled record`. Fastify logs bare errors this way.

**Unreadable fields (G4).** Pino reads each field of the call's object while it serializes, so a getter that throws would escape the log call and lose the record. The hook copies the object's own fields with each read guarded, replacing one that throws with a marker. Pino's own serializer already turns a nested getter that throws into a marker and keeps the sibling fields. As a last resort the hook catches any failure that still escapes Pino, and then writes the record's `event` and message with a marker in place of its fields.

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

- **The request's own logger.** Fastify builds `request.log` as a child of `log`, labelling the request's ID with the log controller's `requestIdLogLabel`. Both servers pass their own `SilentLogController`, so the label is set on it (`new SilentLogController({ requestIdLogLabel: 'request_id' })`); the top-level option is ignored when a controller is given. This binds the UUID that `genReqId` already makes. A bound field survives any callback, however late, so a socket error logged through `request.log` long after the response still carries the ID.
- **Code below the route.** The module holds one `AsyncLocalStorage` and exports `withLogContext(fields, run)`. An `onRequest` hook calls it with the request's ID around the hook's `done`, so the handler and everything it awaits run inside. The Pino `mixin` adds the store to each record, skipping any key the logger already has bound, so `request.log` never writes the ID twice.

What is and is not in a request's context:

| Code                                                             | Carries the request's ID?                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------- |
| The handler and the work it awaits                               | Yes, from the context                                           |
| Anything logged through `request.log`                            | Yes, from the bound field                                       |
| The request recorder's `finish`, `close` and upgrade paths       | Yes: it keeps passing `request.id` explicitly, as it does today |
| An event listener or timer that fires after the handler returned | Only through `request.log` or an explicit field                 |
| Work started outside any request                                 | No                                                              |

**Media worker.** The context opens when a command is claimed and closes when it settles, so decoding, publication and their failures all carry `batch_id`. This replaces the one `child()` call, which is made only after a decode has failed. An idle pass runs outside it.

**Rationale.** A record written below a route can carry the request's ID only through context, since nothing is passed down. The archived design rejected `AsyncLocalStorage` as unproven across DBOS workflows. Here a lost context costs one missing field and never a record, and those records carry no ID today.

**Rejected.**

- **Passing `request.log` into services.** That is the threading this change removes.
- **Returning the root logger from `childLoggerFactory`.** It removes the bound ID from late callbacks, which run outside the context.

### D4. Redaction, clipping and the write happen in the output stream

Pino writes each finished line to one stream object the module owns. For each line it:

1. parses the line, puts `time` from the installed clock first, and walks the other values, passing every string through `processRedactor()` and clipping it (4096 characters, 16384 for a stack);
2. holds the line to 65536 bytes, measured in bytes after each step: first by shortening stacks and causes as `log.ts` does today, then by the final fallback the spec defines. The fallback keeps a fixed set of at most thirteen strings, each clipped to 256 characters (`MAX_IDENTITY_CHARS`, as today), and the `truncated_bytes` number, so its size is bounded whatever the record held. The identifiers are the five names `BINDINGS` lists today, taken from the finished record whether a logger bound them or the caller gave them: the request recorder gives `request_id` explicitly on paths that run outside any context. `route` is kept because `request_failed` must carry it;
3. writes it with the existing synchronous `writeWhole`, and stops writing after a failed write (a closed stderr) without throwing.

`time`, `level` and `role` skip redaction. The process produces all three, and D2 keeps callers from supplying them, so a registered credential that happens to spell the role cannot rewrite it. `event` is redacted like every other value a caller gives. Today's logger can exempt it because the catalogue proves each code is fixed; with the catalogue gone, nothing distinguishes a fixed code from a dynamic string of the same shape, and exempting by shape would let a credential through.

**Rationale.** Every record passes this point: application calls, Fastify's own lines and any child logger. Redaction therefore cannot be bypassed by a call shape. Walking parsed values keeps each line valid JSON and reuses the redactor unchanged.

**Rejected.**

- **Pino's `redact` option.** It removes values at named paths. A token inside an error message or URL has no path.
- **`hooks.streamWrite` on the raw string.** A secret containing a quote or backslash is JSON-escaped in the line and would not match.
- **`formatters.log`.** It does not see the message or bound fields.

**Trade-off accepted.** Each record is serialized, parsed and serialized again. Log volume is a few records per request, and the write is already synchronous. Task 1 measures it.

### D5. Error records

The `hooks.logMethod` hook of D2 also turns a bare error argument into `{ error }`, and replaces any `error` or `err` value with `errorRecord(value, caughtBy)` under `error`. `caughtBy` is the call's `event`, or `log` when it has none.

`errorRecord` guards its reads with one exception: walking an aggregate error's entries can throw when an entry throws on being read (#693). Task 1 closes that in `errorRecord` itself, recording the unreadable entry as a marker and keeping the rest, so the record still leads with the server's own error and keeps the cause.

**Rationale.** Pino reads `.message` from an `err` value to fill a missing message, before any formatter or serializer runs, and a throwing getter escapes. Converting first keeps "Recording SHALL never throw", "Logged failures lead with the server's own error" and the five-level cause bound. The hook is inherited by Fastify's child loggers. Pino's own `err` serializer never sees an error.

**Rejected.** `formatters.log` and a custom `err` serializer both run after Pino has read the message.

### D6. Fastify takes the instance

Both servers pass `loggerInstance: log`, and keep `genReqId`, the request recorder and `SilentLogController`, now constructed with the request ID label (D3). The instance carries `req` and `res` serializers that keep only the method and the status code; an instance's serializers take precedence over Fastify's. `fastify-logger.ts` is deleted, and Fastify's own lines become plain `message` records with no `framework_*` event.

The request recorder (`events/request-recorder.ts`) writes through `log` and keeps its explicit `request_id` fields and its level choices (health, readiness and static assets at `debug`). The factories' own records move with it: `request_failed` in the web API's error handler, and `tool_request_failed` and `session_tool_failed` in the tool server. Written through `log` inside the request's context, they carry its ID. Both factories keep their logger parameter, now unused, until phase 2.

### D7. Raw-output events

`agents/raw-output-events.ts` formats a line without writing it, then queues it to its own writer. The module exports `formatRecord(level, fields)`, backed by a second Pino instance with the same options whose stream hands the finished line back. It follows the configured minimum, so an event below it yields no line, as today. `enable()` switches the events on, and the session worker, guest, credential and tool-worker entry points call it. The web process and `dev/setup.ts` do not, so the events stay off there (assumption 2). `attach` stays until phase 2 as a call that does nothing, so the web process, `dev/setup.ts` and any fixture still calling it keep compiling.

### D8. Tests

- **Capturing:** `captureLogs(t)` in `tests/support` swaps the module's stream for one that keeps each line as written and its parsed record, and restores it when the test ends. It captures everything written through the module, Fastify's lines included.
- **Quiet by default:** the test scripts already preload `tooling/test-placement/guard.mjs`. A second preload switches the root logger off, so a test that does not capture writes nothing and never reads the clock for a timestamp. Tests that pass `discardLog` today need nothing more. Under Vitest this becomes a `setupFiles` entry.
- **Level and clock:** `captureLogs` switches the logger on at `debug`, as `recordingLog` records, and restores it afterwards. A capturing test therefore needs a clock installed, through the existing helpers in `tests/support/clocks.ts`. The request-recorder sequence test already installs one with `useSystemClock()`, and task 2 keeps that. The web-logging fixture installs none today, so task 2 adds it.

**Rejected.** Detecting the test runner inside `log.ts` would put a test switch in production code.

### D9. The dev launcher's renderer

`tooling/dev/log-format.cjs` keeps its current rule: a line with string `event`, `level` and `role` is a structured record, with or without `time`. It gains a second: a line with string `level`, `role` and `message` and no `event` is one too. A record with both shows the event and then the message. `line-redaction.cjs` already redacts `message` as a dynamic value and leaves `event` alone.

### D10. Delivery in two phases

Two review rounds each found a caller left broken between PRs by a removed parameter. The rule that prevents it: **no logger parameter is removed, and no signature narrowed, until every area writes through `log`.**

**PR-A, the foundation.** The new module is added, and the old names work on top of it:

- **`processLog` and `EventLog`** write through the module, so every logger an entry point builds is already the root logger behind the old interface. `runEntrypoint` keeps handing one to `main`. `processLog`'s `fd` and `redactor` options are no longer honoured. Only tests pass them, and those tests move to the stream factory below.
- **The output stream is built by an exported factory** taking a file descriptor and a redactor. The root logger uses it on stderr. The existing file-backed and closed-stream tests in `event-log.test.ts` build one on a real descriptor, so the synchronous write and the failed-write behaviour stay tested against a real sink.
- **`discardLog`** still writes nothing, and **`recordingLog`** stays an independent recorder with its own options, backed by its own Pino instance.
- **`rawOutputEvents.attach`** keeps working.
- **The failure-run helpers** keep their two parameters, and the first accepts `undefined`. They write to the logger when given one and to `log` when given `undefined`, so an unconverted caller and its recorder-based tests behave as before.
- **The codemod** for phase 1 and its tests are added here, so no phase 1 PR depends on another.
- **`tests/support/web-logging.ts`** collects from both places at once: the recorder it still passes to routes that have not been converted, and `captureLogs` for what Fastify and the request recorder now write through the root. Its tests read one combined list, so no assertion loses a record while its producer waits for phase 1.

Nothing outside `src/events`, the two server factories, the request recorder and the media worker changes.

**Phase 1: PR-B, PR-C and PR-D, in any order.** Each area's function bodies write through `log`, converted by a codemod:

```typescript
// before
log.write('prepare_target_read_failed', { issue_code, error })
// after
log.warn({ event: 'prepare_target_read_failed', issue_code, error })
```

The codemod reads each event's level from the catalogue. Every logger parameter and default stays in place, unused, so no caller in another area breaks. A converted body passes `undefined` to the failure-run helpers, so all of its records go the same way. A test that read a converted function's records from a recorder moves to `captureLogs` in the same PR, wherever the test lives.

**Phase 2: PR-E.** One mechanical PR removes every logger parameter and argument across `src` and `tests`, then the old names, the catalogue and the adapter. The typecheck proves it complete.

**Rationale.** Phase 1 changes no signature, so its PRs cannot break each other. Phase 2 changes every signature at once, so there is no intermediate state. A single PR for everything would touch about 200 files with behaviour and mechanics mixed.

**Trade-off accepted.** Between phases, converted functions carry parameters they do not use.

## State, authority and failure behavior

No persisted state is added or altered. The module holds three process-local values:

| Value          | Meaning                                               | Set by                                                               | Cleared by                  | Read by                              | Invariant                                                       |
| -------------- | ----------------------------------------------------- | -------------------------------------------------------------------- | --------------------------- | ------------------------------------ | --------------------------------------------------------------- |
| role and level | The process's role name and minimum level             | `configureLog`, once at the entry point                              | Never                       | Every record, on both Pino instances | A record before configuration has role `unset` and level `info` |
| context store  | The identifiers of the request or command in progress | `withLogContext`, for its callback and the work that callback awaits | The end of that async chain | The `mixin`, per record              | Never visible to work started outside the chain                 |
| output stream  | Where finished lines go                               | Module load (stderr); `captureLogs` and the test preload             | The helper's cleanup        | Every record                         | Production code never swaps it                                  |

Failure behaviour:

- A failed stderr write stops further writes and never reaches the caller, as today.
- An error whose properties throw when read is recorded through `errorRecord`'s guards (D5).
- A value that cannot be serialized is recorded as its string form.
- Importing the module never reads the clock. A record written at an enabled level with no clock installed throws `clock_not_installed` (assumption 1). The test preload keeps the logger off unless a test captures.

## Verification strategy

- **The contract test:** the matrix above, asserting G1 to G6 through the real server factories.
- **Unit, the module:** the level filter and each rule of the level policy; both stages of the size cap, including the fallback's byte bound with five maximum-length identifiers; redaction of each credential form in fields, messages and error text; a write to a closed stream.
- **Unit, context:** two interleaved async chains keep their own identifiers; work outside a chain carries none; a bound identifier replaces a caller's field.
- **Integration, web API:** a record written by a service below a route carries the response's `correlation_id`; a request with an `Authorization` header and a query string leaks neither through `request.log`; a socket error after the response, and an aborted request, each carry the request's ID.
- **Existing suites:** the redaction property test, the request-recorder sequence test, the failure-run tests and the process logging tests keep passing, adapted only where they named `framework_*` events, `dropped_fields` or an always-written record.
- **Guest:** the guest build leaves third-party packages external and loads them from the runner image. Two separate checks:
  - **Start-up in the image.** `scripts/build-guest.cjs` resolves `pino`, and the built guest entry, started in the runner image with no pairing material, loads Pino and writes its refusal as one JSON record on stderr. This needs only the image.
  - **The marker.** The guest writes `bench-turn-claimed` only after a paired coordinator sends a command, and the paired test replaces the callback that writes it. Importing the entry point starts a guest, so its callback cannot be tested there. Task 5 moves the marker write into `events/interface-lines.ts` as `writeTurnClaimed`, which the entry point passes directly as `onClaimed`. A functional test runs that function in a child process beside a `log` call and reads stderr: one line is exactly `bench-turn-claimed`, the other is a JSON record, and stdout is empty. The existing start-up test keeps covering the entry point itself.
- **Launcher:** `pnpm test:dev`, with new cases for `message` records and the unchanged case of an event record with no `time`.
- **Not verified by tests:** context across a DBOS workflow. Task 1 checks it by hand and records the result.
- **How tests are run:** unit files with `npx tsx --test <file>` and the same preloads the package scripts pass, so a local run logs and reads the clock as CI does; integration and functional files with `pnpm db:intake test:files <file>...`; the full PostgreSQL and process tiers in CI.

## Migration, rollout and recovery

No database migration and no stored-shape change. Rollout is the PR order in `tasks.md`. Each phase 1 PR can be reverted alone, because no signature changes until PR-E. Saved dev logs from earlier runs stay readable, since the launcher renders both record shapes.

One operator-visible change lands with PR-A: lifecycle records obey the minimum level. `docs/development.md` tells an operator draining a VM deployment to wait for `vm_agent_drain_complete`; PR-A adds that the record needs the default level.

## Risks and open decisions

- **Context across DBOS workflows is unproven.** Mitigation: the request-scoped requirement is tested at the web API, and a missing identifier is the only cost.
- **A resource created during a request keeps that request's context.** A timer, socket or pooled connection first created inside a request can write later records with that request's ID. Mitigation: long-lived resources are created at start-up, outside any request; task 2 tests a pool error raised after its creating request ended, and wraps the creation in an empty context if the ID leaks.
- **The guest loads Pino from the runner image.** Task 1 confirms the build resolves it, and task 5 confirms the built guest starts in the image.
- **A credential that spells part of an event code rewrites that code.** A registered credential equal to, say, `web` would turn `web_startup_refused` into a marker followed by `_startup_refused`, and a reader matching on the code would miss the record. Accepted as a redaction edge case under the bar Mitch set for this work: real credentials are long random strings, and the alternative leaks. The delivery PR that builds it files a Low known issue.
- **A call shape outside the contract test's matrix.** The matrix lists every shape found in the code and in two reviews. A shape met later is added to it.
- **Free fields can log anything.** Accepted: only tokens and keys must stay out, and redaction is by value.
- **Three overlapping changes** (`bi-055-inject-the-clock`, `bi-063-group-source-folders`, `bi-064-node-tests-on-vitest`) edit the same files. Delivery waits for the first two and coordinates test wiring with the third.
- **Open decisions:** the three assumptions in the proposal await Mitch's answer. Each changes one decision above (D2, D7, D2) and no task boundary.
