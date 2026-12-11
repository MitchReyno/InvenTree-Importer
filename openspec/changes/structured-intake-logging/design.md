# Design assessment

## Context and grounding

The [proposal](proposal.md) lists the evidence. In short:

- The intake server has 16 process entrypoints and two Fastify apps, both with `logger: false`.
- About 69 log writes in 36 files call `process.stdout/stderr.write` directly, and each site decides its own shape, stream and error detail.
- Unexpected request errors are not logged at all, and about 40 sites absorb a failure without its cause.
- `tooling/dev/process.cjs` and `log-format.cjs` already render each service's lines with clock, level and label.

**Complexity: medium.** The writer and envelope are small. The work is in three places, each a plan-wide rule below:

- what an error summary may contain;
- seeing every way a request can end;
- where saved logs may be written.

Two review rounds found new cases in each, so each is stated once as a rule that makes the class impossible, rather than as a list of cases.

## Goals and constraints

The goals are the [`server-logging` requirements](specs/server-logging/spec.md):

- one envelope;
- declared fields only;
- error summaries from trusted values;
- web API request IDs and records;
- `request_failed` under the client's ID;
- the tool server's failure boundary;
- kept causes;
- unchanged interface lines;
- private saved dev logs.

Constraints:

- **Shared [code guidelines](../../../CODE_GUIDELINES.md):** pass dependencies explicitly, avoid hidden globals, use typed errors and never classify by message, and name the units of every limit.
- **Intake guidelines:** wrap listener-ignoring callbacks with `settled`.
- **Existing rules:**
  - `access-identity`: no credential in logs.
  - `operations-backup-restore`: fixed startup, drain and refusal codes.
  - The "Never echoed" token rule.
- **Portable paths:** roots are found from the module's own location or the resolved state directory at runtime, never from a configured checkout path.

## Plan-wide rules

### Rule 1: every string in a summary comes from a set fixed before the error existed

An error summary may contain only:

- strings that are members of sets the code builds itself;
- integers.

The sets:

| Set | Built from |
| --- | --- |
| `CODES` | The catalogue's registered codes. This includes chosen Node system codes such as `ECONNREFUSED` and `ETIMEDOUT`, and chosen Fastify `FST_ERR_*` codes. |
| `ERROR_TYPES` | A fixed map from constructor to label, matched by `instanceof`. |
| `SQLSTATES` | PostgreSQL's documented SQLSTATE codes, as a constant table. |
| `SYSCALLS` | A fixed list such as `connect`, `open`, `read`, `write`, `getaddrinfo`. |
| `SOURCE_FILES` | The repository's source files, enumerated once from `intake-server/src`, `contracts/src` and `media-decoder/src` at first use. |
| `PACKAGES` | The installed package names, read once from the repository's `node_modules`. |

A value that is not in its set is left out, or for `type` becomes `external_error`. A line number is kept only as an integer and only beside a member of `SOURCE_FILES`.

No string is ever accepted because of its shape. Round 1 showed a credential can match a code pattern (the credential contract accepts printable ASCII, `contracts/src/header.ts:19–27`). Round 2 showed shape checks on system fields and file existence were the same mistake.

**Test.** A seeded generator puts random printable-ASCII strings, including ones that match every pattern the old drafts used and ones naming real repository files, into every field of an error and its causes, and into forged stack lines. It asserts that every string in the output is a member of its set. The seed and inputs are printed on failure.

### Rule 2: one recorder per request owns its record

Every request that reaches Fastify's `onRequest` gets a once-only recorder. The recorder writes exactly one record, and is fed by every way a request ends:

- the raw response's `finish`, `error` and `close`;
- the request's abort;
- the live route's accepted upgrade.

Whichever comes first decides the record:

- `request_completed`, with the response's status;
- `request_aborted`, when the response closed before finishing;
- `request_completed` with status 101, for an accepted upgrade.

Later endings are ignored. Fastify's own request log lines are switched off entirely: every `LogController` method writes nothing, including `serviceUnavailable` (`fastify/lib/log-controller.js:157–165`). The recorder therefore has no competitor.

