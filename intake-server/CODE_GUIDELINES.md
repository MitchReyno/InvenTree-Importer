# Intake server code guidelines

**Purpose** — Guide contributors writing and reviewing changes to the intake service.

**Include** — Rules for transactions, query ownership, clocks and logging that apply to new and changed code.

**Exclude** — Consult [architecture](ARCHITECTURE.md) for ownership and [testing](TESTING.md) for test selection.

Read this file and the [shared guidelines](../CODE_GUIDELINES.md) before writing, changing or reviewing intake-server code, and follow the [implemented architecture](ARCHITECTURE.md) and [testing tiers](TESTING.md), which build on the [root testing guide](../TESTING.md).
These rules cover server TypeScript/tests; they grant no inventory authority or new capability.

## Make decisions and effects visible

Keep validation, domain decisions, persistence and transport in their owning modules. Transactions should show ordered steps with named results, including authorization, locks, committed intent, send and checkpoint. Do not hide this order in compressed callbacks or generic retry helpers.

Write one statement/declaration per line and use branch braces. Name compound certainty/ownership checks; avoid nested ternaries and boolean chains whose refusal conditions cannot be explained locally. Named predicates retain explicit inputs.

Extract meaningful operations such as authority reads, prior-attempt validation or snapshot building. Keep cohesive invariants together; no size quotas or framework replacement for explicit sequencing.

