# Design assessment

## Context and grounding

The [proposal](proposal.md) lists the evidence. In short, the intake server has 16 process entrypoints and two Fastify apps, both with `logger: false`. About 69 log writes in 36 files call `process.stdout/stderr.write` directly, and each site decides its own shape, stream and error detail. Unexpected request errors are not logged at all, and about 40 sites absorb a failure without its cause. `tooling/dev/process.cjs` and `log-format.cjs` already render each service's lines with clock, level and label. pino 10.4.0 is already locked as Fastify's dependency.

**Complexity: medium.** The engine and envelope are small. The work is the error summary rule, the allowlist, Fastify's own log calls, and a migration across every process that must not move any line other processes or docs depend on.

## Goals and constraints

The goals are the [`server-logging` requirements](specs/server-logging/spec.md):

- one envelope;
- declared fields only;
- error summaries without messages;
- request IDs and request records;
- `request_failed` under the client's ID;
- kept causes;
- unchanged interface lines;
- saved dev logs.

Constraints:

- **Shared [code guidelines](../../../CODE_GUIDELINES.md):** pass dependencies explicitly, avoid hidden globals, use typed errors and never classify by message, and name the units of every limit.
- **Intake guidelines:** wrap listener-ignoring callbacks with `settled`.
- **Existing rules:**
  - `access-identity`: no credential in logs.
  - `operations-backup-restore`: fixed startup, drain and refusal codes.
  - The "Never echoed" token rule.
- **Portable paths:** source frames are computed from the module's own location at runtime, never from a configured checkout path.

## Decisions and alternatives

### pino as the engine, behind a typed facade

**Choice.** Add `pino@10.4.0` (the locked version) as a direct `intake-server` dependency. Wrap it in `src/events/log.ts`, which exports:

- the `EventLog` interface;
- `processLog({ role, level, stream })`, which builds the root logger;
- `recordingLog()`, a test double.

No module but `log.ts` imports pino.

The pino settings, each checked in pino 10.4.0's `pino.d.ts`:

| Setting | Value | Why |
| --- | --- | --- |
| Destination | `pino.destination({ dest: 2, sync: true })` | Synchronous writes, so nothing is lost on `process.exit` or a crash. Volume is low enough for the throughput cost to be irrelevant. |
| Transports | none | Worker threads add a startup race that loses lines. |
| `messageKey` | `'event'` | Today's `event` field keeps its name. |
| `timestamp` | `pino.stdTimeFunctions.isoTime` | ISO 8601 UTC time. |
| `formatters.level` | `(label) => ({ level: label })` | Level names that the dev renderer already reads. |
| `base` | `{ role }` | Drops `pid` and `hostname`. |
| `serializers` | none | The facade never hands pino an error object. |

**Rationale.** See the proposal's comparison. pino is already installed, is what Fastify expects, and keeps output plumbing maintained by others. Everything that is policy lives in the facade:

- the field allowlist;
- the error summary rule;
- the level per event.

**Rejected:**

- **Hand-rolled logger.** A close second. It is the fallback if a proof-of-fit check in task 1 fails, and the facade keeps that swap local to `log.ts`.
- **LogTape, winston, consola, OpenTelemetry and pino-pretty.** See the proposal.

**Accepted trade-off.** One more direct dependency, and its default `err` serializer is never used.

### A catalogue declares every event, its level and its fields

**Choice.** `src/events/catalogue.ts` holds one `as const` table that maps each event code to its level and field kinds. A field kind is one of `string`, `number`, `boolean`, `id`, `code` or `error`. Writers call `log.write('lot_claim_retrying', { error })`, and TypeScript derives each event's field types from the table, so an undeclared field or a wrong kind fails typecheck. At runtime the facade:

- drops undeclared fields and counts them in `dropped_fields`;
- clips strings to 256 characters;
- escapes control characters;
- accepts a `code` value only when it is in the catalogue's registered code list (`CODES`), otherwise writing `unregistered_code`, and checks `id` values against a UUID-or-integer pattern;
- passes `error` values through the summary rule.

**Rationale.**

- **One place to review.** Levels and fields can be reviewed together, which applies "One rule, one place" to what is safe to log.
- **Grepable.** An event code can be traced from the terminal to its declaration.
- **Strict typing.** It replaces today's `{ event, ...result }` spreads, which can leak any property added later.

