# Change proposal

## Problem and intended outcome

When the intake server fails, its logs often can't say why. A developer chasing a failed request, a retry loop that won't settle or a worker that stopped has to reproduce the fault by hand. Three gaps cause most of this:

- **Unexpected request errors leave no trace.** The route error handler answers `internal_error` with a `correlation_id` and logs nothing. The ID matches no log line, and Fastify's default IDs (`req-1`, `req-2`…) start again at every restart.
- **Causes are dropped.** Retry and degraded paths write a bare event such as `lot_claim_retrying` from `.catch(() => …)`, so a constraint violation and a dropped connection read the same. Other catches discard real work failures without any line.
- **There is no shared record shape.** About 69 hand-written writes in 36 files mix JSON events, bare words and prose. Almost none carry a time, a level or the process that wrote them. Each site chooses its own stream and its own rule for which error details are safe.

The outcome sought: every unexpected failure the server handles produces one structured record with the failure's full detail (message, code, Postgres detail, stack and cause chain) and any request it belongs to, with auth tokens and keys redacted. Every record shares one envelope, and a developer can read the last few `pnpm dev` runs after the fact.

## Change identity and linked items

Change name: `bi-056-structured-intake-logging`. Branches and subjects use it, for example `feat/structured-intake-logging-core` and `feat(structured-intake-logging): log unexpected request errors`.

BI item: [BI-056](./). The index owns its status.

Related known issues:

- Planned fix for [#507](https://github.com/MitchReyno/InvenTree-Importer/issues/507) (a failed VM photo release write records no diagnostic).
- Related: [#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443). This change makes the guest log its error's code; sending the cause to the coordinator stays with that issue.
- Related: [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441), owned by the [`bi-032-name-agent-failure-causes`](../2026-12-27-bi-032-name-agent-failure-causes/) plan.
- Related: [#631](https://github.com/MitchReyno/InvenTree-Importer/issues/631) (Hono prints raw errors from inside the MCP transport). This change records the tool server's request status but leaves that boundary.

## Current behavior and evidence

Observed on `main` at `a05034339`:

- **No logger.** Both Fastify apps set `logger: false` (`intake-server/src/api/server.ts:91`, `src/agents/tools/server.ts:248`). Request logging was turned off so the probe token can never be echoed into a log (`intake-server/ARCHITECTURE.md`, "Never echoed").
- **Silent 500s.** `setErrorHandler` (`src/api/server.ts:160`) returns `internal_error` with `correlation_id: req.id` and logs nothing. No `genReqId` is configured. The frontend's `IntakeRequestError` (`contracts/src/client-policy.ts:16`) does not keep `correlation_id`.
- **Dropped causes.** There are 14 retry or degraded lines that discard their error. Examples: `session-worker-main.ts:417–427` (`identity_work_retrying`, `lot_claim_retrying`, `instruction_relay_retrying`), `processing/match/sweep.ts:39` (`match_sweep_failed`) and `shared-vm/credential-catalog.ts:79` (bare text `model_catalog_unavailable`). Of 129 `.catch(` sites, about 25 discard a real work failure without any record. Examples: `operator-review/routes.ts:85`, `shared-vm/coordinator.ts:1189` (#507) and `agents/raw-output.ts:726`. The rest are cleanup, such as `ROLLBACK` or closing a client, where silence is right. None of the six `settled()` escape handlers log anything.
- **Mixed shapes.** 10 readiness markers, 20 startup or exit failure lines, 14 retry lines, 14 operational events, 9 command results and 2 others. Only `shared-vm/turn-timing.ts` adds a time, and it is monotonic (`at_ms`).
- **Error details are handled differently at each site:**
  - `execution/worker-main.ts:74` prints the raw error object with `console.error(error)`, including any properties.
  - The media stop report (`media/stop-report.ts`) prints a clipped message and stack, as `intake-server/ARCHITECTURE.md` specifies for the development media process.
  - `raw-output-storage.ts:79` adds only a validated `sqlstate`.
  - Three sites let `error.message` through when it is shaped like a code: `tools/server.ts:283`, `retained-apply-main.ts:23` and `dev/setup.ts:208`.
- **The dev launcher already formats.** `tooling/dev/process.cjs` pipes each long-running child and `tooling/dev/log-format.cjs` prints one line per record with clock, level and service label. It parses JSON `event`, `message`/`msg` and string `level` fields, and works out a level from event suffixes. It saves nothing: output after the terminal scrolls, or after a crash, is gone. It does not read pino's numeric levels.
- **Lines that are interfaces:**
  - Ready markers, waited for by substring in `tooling/dev.cjs` and the process tests.
  - `bench-turn-claimed`, matched as an exact whole line by `tooling/deployment/bridge/relay.mjs`.
  - Command results (`designation_*`, `operations_complete`, `retained_apply_*`), documented in `tooling/deployment/README.md`.
  - Exact JSON strings asserted by tests such as `grants.test.ts:40`, `designation-input.test.ts` and `stale-slots.functional.test.ts:270`.
- **Existing rules:**
  - `operations-backup-restore` requires startup, drain and refusal records to be fixed event codes without raw errors, SQL, paths, keys or connection strings.
  - `access-identity` requires that no credential reaches log output.

Assumption, not verified: DBOS SDK 5.4.0's own output, configured at `logLevel: 'ERROR'`, is rare enough to leave as is.

## Scope and non-goals

**In scope (one cohesive outcome, several PRs):**

1. **A logging layer for every intake-server process.** One envelope (time, level, process role, event) and named levels with a configured minimum. A typed event API that accepts only declared fields, plus one error record shape: type, message, code, stack, Postgres and system-error fields, and the cause chain. One logging redactor at the single write point removes auth tokens and keys from every dynamic string value. Logged errors lead with the server's own error type, with library and database errors kept as their causes.
2. **Request records.** Random request IDs, one terminal classification per web API request that reaches `onRequest` (route pattern, status, duration), written subject to its level, and one error record per attempted 500 answer, under the ID that response would carry. The session tool server gets its own failure boundary, since it hijacks its replies. No headers, query strings or bodies.
3. **Causes kept.** Every retry or degraded record carries its error record, and every catch that discards a real work failure either logs it or is marked as deliberate cleanup.
4. **Migration.** Move every existing log write onto the layer. Readiness markers, the turn-claimed protocol line and command results keep their exact text and stream.
5. **Dev launcher.** Read the new envelope, and keep each run's raw lines per service, privately and outside the checkout, under the development state directory, keeping the last ten finished runs.

**Non-goals:**

- Shipping logs anywhere: no log server, collector, OpenTelemetry export or tracing.
- Propagating context through `AsyncLocalStorage`.
- Showing the correlation ID in the UI or in Copy debug info. That is a likely follow-up once the server logs it.
- Changing DBOS's own logging, the media stop report's specified fields, the backend Python CLI's request observation, provider raw output (`bi-029-capture-agent-raw-output`), or how agent turn failures are classified (`bi-032-name-agent-failure-causes`).
- Changing any command result, ready marker or protocol line.

**Compatibility:**

- Log records gain fields and, for some, move to stderr. Tests that assert exact record strings are updated in the same PR.
- The launcher's renderer accepts both old and new shapes during the migration.
- No API response, contract, migration or persisted state changes, apart from the request ID's format inside `correlation_id`, which stays an opaque string.

## Reuse and dependency assessment

**Existing stack:**

- pino 10.4.0 is already in `pnpm-lock.yaml` as a Fastify 5.12.7 dependency (`"pino": "^9.14.0 || ^10.1.0"`), with `pino-std-serializers` 7.1.0, `sonic-boom` 4.2.1 and `thread-stream` 4.2.0. `intake-server/package.json` does not list it directly.
- `tooling/dev/log-format.cjs` is already a pretty printer for JSON lines.
- `media/stop-report.ts` already has a bounded, control-character-safe error report.
- `raw-output-storage.ts` already validates `sqlstate`.

Checked 2026-12-11 with `npm view <pkg> version license time dependencies --json`, the installed package sources and the linked documentation.

| Option and relevant version                                                                  | Goal fit and strengths                                                                                                                                                    | Limitations, risks and total adoption cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Primary evidence and date checked                                                                       | Unknowns / proof of fit                                                                               |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **pino 10.4.0 behind an in-house typed facade**                                              | Already installed; Fastify's native logger. Has levels, child bindings, `messageKey`, `formatters`, `serializers` and a sync destination. No new transitive dependencies. | Fastify wraps any `loggerInstance` with its own serializers (`fastify/lib/logger-pino.js:28–36`), and pino's `child()` ignores `hooks` (`pino/lib/proto.js:85–176`), so Fastify must go through our own adapter anyway (plan review round 1). That leaves pino supplying only a sync JSON writer and a level filter. Its default `err` serializer copies every enumerable property (`pino-std-serializers/lib/err.js:28`). It would have to be bundled into the VM guest (`intake-server/scripts/build-guest.cjs`). | npm, 10.4.0 released 2026-10-02, MIT; `fastify/package.json`; `pnpm-lock.yaml:3506`                     | Rejected after review round 2; remains a drop-in engine behind the facade if throughput ever matters. |
| **In-house writer behind the typed facade** (recommended; about 150 lines on `fs.writeSync`) | No dependency; synchronous; bundles into the guest unchanged; enforces the field list and single redaction point exactly.                                                 | Levels, child bindings and the writer are ours to maintain. The facade, catalogue, error record, redaction point and Fastify adapter are needed under every option, so the extra code is small.                                                                                                                                                                                                                                                                                                                     | Repository sources                                                                                      | Sync writes survive `process.exit(1)` and an uncaught exception (task 1 proof of fit).                |
| **LogTape 2.4.3**                                                                            | Zero dependencies, ESM, TypeScript, `.with()` children, optional implicit contexts.                                                                                       | A second logging stack beside Fastify's pino; smaller ecosystem; no native Fastify integration.                                                                                                                                                                                                                                                                                                                                                                                                                     | npm, 2.4.3 released 2026-11-26, MIT; [logtape.org/manual/contexts](https://logtape.org/manual/contexts) | Sink sync behaviour unverified. Rejected.                                                             |
| **winston 3.19.0**                                                                           | Mature; transports.                                                                                                                                                       | Heavier (11 dependencies, including `async` and `readable-stream`); no release in a year; no advantage over pino here.                                                                                                                                                                                                                                                                                                                                                                                              | npm, 3.19.0 released 2025-12-07, MIT                                                                    | Rejected.                                                                                             |
| **consola 3.4.2**                                                                            | Zero dependencies; good CLI reporters.                                                                                                                                    | Built for CLI output, not JSON records or child bindings; no release in about 21 months.                                                                                                                                                                                                                                                                                                                                                                                                                            | npm, 3.4.2 released 2025-03-18, MIT                                                                     | Rejected.                                                                                             |
| **OpenTelemetry JS logs** (`@opentelemetry/api-logs` 0.223.0, `sdk-logs` 3.1.2)              | Standard export pipeline with trace correlation.                                                                                                                          | JS Logs is listed as Development ([opentelemetry.io/docs/languages/js](https://opentelemetry.io/docs/languages/js/)). An export pipeline needs a collector a local single-operator app doesn't have; it still needs a local logger.                                                                                                                                                                                                                                                                                 | npm, sdk-logs 3.1.2 released 2026-12-02, Apache-2.0                                                     | Revisit only if logs leave the machine. Rejected for now.                                             |
| **pino-pretty 13.2.0** (dev rendering)                                                       | Mature pretty printer.                                                                                                                                                    | Duplicates `tooling/dev/log-format.cjs`, which already labels, colours and levels each service's lines; as a transport it adds a worker thread.                                                                                                                                                                                                                                                                                                                                                                     | npm, 13.2.0 released 2026-10-04, MIT                                                                    | Rejected: extend the existing renderer instead.                                                       |

Bunyan (last release 2021-01-08) is unmaintained and was not considered further.

**Recommendation: an in-house writer behind a small typed facade.** The facade owns what no package can safely own for this project:

- the field allowlist;
- the error record shape and the single redaction point (reusing the existing `Redactor`);
- the line shapes that are interfaces;
- the Fastify adapter.

The first draft of this plan recommended pino as the engine. Review round 1 showed Fastify must go through our own adapter, which removed pino's main advantage. What remains (a sync JSON line and a level filter) is less code than integrating pino. pino would also have to be bundled into the VM guest. If throughput ever matters, pino can replace the writer inside `log.ts` without touching call sites.

## Capabilities

### New capabilities

- `server-logging`: the intake server's log records. Covers the shared envelope and levels, error records, redaction of auth tokens and keys, request IDs and request records, kept causes, interface lines, and saved development logs.

### Modified capabilities

- `operations-backup-restore`: the web drain requirement lets a startup refusal record carry the refusing error's redacted record. It previously barred raw errors from startup, drain and refusal records.

`access-identity` (no credential in logs) keeps its requirement; the redactor is how the new capability satisfies it. `development-launcher` has no requirement about output formatting, so the saved-logs behaviour is specified under `server-logging`.

## Impact and dependencies

- **Applications:**
  - `intake-server` (every process entrypoint, both Fastify apps, about 36 files with log writes and about 25 catch sites).
  - `tooling/dev` (renderer and launcher).
  - Tests that read log lines in `intake-server/tests` and `tooling/tests`.
- **Interfaces:**
  - Log record shape and stream.
  - `correlation_id` value format (still opaque).
  - Ready markers, the turn-claimed line and command results are unchanged.
- **State:** none persisted by the server. The launcher writes owner-only files under `<state>/dev-logs/`, outside the checkout.
- **Dependencies:** none added.
- **Coordination:**
  - `bi-032-name-agent-failure-causes` adds fixed log events in `shared-vm/turn-end.ts` and the guest. Whichever change merges second moves or adds those events through the logging layer.
  - `bi-029-capture-agent-raw-output` owns provider output and its redaction, and is untouched.
- **Docs:** `intake-server/ARCHITECTURE.md` ("Never echoed", media stop report) and `tooling/deployment/README.md` (interface lines) are updated where wording changes.

## Open decisions and assumptions

Decided:

1. **Error detail (Mitch, 2026-12-11).** Full detail: message, Postgres `detail` and the other `pg` fields, stack and cause chain. Only auth tokens and keys are redacted. The logs are read only by Mitch.

Decisions for Mitch (recommendations in the design):

2. **Streams.** Recommended: every log record on stderr. Ready markers, the turn-claimed line and command results keep their exact text and stream. Alternative: keep each record on whatever stream it uses today, which saves test churn but keeps the inconsistency.
3. **Saved dev logs.** Recommended: on by default, owner-only, under the development state directory (`~/.local/state/bench-intake/dev-logs/<run>/` by default), keeping the ten newest finished runs, each file capped at 20 MiB. Alternative: opt-in only.

Assumptions:

- The default minimum level is `info`, with `INTAKE_LOG_LEVEL` as an override.
- Health checks and static asset requests are recorded at `debug`.
- Log records are not an API: their fields may change between builds, while the interface lines above may not.