The shared [patterns to avoid](../CODE_GUIDELINES.md#patterns-to-avoid) are explicit server review checks. In particular, use named request/domain types, distinguish integrity checks from runtime shape validation, keep authorization/storage/HTTP responsibilities separate, and classify unexpected infrastructure failures honestly.

Leave blank lines between functions and methods. Split mixed responsibilities at named domain boundaries while preserving transaction, lock, intent/send/checkpoint and publication order.

## Services and repositories

Code that reaches the intake PostgreSQL database is one of three kinds of file. [Data ownership](ARCHITECTURE.md#data-ownership) says which module owns each table.

- **`<aggregate>.repository.ts`** runs statements on its own module's tables. Each function takes the caller's pool or client and returns rows.
  A function that locks rows is named for the lock, such as `lockBatch`. Advisory locks are repository functions too, named for the lock.
  So is a notification sent inside a use case's transaction, such as the figure-render `pg_notify`: delivery is tied to that commit, so the service calls it on its own client, at the point the notification was sent before.
  A repository never opens or ends a transaction, calls `db/authority.ts`, validates input, makes domain decisions, builds contract DTOs or imports a service or route.
  Every value it writes or limits a read by comes from a parameter, or a storage mapping of one such as a digest of bytes it stores or a `BigInt` or hex conversion.
  The service computes states, codes, kinds, counts, defaults and page sizes and passes them in. Storage shape stays in the repository: literals in predicates (`WHERE state = 'running'`), `NULL` to clear a column, a generated row ID, the transaction's time (`now()`) as a write timestamp, or the statement's own time (`clock_timestamp()`) where writes must order by when they ran, not when their transactions began, such as a write made after a serialising lock, `coalesce(<parameter>, <column>)` to keep a column the caller leaves out, `coalesce(<column>, <parameter>)` to set a column only while it is empty, an atomic `<counter> + 1` or `<counter> - 1` on the row's own version, revision or attempt counter when the service calls it, or that counter stepped by an amount the service binds, a delay computed in the same statement from the row's own attempt counter, with the growth factor and cap passed in, `NULL` written only while the row's own counter still equals a bound value, so a change made meanwhile is kept, the inserted value (`excluded.<column>`) in an upsert, the rows an `INSERT … SELECT` takes from its own read, one column of the row copied to another in the statement that clears the first, a watermark a statement sets from the rows it deletes in that same statement, so no reader sees one without the other, a `CASE` on the row's own column that picks between parameters, and `LIMIT 1` on a read that wants one row.
  The rule covers the statements a repository writes out. A stored function it calls, such as `request_model_catalog_refresh`, keeps its own body, which is its migration's and is not rewritten; the repository passes that function parameters like any other statement.
- **`<aggregate or workflow>.service.ts`** runs a use case. It opens the transaction or takes the caller's, calls repository functions in a visible order, validates, decides, publishes events and returns DTOs.
  It holds no SQL apart from transaction control and reads that name no table: privilege and catalogue reads such as `has_table_privilege`, which the ownership map exempts.
  It imports no Drizzle table values.
- **A channel adapter** runs `LISTEN`, `UNLISTEN`, `NOTIFY` and `pg_notify` on a connection it owns or is given, keeps that connection's subscribe, send and cleanup order, and calls services for anything else.
- Every other file is plain logic and does not touch the database.

Reach another module's tables through its services, never its repositories or table constants. Type-only imports of its row types are fine.
`db`'s repositories and `db/authority.ts` are shared by every module. A statement that names several owners' tables is a joined statement: a read goes in a repository of the module that runs it, and a write in a repository of the written table's owner.
A function that returns SQL another module splices into its own statement stays in its owner's repository. The map lists each joined statement and fragment.

Name a repository after the aggregate whose tables it holds, and keep tables that change together in one file of about 5–15 functions. Merge two statements into one function only when their text and parameters are identical.

Every module follows this layout, and every statement is in its owner's repository or one of the map's listed exceptions.
A new `exempt`, `joined` or `fragments` entry is a design change: the check fails until the map lists it, and review decides whether it belongs.
Put new or changed SQL where the rules above place it:

- A statement on one owner's tables goes in a `*.repository.ts` file of that owner, created if needed. It needs no entry.
- A joined read goes in a repository of the module that runs it. A joined write goes in a repository of the written table's owner. List it under `joined`, with the reason it has to be one statement. A changed joined statement replaces its entry, and a new one is a design change.
- A fragment producer sits in its owner's repository with a `fragments` entry, and needs no `joined` entry, even when it names other owners' tables.
  A statement that splices a fragment keeps its `fragments` edge. A changed consumer or producer replaces the old edge. A new consumer the check can see, in an SQL literal or a Drizzle query chain, fails until its edge is listed.

`src/db/table-ownership.policy.test.ts` enforces the ownership rules. It also checks the written-values rule as far as it can: it refuses the common forms of a value a repository decided, and passes some it cannot read, which the [architecture](ARCHITECTURE.md#data-ownership) lists.
A green check does not replace reading what a repository writes in review. `pnpm lint:readability` reports the layer import rules in the editor.
`node tooling/data-layer/ownership.cjs check` lists the failures, `report <module>` lists the statements with no entry that sit in the module or name its tables, and `generate` rewrites the map's generated lists.

## Time

Read the time from `clock`, the process-wide clock in `src/time/clock.ts`, never from the global. A test then controls it without patching `Date` or `performance`.

| To read                                                                  | Call              | Never write         |
| ------------------------------------------------------------------------ | ----------------- | ------------------- |
| A date to store or show                                                  | `clock.wallNow()` | `new Date()`        |
| Epoch milliseconds, for a time another process or a later run compares   | `clock.epochMs()` | `Date.now()`        |
| Monotonic milliseconds, for an interval or a deadline inside one process | `clock.now()`     | `performance.now()` |

- **Import `clock` and call it where the time is needed.** `import { clock } from '#/time/clock.ts'`. Each member reads whichever clock is installed when it is called, so do not copy the clock or a reading into a module-level constant.
  Do not add a clock parameter. The Match sweep's schedule keeps the only one, because its tests run the schedule on a faster clock than the rest of their process.
  A helper that only calculates takes the reading as a value from its caller.
- **No default.** A read with no clock installed throws `clock_not_installed`. Nothing falls back to real time, so a test that forgot to choose a clock fails instead of passing on the real one.
- **An entry point installs the real clock first.** Its first import is `import '#/time/install.ts'`, before anything that may read time while it loads.
  Outside tests, only the entry points `clock-rule.json` lists import that file or `systemClock`, and none of them calls `installClock` itself: `time/install.ts` does.
  A second install throws `clock_already_installed`. A script under `tests` that runs as its own process (a fixture, a worker, a qualification run) and reaches a clock read does the same and is listed under `testEntryPoints`; a support module that test files import never installs.
- **Converting an existing read keeps it exact.** Replace the expression with the member in the table and change nothing else: not which clock it is, not where in the function it is read, not its rounding.
  A function that already takes a time and also reads the clock has two inputs; keep them separate.
- **Schedule timers through `clock` helpers.** Outside `src/time/clock.ts`, schedule one-shot waits with `clock.after(ms, fire, { unref })`, async sleeps with `sleep(ms, { signal, unref })`, repeating intervals with `every(ms, fire, { unref })`, and timeout signals with `timeoutSignal(ms, { signal, unref })` (always calling `cancel()` once the guarded operation completes).
  A manual clock fires timers scheduled through `clock`, not platform timers.
- **Real time on purpose.** Code that must measure real work keeps the direct read under `// eslint-disable-next-line <rule> -- real time: <reason>`, one comment for each read, and `intake-server/clock-rule.json` lists its file under `realTime` with the number of those comments.
  Code that must hold a native timer handle keeps the direct timer under `// eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>`, counted under `realTimeTimers`.
  Node socket/server inactivity `.setTimeout(...)` calls are audited under `socketTimeouts`.

`pnpm lint:readability` refuses `Date.now`, `new Date()`, `Date()`, `performance.now` and `performance.timeOrigin` in every non-test file under `src` except `src/time/clock.ts`, which implements the clock, and an import of `systemClock`, `installClock`, `processStartedAt` or `time/install.ts` outside the entry points `clock-rule.json` lists and `src/time/install.ts` itself.
It also applies `clock/no-direct-timers` to every non-test file under `src` except `src/time/clock.ts`, refusing direct `setTimeout`, `setInterval`, `globalThis.setTimeout`/`setInterval`, `AbortSignal.timeout`, and timer imports from `node:timers`/`timers` (including `/promises`), while allowing `setImmediate` and audited socket `.setTimeout` calls.
`pnpm lint:tests` refuses `installClock`, `time/install.ts` and a dynamic import of the clock module in a test file, which installs through the [test helpers](TESTING.md#time-in-tests); the clock's own unit test, `src/time/clock.test.ts`, is the exception.
No other non-test source file is exempt from the read rules: the only direct reads there are the ones `realTime` counts.
A test file may read the platform's time and schedule timers directly. Lint cannot see an aliased global (`const D = Date`), `globalThis.Date` or an inline `/* eslint ...: off */` comment; review does.
Lint is the editor's feedback on installs; the complete checks are the tooling tests (`tooling/tests/clock-rule-checks.test.cjs` with `tooling/clock/rule-checks.cjs`, and `tooling/tests/clock-timer-audits.test.cjs` with `tooling/clock/timer-audits.cjs`), which `pnpm test:tooling` runs.
They refuse an uncounted or unreasoned disable comment for the read or timer rules, and any uncounted member `.setTimeout(...)` call.
The TypeScript lint job also runs `node tooling/clock/timer-audits.cjs` directly, so a change that CI classifies as comment-only, which skips the tooling tests, still gets the timer audits.
`rule-checks.cjs` also enforces two rules for installs: only `src/time/clock.ts`, `src/time/install.ts`, `src/time/clock.test.ts` and the test helpers (`tests/support/clocks.ts`) may name `installClock`, and besides the three `src/time` files, only the entry points `clock-rule.json` lists (`entryPoints` and `testEntryPoints`) may load `time/install.ts`, as their first bare import.
An entry point missing from the list is caught only when it runs, by `clock_not_installed` at its first clock read; a process that never reads the clock needs no install.

## Logging

Write records through `log`, the process's logger in `src/events/log.ts`. It is a Pino logger, and its output is one JSON line per record on stderr.

- **Import `log` and call it where the record is written.** `import { log } from '#/events/log.ts'`, then `log.warn({ event: 'scan_failed', lot_id, error })`. No function takes or passes a logger.
- **Name the record with `event`, and choose the level at the call.** `event` is a fixed snake_case code, and the level is the method: `debug`, `info`, `warn` or `error`. No record bypasses the minimum level: one below `INTAKE_LOG_LEVEL` (`info` when unset) is dropped.
- **Pass a caught error as `error`.** The logger records its type, code, message, stack and causes. Do not format it into a string first.
- **Bind identifiers with `withLogContext`, not by repeating fields.** `withLogContext({ batch_id }, run)` adds the identifier to every record written by `run` and the work it awaits. The names are `request_id`, `batch_id`, `lot_id`, `session_id` and `job_id`.
- **An entry point configures the logger once.** `runEntrypoint(role, main)` sets the role and reads the level before `main` runs, and records a failure of `main` as the process's stop record. An entry point that cannot use it calls `configureLog` or `configureLogFromEnvironment` itself.
- **Log everything useful; only registered credentials are redacted.** Each line is redacted by value before it is written, using the credentials the process registered. Register a new credential with the redactor; do not strip fields by hand.
- **A failure that repeats uses `failureRun` or `keyedFailureRun`.** They write one warning when a run of failures starts and one `info` record when the work next succeeds. Work that ends for good is forgotten with `gone`, which writes nothing.
- **A fixed line another program waits for is not a log record.** Write it with `writeMarker` or `writeResult` from `src/events/interface-lines.ts`.
- **A process that wants `rawOutputEvents` written calls `rawOutputEvents.enable()` at start.** The events are off until then and one emitted earlier is dropped. A process that wants them discarded does not call `enable()`.
- **A test that reads records captures them.** `captureLogs(t)` from `tests/support/logs.ts` returns what the process's logger wrote during the test; `failOnWarnings(t)` fails the test on a `warn` or `error` record.

## Refusals

A refusal is a request the app understood and declined. Throw a `Refusal` (`src/errors/refusal.ts`) with its status and code. `fail` in `capture/model.ts` and `processing/model.ts` throws that module's own kind; Review uses Capture's.

- **Every route answers a refusal the same way**, whichever module threw it. A route module's error handler is `answerRefusals` (`src/api/errors.ts`), which it gives only its wording and what the page should do next. `src/api/errors.policy.test.ts` checks that each module has one handler and builds it this way; review checks what a wrapper around it does.
- **Put what the answer carries beside the code in `details`**, not in the handler. `ErrorDto` publishes each detail.
- **Compare `error.code`, never `error.message`.** Any other error is left to the root handler: a request Fastify rejects keeps its 4xx, and anything else is a logged 500.

### Damaged stored data

A stored record that contradicts another, fails its digest or is gone is a fault, not a refusal. `isStoredDataFault` (`src/errors/stored-data-fault.ts`) recognises one.

- **Throw it with `failDamaged`** from the module's `model.ts`, or as `StoredDataDamaged` where there is none. Checks of stored bytes throw `DecodeError`, which counts too. Never use `fail`, which hides the damage from the log.
- **Check a command's input before `idempotent`.** `validate` throws a `DecodeError`, which inside the command's work means stored data. Where input must be checked there, use `conforms` and throw an error of the module's own. Refuse a result that goes over a limit before `validate` sees it.
- **A route answers it 500 and logs it,** unless a command's own work met it. `idempotent` turns that into 409 `stored_data_damaged`, also logged, because the attempt saved nothing.
- **Pass `afterEffect` to `idempotent`** when the caller has already saved or done something, so the answer never says otherwise. The credential commands don't, because `credentialReceipt` gives every fault an answer of its own.
- **A refusal given in place of a `StoredDataRefusal` keeps it as its `cause`,** and `answerRefusals` logs it. Credential commands answer 503 this way.
- **A read that goes on without the damaged part logs it** with `keyedFailureRun`.

## Read queries and formatted code

Separate awaited query results from selection/projection when combining them obscures behavior. Use descriptive row/operation names across substantial scopes.

Use `scopedBatchInTransaction` where a caller needs only a batch's scope check, lock, archived flag or event stream. `captureInTransaction` also reads every capture table.

Issue reads that don't need each other's answers with `allAnswered`. The app's pools pipeline them, so they share one round trip. Await a read first when a later one depends on it, and keep locks and writes in sequence.

Format SQL templates with visible clauses and parameter arrays easy to compare with placeholders. Preserve immutable migration bytes.

An event API that ignores its listener's result (`createServer`, `process.on`, `request`) must not receive an async function, because a rejection the function does not catch ends the process.
Wrap it with `settled` from `src/events/settled.ts` and say what an escaped failure means there, such as destroying the request or failing the worker.

Run `pnpm lint:readability` for the shared runtime TypeScript check, which also applies typescript-eslint's recommended and type-aware rules to `src`, then `pnpm format` and inspect the result.
The readability autofix splits variable declarations and adds branch braces; Prettier expands blocks/types/arguments. Authors still explain predicates, separate responsibilities and lay out SQL strings.
Tests should distinguish setup, action and independently expected effects.

## Verify changes

Behavior changes require the applicable typecheck, fast/contract and PG/functional tiers in [TESTING.md](TESTING.md). Formatting-only edits need stability, generated-byte checks, types and affected tests; selected hosted CI remains merge evidence.

Preserve protected-target guards, retained identities/bytes and no-retry behavior during conflict resolution. Use the [documentation guide](../DOCUMENTATION.md) to update affected boundaries and distinguish observed behaviour from proposals.