**Rejected:**

- **Free-form `log.info(fields, msg)`.** It cannot keep the allowlist.
- **pino's `redact`.** A denylist by path ([pino docs/redaction.md](https://github.com/pinojs/pino/blob/main/docs/redaction.md)), so a new property leaks by default.

**Accepted trade-off.** Adding an event means editing the catalogue, and a few result spreads become explicit field lists.

### Error summaries: trusted values only

**Choice.** `summarizeError(value, depth)` in `src/events/error-summary.ts` builds the spec's summary. A value reaches it only from a source the code controls:

- **`type`**: the class name when the error is an instance of a registered class (the catalogue's `ERROR_TYPES`: JavaScript's built-in errors, the app's own error classes and `pg`'s `DatabaseError`). Anything else is `external_error`. `error.name` is never read, because any code can set it.
- **`code`**:
  - the error's `code` property or, failing that, its message, when either is in the registered `CODES` list. Many of this codebase's errors use their message as their code, for example `new Error('media_root_required')`. The migration registers each code it moves.
  - Node's system-error codes, only on an error that also has a string `syscall` and a numeric `errno`, matching `^E[A-Z0-9]{1,31}$`.
  - Node's own `ERR_*` codes on built-in error types.
- **`sqlstate`**: for a `DatabaseError` instance, its `code` when it matches `^[0-9A-Z]{5}$`, the rule `raw-output-storage.ts:79` uses today.
- **`syscall`** (`^[a-z_]{1,32}$`) and **`errno`** (an integer), only on a system error as above.
- **`frames`**, up to eight, parsed from the `at … (file:line:col)` lines after the stack's first line:
  - a path under the repository root (found from `log.ts`'s own `import.meta.url`) that names an existing file becomes repo-relative `path:line`;
  - a path inside the repository's `node_modules` becomes its package name, checked against the npm name pattern;
  - anything else, including a path that is not an existing file, becomes `<external>`.

  Existence checks are cached per path. A frame forged inside a message therefore cannot carry text unless it names a real file.
- **`cause`**, recursively, at most 3 levels deep, with a `Set` of visited errors guarding against cycles.
- **`errors`**: a count, for an `AggregateError`.

No message is ever copied as free text. The function never throws: any getter that throws is treated as missing.

**Rationale.**

- **Shapes are not trust.** A code-shaped string is not a safe code. The credential contract accepts printable ASCII (`contracts/src/header.ts:19–27`), so a token can match any short pattern. Only values our code registered, or values from Node's and `pg`'s own error shapes, can be trusted not to carry data.
- **Messages can't be made safe.** They routinely embed values: `pg` detail and constraint values, URLs, file paths, token-bearing request URLs.
- **Codes and frames are enough.** Codes say what failed and frames say where.
- **Consistent with the existing rules.** It follows [#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443) ("its code, never its message") and the `operations-backup-restore` rule.

**Rejected:**

- **Code-shaped messages and names by regex.** The first draft of this plan; review round 1 showed a credential can match.
- **Messages with redaction patterns.** A denylist.
- **Codes only, no frames.** An unregistered failure would be unlocatable.

**Accepted trade-offs:**

- A dependency's free-text-only failure is logged as `external_error` plus frames.
- An unregistered app code reads as absent until the migration registers it, so the catalogue review must cover every code a migrated site can throw.
- Frames reveal the repository's source layout, which is not secret.

**Proof of fit (task 1):**

- Under `tsx`, frames name `.ts` files and source lines.
- A `pg` `DatabaseError` yields `type` and `sqlstate`.
- Credential-like sentinels in `name`, `code`, message, a forged frame line and a nested cause never appear in the output.

**Left unchanged.** The media stop report (`media/stop-report.ts`) keeps its specified message and stack fields (`intake-server/ARCHITECTURE.md`). It is a development-only stop report with its own bounds. Its lines are among what saved dev logs keep, which is why those files are private (see the dev launcher decision). `execution/worker-main.ts:74`'s `console.error(error)` has no such specification and prints the whole raw error, so it moves to the summary.

### Pass the logger explicitly

**Choice.** Each entrypoint builds one root logger with its role and passes it down. Modules receive an `EventLog`:

- through their existing options or dependency objects, such as `SessionRunnerDeps`, `ResearchBrokerDependencies` and the register functions' options;
- or as a new named parameter where none exists.

`child({ … })` adds bindings such as `attempt_id` or `batch_id` where a module already holds them, and each binding is checked against the catalogue's binding allowlist.

**Rationale.** The shared guidelines say "Pass dependencies/configuration explicitly… avoid hidden globals". Explicit loggers also let tests use `recordingLog()` instead of replacing `process.stderr.write`, which several tests do today.

**Rejected:**

- **A module-level singleton set by the entrypoint.** Fewer signature changes, but a hidden global whose state depends on import order. Tests would share it, and library code would log before configuration.
- **`AsyncLocalStorage` with pino's `mixin`.** Hidden context. It is also unproven across DBOS workflow boundaries, and per-request bindings are needed only in the two Fastify apps, which already have `request.log`.

**Accepted trade-off.** Signature changes in about 36 files.

### Web API requests: an adapter, the log controller and explicit lifecycle points

**Choice.**

- **Fastify options on the web API:**
  - `loggerInstance`: `fastifyLogger(log)`, an adapter in `src/events/fastify-logger.ts`. It is not a pino logger. It implements the seven methods Fastify requires (`info`, `error`, `debug`, `fatal`, `warn`, `trace`, `child`; `fastify/lib/logger-factory.js:67–80`). Fastify wraps it with `child({}, { serializers })` (`fastify/lib/logger-pino.js:28–36`); the adapter ignores the options, so Fastify's `err` and `req` serializers never run. Each method writes `framework_<level>` with Fastify's error `code` only when registered or `FST_ERR_*`-shaped, and drops the message and every attached object. `child(bindings)` keeps only a UUID `reqId` as `request_id`.
  - `genReqId: () => randomUUID()`.
  - `requestIdHeader: false`, the default (`fastify/lib/config-validator.js`).
  - `logController`: a subclass of Fastify's `LogController` (`fastify/lib/log-controller.js`). `incomingRequest` writes nothing. `requestCompleted`, which Fastify calls on the response's `finish` or `error` (`fastify/lib/reply.js:974–1019`), writes `request_completed`. The default-error-handler path writes nothing, because `setErrorHandler` owns it.
- **Explicit lifecycle points** where Fastify's completion doesn't fire:
  - an `onRequestAbort` hook writes `request_aborted`;
  - the live-update route's WebSocket handler writes `request_completed` with status 101 when it accepts the upgrade, since `@fastify/websocket` hijacks the reply (`@fastify/websocket/index.js:203–214`);
  - refused upgrades already finish normally and are covered.
  - The drain-time 503 Fastify sends before routing (`fastify/lib/route.js:484–506`) is deliberately unrecorded; `web_draining` marks the period.
- **Record fields:** `request_id`, `method`, `route` (`request.routeOptions.url`, or null when unmatched), `status` and `duration_ms`. Health, readiness and static assets log at `debug`, others at `info`.
- **Errors:** `setErrorHandler` writes `request_failed` with the request ID and error summary whenever it answers 500. A 4xx `invalid_request` writes nothing extra.
- **Listen address:** `listen` gets `listenTextResolver: () => 'listening'`, so the address is never formatted (`fastify/lib/server.js:376–394`).

**Rationale.**

- `logController` is Fastify 5.12's supported hook for its request lines; `disableRequestLogging` is deprecated in its favour (`fastify.d.ts:135`).
- A non-pino adapter is the only way to keep Fastify's own serializers out. pino's `child()` does not apply `hooks` (`pino/lib/proto.js:85–176`), so the first draft's `logMethod` hook would never have run.
- Route patterns, not URLs, keep path IDs and query strings out. Random IDs make `correlation_id` unique across restarts.

**Rejected:**

- **A pino child with `hooks.logMethod`.** Does not work, as above.
- **Our own `onResponse` hook only.** It misses responses that fail after headers are sent. It remains the fallback if `logController` misbehaves.
- **Honouring a client `x-request-id`.** It would let a client choose log identities.

**Proof of fit (task 3).** Real-socket tests on the web app assert:

- one record per request for a normal request, a 500, a 409, a refused upgrade, an accepted live upgrade and an abandoned request;
- `request_failed`'s ID equals the response's `correlation_id`;
- Fastify's own emissions (a client error, a malformed body) produce only `framework_*` records;
- no record contains a header value, query string, body or the probe token.

### Session tool server: its own failure boundary

**Choice.** The MCP tool server (`agents/tools/server.ts`) hijacks every reply before its capability lookup (`:250–258`) and hands the raw response to the protocol transport (`:305–314`). A rejection there reaches Fastify's already-sent branch and never reaches `setErrorHandler` (`fastify/lib/reply.js:107–112`, `fastify/lib/wrap-thenable.js:62–70`). The tool server therefore:

- gets the same adapter and `genReqId`, so Fastify's own lines are safe;
- wraps `handle` in its own `try`/`catch`. A failure writes `tool_request_failed` with the request ID and summary, then answers 500 `{"error":"tool_request_failed"}` if headers have not been sent, or destroys the socket if they have.

The tool-call catch keeps `session_tool_failed` and gains the summary. Its code comes from the registered list instead of the message regex at `:283`.

**Rationale.** The agent sees a definite failure instead of a hung connection, and the operator has a record. The tool server has no `correlation_id` in its responses, so the ID stays internal.

**Rejected:** putting the tool server under the web API's error handler. That cannot work through a hijacked reply.

### Absorbed failures: a failure-run helper and a catch audit

**Choice.** `failureRun(log, { failed, recovered })` returns an object with `failed(error)` and `succeeded()`. It writes the `failed` event once when a run of failures starts and the `recovered` event once when the run ends. Its state is one in-memory boolean per loop, the pattern `processing/match/sweep.ts` already hand-codes. Every retry site uses it.

Every place in `intake-server/src` that catches a failure is classified. That covers `.catch(` handlers, `settled()` escapes, language `try`/`catch` blocks and `'error'` event listeners. Each is one of:

- **absorbed work**: the process carries on without the work's result. It gets a `warn` record with its summary. Examples: the target-health poll's scope read (`header/binding.ts:75–90`), a live-update socket closed on a projection fault (`live/routes.ts:156–161`), and the operator-review delivery (`operator-review/routes.ts:77–86`).
- **propagated**: rethrown, or converted to a typed result or refusal that its caller reports. No record here; the caller's boundary owns it.
- **deliberate refusal**: an expected domain outcome answered to the user, such as a 409. No record.
- **cleanup**: a rollback, closing a client or deleting a temporary file. Silent, with a one-line comment naming why, for example `// cleanup: the connection is being discarded`.

Ownership is by directory, so no site falls between PRs:

| Task (PR) | Directories |
| --- | --- |
| 3 (PR-A) | `main.ts`, `config.ts`, `api/`, `attention/`, `capture/`, `header/`, `inbox/`, `inventory/`, `live/`, `operator-review/`, `records/`, `review/`, `processing/match/` |
| 4 (PR-B) | `db/`, `dev/`, `digest.ts`, `events/`, `execution/`, `media/`, `operations/`, the rest of `processing/`, `research/`, `workers/` |
| 5 (PR-C) | `agents/` |

Each task records its search (`rg -n '\.catch\(|settled\(|catch \{|catch \(|on\(.error.' <its directories>`) and every match's class in `notes.md`.

**Rationale.** The spec requires one record per run, not per retry, so a dead dependency doesn't flood the log. Marking cleanup explicitly makes a silent catch a reviewed choice instead of an accident.

**Rejected:** a lint rule banning empty catch handlers. It is too blunt for cleanup paths, and comment-marked cleanup gives the same review signal. A future lint rule can build on the markers.

### Streams and interface lines

**Choice.**

- Every log record goes to stderr.
- These keep their exact text and stream, written by `writeMarker` and `writeResult` helpers in `src/events/interface-lines.ts` that bypass the logger:
  - ready markers (`web_ready`, `DEV_*_READY`, the supervisor and runner ready prose, `FIGURE_RENDER_READY`, `SYNTHETIC_PROCESSING_READY`);
  - `bench-turn-claimed`;
  - command results (`designation_*`, `operations_complete`, `operations_refused`, `retained_apply_*`, `held_capacity_checked`, `Intake migrations verified.`, the media worker outcome messages, the GC result).
- `web_draining` and `web_startup_refused` stay fixed-code records with no error summary, as `operations-backup-restore` requires, and move to stderr as log records. Nothing outside `intake-server` reads them from stdout: `operations.test.ts:184` reads the combined output.
- Lifecycle events (startup refusals, `web_draining`, the `*_stopped` events) are marked `always` in the catalogue and bypass the level filter, so `INTAKE_LOG_LEVEL=error` cannot suppress the drain record `operations-backup-restore` requires.

**Rationale.** Diagnostics on stderr and results on stdout is the convention the CLI commands half follow already. The launcher merges both streams, so a developer sees no difference.

**Rejected:** keeping each record on today's stream. It means less test churn but leaves no rule to follow.

**Accepted trade-off.** Tests that read `figure_render` and `held_capacity_released` from stdout switch to stderr.

### Dev launcher: renderer and saved runs

**Choice.**

- **Renderer.** `log-format.cjs`:
  - uses a record's `time` for the clock column when present;
  - hides `role`, because the service label already shows it;
  - renders an `error` summary compactly, as `error=DatabaseError sqlstate=23505 at intake-server/src/capture/repository.ts:412`.
- **Saved runs.** `process.cjs`'s `launch` appends each child's lines unchanged to `<state>/dev-logs/<run>/<service>.log`:
  - `<state>` is the development state directory that `dev.cjs` already resolves (`stateDirectory` in `intake-server/src/dev/pg-identity.ts`: `INTAKE_DEV_STATE` or `~/.local/state/bench-intake`).
  - Directories are created `0700` and files `0600`.
  - If the resolved directory is inside the repository, saving is refused with one warning. `requireUnpublished` makes the same check for secrets, because the frontend dev server can serve any file in the checkout not on `frontend/vite.config.ts`'s deny list.
  - `<run>` is the launcher's start time as `YYYYMMDDTHHMMSSZ` plus a random 6-hex suffix. Each run directory holds an `owner` file with the launcher's PID and start time.
  - Retention runs at start and removes the oldest finished runs beyond ten. A run is finished when its owner process is gone, or when no `owner` file exists and nothing in the run changed within the last hour. PID reuse can only keep a run longer, never delete a live one. The owner file is removed on clean exit.
  - Both streams go to one file in arrival order. The service names are the launcher's own (`api`, `apply`, `media`, `agents`, `processing`, `inventory`, `ui`, …).
  - A writer that reaches `MAX_SERVICE_LOG_BYTES` (20 MiB) writes one `{"event":"dev_log_truncated"}` line and stops. Any file error prints one launcher warning and disables saving for that service.
- **Not saved.** Setup and migration steps run through `run()` with inherited stdio and are not saved. That is a recorded limitation.
- **Who can read saved lines.** Saved lines include today's legacy output until each migration lands, including the media stop report's clipped messages and stacks. That is why the files are private and outside the checkout, not because the new records need it.

**Rationale.** It reuses the formatter the team already reads. Raw lines keep files greppable and parseable by `jq`. The state directory already holds the developer's private dev state.

**Rejected:**

- **pino-pretty.** It would duplicate the renderer.
- **Saving rendered lines.** They lose structure.
- **One combined file.** Harder to follow one service.
- **`.temp/dev-logs/` in the checkout.** The first draft. Review round 1 showed the Vite dev server can serve it.

## State, authority and failure behavior

- **No persisted state.** The failure-run helper keeps one in-memory boolean per loop, reset by restart, which is correct: a restart writes `failed` again on its first failure. Saved dev logs are developer files outside the app's state and retention rules.
- **Authority.** No new capability. The change narrows what reaches logs: the catalogue allowlist, the trusted-value summary rule, and Fastify's text and serializers dropped.
- **Saved dev log runs.** Each run's `owner` file is set at launcher start, read by later launchers' retention, and removed on clean exit. Its invariant is that a run whose launcher is alive is never removed. These are developer files, not app state.
- **Failure of logging itself.** A synchronous write to a closed stderr throws `EPIPE`. `log.ts` catches write errors, stops writing for that process and never lets them escape into the caller's control flow.
- **Request ID format.** `correlation_id` stays an opaque string. The contracts type it as `string` (`api/errors.ts:15`), and the frontend does not read it.
- **Coordination with `name-agent-failure-causes`.** That plan adds fixed events (`turn_end_field_dropped`, `journal_detail_unavailable`) in `shared-vm/turn-end.ts` and the guest. Whichever change merges second declares those events in the catalogue and moves their writes onto `EventLog`, keeping the event names. Turn failure classification and the coordinator cause of [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441)/[#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443) stay with that plan.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Envelope, levels, `invalid_log_level` | Fast unit tests of `processLog` writing to a buffer stream | The facade's output shape |
| Allowlist and clipping | Unit tests, including a token-bearing field; a type test (`@ts-expect-error`) for an undeclared field | Compile-time and runtime field control |
| Error summary | Unit tests: a registered code in the message; credential-like sentinels in `name`, `code`, message, a forged frame line and a nested cause; a cause cycle; a thrown string; a throwing getter; a frame-path mapping table; a PG-tier test with a real `pg` unique violation | Only trusted values leave the summary |
| Sync flush | Process test: a tsx child logs then calls `process.exit(1)`, and a child throws uncaught after logging; both records arrive | No loss at exit |
| Request records and IDs | Real-socket tests on `createServer` with an injected `recordingLog`: completion, a 500 under the response's ID, a 409 refusal, refused and accepted upgrades, an abandoned request, a client `x-request-id` ignored, health at debug, Fastify's own client-error and malformed-body emissions | The Fastify integration and lifecycle points |
| Tool server boundary | Process test over a real connection: a rejected capability lookup gives `tool_request_failed` and a 500, not a hang | The hijacked-reply boundary |
| Lifecycle bypass | Process test: web at `INTAKE_LOG_LEVEL=error` receives SIGTERM, writes `web_draining`, exits 0 | The `operations-backup-restore` drain record |
| No secret in logs | Process test extending `operations.test.ts`'s absence checks: saved replacement token, target read failure and forced 500, then scan all stderr for the raw and JSON-escaped token, API key and DB URL | The `access-identity` scenario on the real web process |
| Kept causes | Unit tests of `failureRun`; the existing sweep, lot-claim and coordinator tests switched to `recordingLog` with an injected failure, including the #507 release-write rejection | Per-site behavior |
| Interface lines | Existing launcher, relay and process tests (`dev-log-format`, `relay-turns`, `startup`, `stale-slots`, `figure-renders`, designation) pass with only stream changes | No consumer broke |
| Renderer and saved runs | `tooling/tests` for the renderer (new envelope, error summary) and, under a temporary state directory, for permissions, a refused in-repository directory, retention with a live owner and an ownerless stale run, truncation, an unwritable directory and the real service names | Launcher behavior |
| Catch audit | Each task records its search over its directories and every match's class in `notes.md` | Coverage of absorbed failures |

The full PostgreSQL and process tiers run in CI. Locally, only the files covering each PR run, per `AGENTS.md`. Saved logs are not tested on a real VM; the relay test covers the guest's protocol line.

## Migration, rollout and recovery

- **No data migration and no deployed log consumers.** The app runs locally, and no log pipeline reads these records.
- **Order:** the renderer reads both shapes before any service emits the new envelope (PR-A). Services then move one group per PR. Each PR updates the tests and docs that name its lines: `intake-server/ARCHITECTURE.md` "Never echoed", and `tooling/deployment/README.md` for `vm_*` timing and `vm_turn_capacity`, which become stderr records with the same names and fields.
- **Rollback.** Reverting a PR restores that group's direct writes. The renderer keeps reading the old shape.

## Risks and open decisions

**Risks:**

- **Signature churn could conflict with active agent-area changes.** Mitigation: the agent and VM group goes in its own PR (PR-C), rebased last, and coordinates with `name-agent-failure-causes` as above.
- **Frames under tsx may not map to `.ts` lines in every process,** for example the VM guest bundle. Mitigation: proof of fit in task 1. If a bundle has no source maps, its frames fall back to bundle-relative positions, which is recorded as a limit.
- **Fastify's `logController` is newer API.** Mitigation: proof of fit in task 3, with the `onResponse` fallback.
- **Registered codes lag the code base.** An unregistered code reads as absent. Mitigation: each migration task registers every code its sites throw, and a unit test fails when a startup allowlist (`startupFailureCode`, the worker `safeCodes`) names a code the catalogue lacks.

**Open decisions:** the proposal's three (error detail, streams, saved dev logs) are resolved here as recommended, pending Mitch's confirmation. Changing one changes the spec's matching requirement and the tasks that implement it.