A request Fastify answers before `onRequest`, such as the drain-time 503 (`fastify/lib/route.js:484–506`), has no recorder and no record; `web_draining` marks the period.

**Test.** A seeded sequence test, per the implementation standards, drives a real server through random endings:

- normal finish;
- a handler throw;
- a client close before, during and after the handler;
- a partial upload;
- refused and accepted upgrades;
- drain.

After each run it checks the invariant: exactly one record per request that reached `onRequest`, none for one that did not, and a `request_failed` exactly when the client received `internal_error`.

### Rule 3: no file effect before the root is verified, and only inside it

The launcher saves and prunes logs only under a root it has verified in the same run:

- `<state>/dev-logs` exists or is created by it;
- it is not a symlink, and its real path equals its resolved path;
- it is owned by the current user with mode `0700`; a looser mode is refused, not fixed;
- its real path is not inside the repository's real path.

Run directories are created inside it with `mkdtemp`. Retention touches only entries that match the run-name pattern, are directories, are not symlinks, and are finished by the rule below.

**Finished.** Each run directory holds an `owner` record, written first. It holds the launcher's PID and start time, and on clean exit its `ended_at`. A run is finished when:

- `ended_at` is set; or
- the owner PID is gone; or
- there is no owner record and the directory is more than an hour old (an interrupted startup).

The record is kept after exit, so eleven quick clean runs still prune to ten. PID reuse can only keep a run longer, never delete a live one.

**Test.** Under a temporary state directory:

- an aliased root;
- a pre-existing `0755` root;
- a root inside the repository;
- eleven recent clean exits alongside a live run and an ownerless stale run;
- a symlinked run entry.

Each is refused or kept as the rule says.

## Decisions and alternatives

### An in-house writer behind a typed facade

**Choice.** `src/events/log.ts` exports:

- the `EventLog` interface;
- `processLog({ role, level, fd })`, which builds the root logger;
- `recordingLog()`, a test double.

It writes each record with `fs.writeSync(fd, line)`: JSON, one line, synchronous. A write error (`EPIPE` on a closed stderr) disables writing for the process and never escapes into the caller. Levels are a fixed order (`debug` < `info` < `warn` < `error`). `child(bindings)` returns a logger whose records also carry those bindings, each checked against the catalogue's binding list. There is no dependency.

**Rationale.** The proposal first recommended pino as the engine, for its Fastify integration and maintained output plumbing. Review round 1 showed Fastify's integration must go through our own adapter (below), because Fastify wraps any logger it is given with its own serializers. That left pino supplying only a sync JSON writer and a level filter. Those are about 40 lines, which the facade's tests already cover. pino would also have to be bundled into the VM guest (`intake-server/scripts/build-guest.cjs`), a new risk for no remaining gain.

**Rejected:**

- **pino 10.4.0 behind the same facade.** As above. It remains a drop-in engine if throughput ever matters, since only `log.ts` would change.
- **LogTape, winston, consola, OpenTelemetry and pino-pretty.** See the proposal.

**Accepted trade-off.** We own about 150 lines of writer and child logic, with their tests.

### A catalogue declares every event, its level and its fields

**Choice.** `src/events/catalogue.ts` holds one `as const` table that maps each event code to:

- its level;
- whether it is `always` written (lifecycle events: startup refusals, `web_draining`, the `*_stopped` events);
- its field kinds: `string`, `number`, `boolean`, `id`, `code` or `error`.

The file also holds the Rule 1 sets. Writers call `log.write('lot_claim_retrying', { error })`, and TypeScript derives each event's field types from the table. At runtime the facade:

- drops undeclared fields and counts them in `dropped_fields`;
- clips strings to 256 characters and escapes control characters;
- accepts a `code` field only from `CODES`, otherwise writing `unregistered_code`;
- checks `id` values against a UUID-or-integer pattern;
- passes `error` values through the summary.

`always` events bypass the level filter, so `INTAKE_LOG_LEVEL=error` cannot suppress the drain record `operations-backup-restore` requires.

**Rationale.** Levels, fields and trusted sets can be reviewed in one place, and an event code can be traced from the terminal to its declaration. Typed fields replace today's `{ event, ...result }` spreads, which leak any property added later.

