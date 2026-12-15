# Change proposal

## Problem and intended outcome

Writing a log line in the intake server takes more than it should. A function that logs must be handed an `EventLog`, so the logger is a parameter in 68 source files for 49 direct write sites. About 15 functions default that parameter to `discardLog`, so a caller that forgets it loses the record with no error. Every event must first be declared in a 135-entry catalogue with its level and field allowlist. The logger, catalogue and Fastify adapter are custom code the project maintains.

The outcome is the common Node shape. Any file imports one logger and calls `log.warn({ …fields }, 'message')`. No logger is passed down, no record can be discarded by a forgotten argument, and the logger is [Pino](https://getpino.io/). The two parts of today's logging that do better than a stock setup stay: redaction by value, and bounded error records.

Mitch asked for this after comparing the current logging with typical practice (2026-12-15). His requirements: a Pino call shape like the one in Fastify's logging reference, no logger threading, and a simple setup.

## Change identity and linked items

- Canonical change name: `log-through-pino` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: [BI-065](../../../docs/PLANNED_FUNCTIONALITY.md).

## Current behavior and evidence

Observed on `main` at `eac5b4782`:

- **The logger is custom.** `intake-server/src/events/log.ts` (443 lines) formats, clips, redacts and writes each record synchronously to stderr. `catalogue.ts` (264 lines) declares each event's level, fields and `always` flag (11 events). `fastify-logger.ts` adapts it to Fastify's logger interface.
- **Loggers are passed down.** `EventLog` appears in 68 non-test source files, 28 of them under `agents/`. Entry points build one with `runEntrypoint` (`events/entrypoint.ts`) or `rootLog()` (`main.ts`).
- **A forgotten logger is silent.** `discardLog(` is a default or fallback at 15 production sites, such as `media/decoder-dispatcher.ts:43` and `agents/session/session-runner.service.ts:422`.
- **Only one binding is used.** The single production `child()` call is `media/worker.service.ts:235`, binding `batch_id`. Records written below a route carry no request ID.
- **Raw-output events format off the event loop.** `agents/raw-output-events.ts` holds a logger set by `attach`, formats each line through `redirect`, and queues it to its own writer. The web process and `dev/setup.ts` attach a discard logger so those events are dropped there.
- **The VM guest logs too.** `agents/shared-vm/guest-main.ts` and `guest-turn.ts` use `EventLog`, and `scripts/build-guest.cjs` bundles them with esbuild.
- **Tests depend on the logger objects.** 43 test files call `recordingLog(` and 92 pass `discardLog(`.
- **The launcher keys on `event`.** `tooling/dev/log-format.cjs:250` treats a line as a structured record only when `event`, `level` and `role` are all strings.
- **The earlier plan rejected Pino.** The archived `structured-intake-logging` design gave three reasons: Fastify would apply its own serializers to any logger, Pino would have to be bundled into the guest, and a module-level singleton is a hidden global. It rejected `AsyncLocalStorage` as unproven across DBOS workflows.

A throwaway probe on 2026-12-15 (Pino 10.4.0, Fastify 5.12.7, esbuild from this workspace) tested those reasons:

- **Serializers.** A Pino instance's own `req` and `err` serializers took precedence over Fastify's (`fastify/lib/logger-pino.js:28–36` merges the instance's last). A request with an `Authorization` header and a query string, logged with `{ req }`, leaked neither.
- **Context.** A record written by "service" code after an `await`, inside a request wrapped in `AsyncLocalStorage.run`, carried the request's ID through a Pino `mixin`.
- **Bundling.** A file using Pino with a synchronous destination bundled with esbuild and ran from another directory.
- **Request logger.** With `childLoggerFactory` returning the root logger, `request.log` records carried one `request_id` from the context and no `reqId`.
- **Error formatting.** `formatters.log` saw an `err` value before any serializer, and replaced it with a record under `error`.
- **Not tested:** context across a DBOS workflow, and the real guest bundle.

## Scope and non-goals

In scope, for `intake-server` only:

- one exported Pino logger, configured once per process;
- request, tool-request and job identifiers added to records through `AsyncLocalStorage`;
- redaction, clipping, the record size cap and the synchronous write moved into the logger's output stream;
- Fastify given the Pino instance directly;
- every call site converted, and the logger parameters removed;
- the custom logger, the catalogue, `discardLog` and the Fastify adapter deleted;
- the dev launcher's renderer taught to show a record's `message`;
- the `server-logging` spec updated to match.

Non-goals:

- the Python backend, which is being retired;
- the launcher's saved logs and line redaction, which keep working on any JSON line;
- shipping logs to another system, tracing or metrics;
- rewriting the text of existing event codes, or adding messages to every converted call;
- the request recorder's classification rules and the web API's `correlation_id`, which stay as they are.

Compatibility: no stored state changes. Interface lines (ready markers, the guest's `bench-turn-claimed`, command results) keep their text and stream.

## Reuse and dependency assessment

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Pino 10.4.0 as the logger | The call shape asked for. Fastify's native logger, so `request.log` and `fastify.log` need no adapter. Provides levels, child loggers, `mixin` for context, serializers and a synchronous destination. MIT. Already in the lockfile through Fastify. | Becomes a direct dependency, and is bundled into the guest. Its `redact` option is by path, so value redaction stays ours, in the output stream. Its default `err` serializer is unbounded, so ours replaces it. | `pino/package.json` and `docs/api.md` in `node_modules` (10.4.0, the latest on npm, published 2026-10-02); `fastify/lib/logger-factory.js` and `logger-pino.js` (5.12.7); the probe above. Checked 2026-12-15. | Context across DBOS workflows. The real guest bundle's size and start-up. |
| Keep the custom logger, installed process-wide like the clock | Removes the threading and the silent defaults with the least change. Keeps the catalogue. | Not the call shape asked for. The project keeps about 800 lines of logger, catalogue and adapter. | `intake-server/CODE_GUIDELINES.md` (the process-wide clock), [#903](https://github.com/MitchReyno/InvenTree-Importer/pull/903). | None. |
| Pino with the catalogue kept as types and a runtime field filter | Keeps declared fields and always-written lifecycle events. | Needs a typed wrapper, a second level-pinned logger and a lint rule. Mitch judged this too complex for what it protects (2026-12-15). | The probe showed a child logger with its own level is written below the parent's minimum. | None. |
| Winston, Bunyan, LogTape, consola | Mature loggers. | None is Fastify's native logger, so each would need the adapter this change removes. | The archived `structured-intake-logging` proposal compared them on 2026-12-10. | Not re-examined. |

Recommended: Pino as the logger, with the project's redactor and error serializer plugged into it. It is the only option that gives the requested call shape and removes the adapter. The catalogue's allowlist existed to keep sensitive data out of logs. Mitch has since decided that only auth tokens and keys need keeping out, and value redaction covers those.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `server-logging`:
  - the record envelope gains `message` and makes `event` optional;
  - the declared-fields requirement is removed, with its clipping rule moved to the envelope;
  - the minimum-level requirement is replaced by one without the always-written lifecycle rule;
  - a requirement is added for request and work identifiers on records.

## Impact and dependencies

- **Applications:** `intake-server` (every process, and the guest bundle) and `tooling/dev` (the renderer). No contract, frontend or database change.
- **Order with other changes:**
  - [`inject-the-clock`](../inject-the-clock/) converts the same files. Delivery starts after it archives.
  - [`node-tests-on-vitest`](../node-tests-on-vitest/) rewrites the test scripts and many test files. Whichever change delivers second adapts its test helper wiring.
  - [`group-source-folders`](../group-source-folders/) moves files this change edits. Delivery follows its intake moves.
- **Known issues:** related to #706, #829, #839 and #845. Each delivery PR says which it fixes, once the code shows it.
- **Docs:** `intake-server/CODE_GUIDELINES.md`, `ARCHITECTURE.md`, `README.md` and `docs/development.md`.

## Open decisions and assumptions

Mitch has not answered these. The plan assumes the recommendation in each.

- **Timestamps.** Assumed: `time` reads the installed process-wide clock, so tests control it. A record written before any clock is installed throws `clock_not_installed`, like any other time read. The alternative is Pino's own real-time stamp.
- **Raw-output events in the web process.** Assumed: they stay off there, through one explicit switch that the processes writing them turn on. The alternative is to let the web process write them.
- **Records with no `event`.** Assumed: allowed. A record carries `event`, `message` or both. The alternative is to require `event` on every record.

Minor assumptions:

- A record's error field stays named `error`, and Fastify's `err` is written under the same name.
- Fastify's `trace` and `fatal` are written as `debug` and `error`.
- Converted calls keep their event code and gain no message. Messages are added when a call site is next touched.