**Rejected:**

- **Free-form `log.info(fields, msg)`.** It cannot keep the allowlist.
- **Denylist redaction.** A new property leaks by default.

**Accepted trade-off.** Adding an event or code means editing the catalogue. A unit test fails when a startup allowlist (`startupFailureCode`, the worker `safeCodes`) names a code `CODES` lacks.

### Error summaries under Rule 1

**Choice.** `summarizeError(value)` in `src/events/error-summary.ts` returns:

- `type`: from `ERROR_TYPES`, else `external_error`; `non_error` for a thrown non-error.
- `code`: the error's `code` property, or else its message, when the value is in `CODES`.
- `sqlstate`: for a `DatabaseError`, its `code` when it is in `SQLSTATES`.
- `syscall` from `SYSCALLS`, and `errno` as an integer, on a system error.
- `frames`: up to eight, parsed from the stack's `at` lines. Each is a `SOURCE_FILES` member with its line, a `PACKAGES` member, or `<external>`.
- `cause`: the same summary, at most 3 deep, with a visited set against cycles.
- `errors`: a count, for an `AggregateError`.

It never throws: any getter that throws is treated as missing. In the VM guest, which runs a bundle without the repository, `SOURCE_FILES` and `PACKAGES` are empty and frames read `<external>`; codes and types still work.

**Rationale.**

- Messages routinely embed values (`pg` detail and constraint values, URLs, paths, token-bearing request URLs), and no shape test separates a code from a credential.
- Codes say what failed and frames say where.
- It follows [#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443) ("its code, never its message").

**Rejected:**

- **Shape-checked codes, names and frames.** Rounds 1 and 2.
- **Messages with redaction.** A denylist.
- **Codes only, no frames.** An unregistered failure would be unlocatable.

**Accepted trade-offs:**

- A dependency's free-text-only failure reads as `external_error` plus frames.
- An unregistered app code reads as absent until registered, so each migration task registers every code its sites throw.
- Guest frames are `<external>`.

**Left unchanged.** The media stop report (`media/stop-report.ts`) keeps its specified message and stack fields (`intake-server/ARCHITECTURE.md`); the spec states this exception. `execution/worker-main.ts:74`'s `console.error(error)` has no such specification, so it moves to the summary.

### Pass the logger explicitly

**Choice.** Each entrypoint builds one root logger with its role and passes it down. Modules receive an `EventLog`:

- through their existing options or dependency objects, such as `SessionRunnerDeps`, `ResearchBrokerDependencies` and the register functions' options;
- or as a new named parameter where none exists.

**Rationale.** The shared guidelines say "Pass dependencies/configuration explicitly… avoid hidden globals". Tests use `recordingLog()` instead of replacing `process.stderr.write`.

**Rejected:**

- **A module-level singleton.** A hidden global with import-order state.
- **`AsyncLocalStorage`.** Hidden context, unproven across DBOS workflows.

**Accepted trade-off.** Signature changes in about 36 files.

### Fastify: an adapter, a silent log controller and the Rule 2 recorder

**Choice.**

- **Fastify options:**
  - `loggerInstance`: `fastifyLogger(log)` in `src/events/fastify-logger.ts`. It implements the seven methods Fastify requires (`fastify/lib/logger-factory.js:67–80`). Fastify wraps it with `child({}, { serializers })` (`fastify/lib/logger-pino.js:28–36`); the adapter ignores the options, so Fastify's `err` and `req` serializers never run. Each call writes `framework_<level>` with Fastify's error `code` only when it is in `CODES`, and drops the message and every object.
  - `genReqId: () => randomUUID()`.
  - `requestIdHeader: false`, the default.
  - `logController`: a subclass whose every method writes nothing. Fastify 5.12 replaces `disableRequestLogging` with this option (`fastify.d.ts:135`).
- **Hooks:** an `onRequest` hook creates the Rule 2 recorder and subscribes it to `reply.raw` and `request.raw`. The live route's WebSocket handler tells the recorder it accepted the upgrade.
- **Record fields:** `request_id`, `method`, `route` (`request.routeOptions.url`, or null when unmatched), `status` and `duration_ms`. Health, readiness and static assets log at `debug`.
- **Errors:** `setErrorHandler` writes `request_failed` with the request ID and summary whenever it answers 500.
- **Listen address:** `listen` uses `listenTextResolver: () => 'listening'` (`fastify/lib/server.js:376–394`).

**Rationale.** pino's `child()` ignores `hooks` (`pino/lib/proto.js:85–176`), so only a non-pino adapter keeps Fastify's serializers out. Route patterns keep path IDs and queries out. Random IDs make `correlation_id` unique across restarts.

**Rejected:**

- **Fastify's `requestCompleted` and `onRequestAbort` as the record source.** They miss a fully received request whose client closes mid-handler, and log on their own during drain (round 2).
- **Honouring a client `x-request-id`.** It would let a client choose log identities.

### Session tool server: a recorder and a pre-transport boundary

**Choice.** The MCP tool server (`agents/tools/server.ts`) gets:

- the same adapter, `genReqId` and silent controller;
- the Rule 2 recorder, so every request, including one Hono answers 500 inside the transport, gets one `tool_request_completed` or `tool_request_aborted` record with its status;
- a `try`/`catch` around everything before `transport.handleRequest` (capability lookup and `server.connect`). A failure there writes `tool_request_failed` with the summary and answers 500 `{"error":"tool_request_failed"}` if nothing has been sent, or destroys the socket.

The tool-call catch keeps `session_tool_failed` and gains the summary, with its code from `CODES` instead of the message regex at `:288`.

**Not owned.** Inside `transport.handleRequest`, `@modelcontextprotocol/node` 2.1.2 calls `@hono/node-server`'s request listener with no error handler (`dist/index.mjs:237–244`). Hono answers fetch failures with 500 (`:876`), and on a response failure prints the raw error and writes its message (`:877–889`). The recorder sees the status, but not the cause. Hono's raw print is a pre-existing defect, filed as [#631](https://github.com/MitchReyno/InvenTree-Importer/issues/631).

**Rationale.** Owning Hono's boundary means replacing the MCP Node adapter, which is out of proportion here. The recorder still gives every tool request a record.

**Rejected:** putting the tool server under the web API's error handler. A hijacked reply never reaches it.

### Absorbed failures: a failure-run helper and a catch audit

**Choice.** `failureRun(log, { failed, recovered })` writes the `failed` event once when a run of failures starts and `recovered` once when it ends. Its state is one in-memory boolean per loop, as `processing/match/sweep.ts` hand-codes today.

Every place in `intake-server/src` that catches a failure is classified. That covers `.catch(` handlers, `settled()` escapes, language `catch` blocks and `'error'` listeners. Each is one of:

- **absorbed work**: it gets a `warn` record with its summary. Examples: the target-health scope read (`header/binding.ts:75–90`), a live-update socket closed on a projection fault (`live/routes.ts:156–161`), and the operator-review delivery (`operator-review/routes.ts:77–86`).
- **propagated**: rethrown, or turned into a typed result its caller reports.
- **deliberate refusal**: an expected domain outcome answered to the user.
- **cleanup**: silent, with a one-line comment naming why.

Ownership is by directory:

| Task (PR) | Directories |
| --- | --- |
| 3 (PR-A) | `main.ts`, `config.ts`, `api/`, `attention/`, `capture/`, `header/`, `inbox/`, `inventory/`, `live/`, `operator-review/`, `records/`, `review/`, `processing/match/` |
| 4 (PR-B) | `db/`, `dev/`, `digest.ts`, `events/`, `execution/`, `media/`, `operations/`, the rest of `processing/`, `research/`, `workers/` |
| 5 (PR-C) | `agents/` |

Each task records its search and every match's class in `notes.md`. The message-regex code gates are among them:

- `dev/retained-grants.ts:43`, `dev/setup.ts:210` and `operations/retained-apply-main.ts:23` (task 4);
- `agents/tools/server.ts:288` (task 5).

These move to `CODES`, registering every code their paths throw, so command output is unchanged.

**Rejected:** a lint rule banning empty catch handlers. It is too blunt for cleanup; the comment markers give the review signal.

### Streams and interface lines

**Choice.**

- Every log record goes to stderr.
- These keep their exact bytes and stream through `writeMarker` and `writeResult` in `src/events/interface-lines.ts`, which bypass the logger:
  - ready markers (`web_ready`, `DEV_*_READY`, the supervisor and runner ready prose, `FIGURE_RENDER_READY`, `SYNTHETIC_PROCESSING_READY`);
  - `bench-turn-claimed`;
  - command results (`designation_*`, `operations_complete`, `operations_refused`, `retained_apply_*`, `held_capacity_checked`, `Intake migrations verified.`, the media worker outcome messages, the GC result).
- `web_draining` and `web_startup_refused` stay fixed-code `always` records with no summary, and move to stderr. `operations.test.ts:184` reads the combined output.

**Rationale.** Diagnostics on stderr and results on stdout. The launcher merges both, so a developer sees no difference.

**Accepted trade-off.** Tests that read `figure_render` and `held_capacity_released` from stdout switch to stderr.

### Dev launcher: renderer, configuration and saved runs

**Choice.**

- **Renderer.** `log-format.cjs`:
  - uses a record's `time` for the clock column when present;
  - hides `role`, because the service label already shows it;
  - renders an `error` summary compactly, as `error=DatabaseError sqlstate=23505 at intake-server/src/capture/repository.ts:412`.
- **Configuration.** `INTAKE_LOG_LEVEL` is added to the launcher's environment allowlist (`tooling/dev/environment.cjs`) and forwarded to the services it starts (`tooling/dev/stack.cjs:93–96`). It is read from the shell or the selected env file like the other `INTAKE_*` settings, and nothing else is widened. Task 3 owns this, with a launcher test.
- **Saved runs.** Under Rule 3, `process.cjs`'s `launch` appends each child's lines unchanged to `<state>/dev-logs/<run>/<service>.log`:
  - `<state>` is the state directory `dev.cjs` already resolves (`stateDirectory` in `intake-server/src/dev/pg-identity.ts`: `INTAKE_DEV_STATE` or `~/.local/state/bench-intake`).
  - Files are `0600`.
  - Service names are the launcher's own (`api`, `apply`, `media`, `agents`, `processing`, `inventory`, `ui`, …).
  - A writer that reaches `MAX_SERVICE_LOG_BYTES` (20 MiB) writes one `{"event":"dev_log_truncated"}` line and stops. Any file error prints one launcher warning and disables saving for that service.
- **Not saved.** Setup and migration steps run through `run()` with inherited stdio and are not saved.

**Rationale.** It reuses the formatter the team already reads, and raw lines stay greppable. The files are private and outside the checkout because saved lines include legacy output until each migration lands, including the media stop report's clipped messages and stacks. The Vite dev server can serve anything in the checkout that `frontend/vite.config.ts` doesn't deny (round 1).

**Rejected:**

- **pino-pretty.** It would duplicate the renderer.
- **Saving rendered lines.** They lose structure.
- **`.temp/dev-logs/` in the checkout.** Servable.

## State, authority and failure behavior

| State | Meaning | Set by | Cleared by | Read by | Invariant |
| --- | --- | --- | --- | --- | --- |
| Failure-run flag (memory) | A run of failures is in progress for one loop | `failed()` | `succeeded()`; restart | `failureRun` | One `failed` record per run, one `recovered` after it |
| Request recorder (memory) | Whether this request's record is written | `onRequest` | First ending | The recorder | Exactly one record per request that reached `onRequest` |
| Run `owner` record (developer file) | Launcher PID, start time, `ended_at` | Launcher start; clean exit sets `ended_at` | Retention, with its run | Later launchers' retention | A run whose launcher is alive is never removed |

Further points:

- **No app state.** The change persists nothing in the app.
- **Authority.** No new capability. The change narrows what reaches logs: the catalogue allowlist, Rule 1 summaries, and Fastify's text and serializers dropped.
- **Request ID format.** `correlation_id` stays an opaque string (`api/errors.ts:15`); the frontend does not read it.
- **Coordination with `name-agent-failure-causes`.** That plan adds fixed events (`turn_end_field_dropped`, `journal_detail_unavailable`) in `shared-vm/turn-end.ts` and the guest. Whichever change merges second declares them in the catalogue and moves their writes onto `EventLog`, keeping the names. The coordinator cause of [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441)/[#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443) stays with that plan.

## Verification strategy

| Outcome or risk | Check | Boundary it establishes |
| --- | --- | --- |
| Envelope, levels, `always`, `invalid_log_level` | Fast unit tests of `processLog` writing to a temporary fd | The facade's output |
| Allowlist and clipping | Unit tests and a `@ts-expect-error` type test | Compile-time and runtime field control |
| Rule 1 | The seeded generator test above; a PG-tier test with a real `pg` unique violation | Only set members leave a summary |
| Sync flush | Process test: a tsx child logs then calls `process.exit(1)`, and another throws uncaught after logging; both records arrive | No loss at exit |
| Rule 2 (web) | The seeded real-socket sequence test above, plus a 500 under the response's ID, a 409, a client `x-request-id` ignored, health at debug, and Fastify's own client-error and malformed-body emissions | One record per request; Fastify's text dropped |
| Tool server | Process test over a real connection: a rejected capability lookup gives `tool_request_failed` and a 500; a fault injected inside the transport gives a `tool_request_completed` with status 500 | The pre-transport boundary and the recorder |
| Lifecycle bypass | Process test: web at `INTAKE_LOG_LEVEL=error` receives SIGTERM, writes `web_draining`, exits 0 | The drain record |
| Level forwarding | Launcher test: `INTAKE_LOG_LEVEL` from the env file reaches a launched service, and an unrelated variable does not | Configuration path |
| No secret in logs | Process test extending `operations.test.ts`: saved replacement token, target read failure and forced 500; all stderr is scanned for the raw and JSON-escaped token, API key and DB URL | `access-identity` on the real web process |
| Kept causes | `failureRun` unit tests; the sweep, lot-claim and coordinator tests on `recordingLog`, including the #507 release-write rejection | Per-site behavior |
| Interface lines | The launcher, relay and process tests that read them (`dev-log-format`, `relay-turns`, `startup`, `stale-slots`, `figure-renders`, designation) pass with only stream changes | No consumer broke |
| Guest bundle | `intake-server/scripts/build-guest.cjs` builds; the relay test and a bundled-guest run show the exact `bench-turn-claimed` line and envelope records; deployed-runner qualification per `tooling/deployment/README.md` when a VM is available, otherwise recorded as unverified | The deployed guest |
| Rule 3 | The temporary-state tests above | Private storage and retention |
| Catch audit | Each task's recorded search and classification | Coverage of absorbed failures |

The full PostgreSQL and process tiers run in CI. Locally, only the files covering each PR run, per `AGENTS.md`.

## Migration, rollout and recovery

- **No data migration and no deployed log consumers.**
- **Order:** the renderer reads both shapes before any service emits the new envelope (PR-A). Services then move one group per PR. Each PR updates the tests and docs that name its lines: `intake-server/ARCHITECTURE.md` "Never echoed", and `tooling/deployment/README.md` for `vm_*` timing and `vm_turn_capacity`, which become stderr records with the same names and fields.
- **Guest rollout.** PR-C changes the guest bundle, so it follows the deployment guide's rebuilt-runner qualification before merge.
- **Rollback.** Reverting a PR restores that group's direct writes; the renderer keeps reading the old shape.

## Risks and open decisions

**Risks:**

- **Signature churn could conflict with active agent-area changes.** PR-C is rebased last and coordinates with `name-agent-failure-causes`.
- **Registered sets lag the code base.** An unregistered code or type reads as absent. Each migration task registers what its sites throw, and the allowlist test catches startup codes.
- **Fastify's `logController` is newer API.** It is used only to silence Fastify; if it misbehaves, the adapter's methods drop the same lines.

**Open decisions:** the proposal's three (error detail, streams, saved dev logs) are resolved here as recommended, pending Mitch's confirmation.
