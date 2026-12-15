# Implementation notes

In progress: PR-A (tasks 1 and 2) is in review. Tasks 3 to 6 remain.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-16, task 2.2.3 (PR-A): a pooled connection keeps the context it was opened in.** A probe opened a `pg` pool's connection inside `AsyncLocalStorage.run`, ended that connection from another session, and read the store in the pool's `error` handler: it held the request's value. Node runs a socket's later callbacks in the context the socket was made in, and a pool opens a connection inside whichever request first needs one. `database()` now gives its pool a `Client` subclass whose `connect` runs outside any log context (`withoutLogContext`). The contract file's pool case fails without it (checked by removing the option, then restoring the file from a copy).
- **2026-12-16, task 1.5 (PR-A): Node's type stripping refuses parameter properties.** The integration runner loads `src` with Node's own type stripping, which rejected `constructor(readonly redactor …)` in `log.ts`; `tsc` and `tsx` accept it, so the unit suite had passed. The class declares its fields and assigns them.

## Proof of fit (task 1.2)

- **1.2.1, the guest bundle.** With `pino` a direct dependency of `intake-server`, a temporary guest entry that imports it, built by `scripts/build-guest.cjs`, left `pino` external and resolved it from the output directory; the built `.mjs` ran and wrote a record. The runner image is built `FROM app`, so it has the package's dependencies. Start-up inside the image is task 5's check.
- **1.2.2, DBOS.** A temporary integration test (removed) found: a workflow started directly inside `AsyncLocalStorage.run` keeps the identifier in its body and in its step; a queued workflow run by the poller has none; a context opened inside a workflow reaches its step. So a workflow that needs identifiers opens its own context.
- **1.2.3, cost.** 10,000 records through parse, redact and a synchronous write to the null device, with 20 registered secrets, after a 2,000-record warm-up: 156 ms for a request record (16 µs each) and 649 ms for an error record with one cause and two stacks (65 µs each). A call below the minimum level costs nothing measurable.

## Baseline (tasks 1.1 and 2.1)

On the branch point `3d2008f27`, all passing: unit files `event-log.test.ts` 25, `event-log.policy.test.ts` 2, `log-redaction.planted-credentials.test.ts` 1, `log-redaction.test.ts` 4, `agents/tools/server.test.ts` 3; integration and functional files `log-writing.functional` 6, `build-guest.functional` 7, `guest-bundle-imports.functional` 2, `web-logging.integration` 11, `web-process-logging.functional` 4, `request-recorder.sequence.integration` 2, `log.pg-cause.integration` 2, `server.refusal.integration` 2; `pnpm test:dev`.

## Decisions made during implementation

All 2026-12-16, PR-A.

- **Task 1.5: one Pino instance per logger, not a second one for `formatRecord`.** `formatRecord` swaps the instance's stream for the length of one call and returns the line it captured. Rejected: a second instance, which would need the same options, hooks and context kept in step.
- **Task 1.5: Pino's own level is always `trace`; the call hook applies the minimum.** A child logger copies its parent's level when it is made, so a level set later through Pino would not reach `request.log` or any earlier child. The hook reads the minimum from the logger's state on every call.
- **Task 1.5: the clock is read in the call hook, and the stream stamps `time` and `role`.** The design put `role` in the mixin. Stamping both where the line is finished keeps them out of the caller's reach, and a call that writes nowhere (no stream, or below the minimum) reads no clock. A process with a stream and no installed clock throws `clock_not_installed` from the call, as any clock read does.
- **Task 1.5: `depthLimit` is not set.** Pino applies it only in its fallback serializer, so it did nothing on the ordinary path. A nested value that cannot be serialized becomes a marker string for its whole top-level field, and its siblings are kept; a circular reference is written as `[Circular]`. The size cap bounds the line.
- **Task 1.5: the exported stream factories** are `outputStream(fd, redactor)` and `recordStream(redactor, deliver)`; `swapLogStream(stream | undefined)` is the test seam and restores correctly in any order; `configureLog` returns the earlier settings.
- **Task 1.7: lifecycle records obey the minimum** (design D2). `tests/api/web-process-logging.functional.test.ts` had a case that `web_draining` is written at `error`; it is now two cases, written at the default level and not written at `error`, both exiting 0.
- **Task 1.8: the file-selecting runner is `intake-server/scripts/run-test-files.cjs`**, not `scripts/dev-services.cjs` as the task says; the quiet preload is added there and to the six test scripts. `tooling/tests/intake-suites.test.mjs` runs the real `test` script in a stand-in package, which now gets an empty preload file.
- **Task 2.2: the Fastify rows run on the web API factory only.** The tool server does not expose its Fastify app, so both servers take their logger options from one function, `requestLogging()` in `events/log-controller.ts`, and the contract's `request.log` and `fastify.log` rows are built by `createServer`. The tool server has record-level cases instead (`server.test.ts`, `server.refusal.integration.test.ts`).
- **Task 2.3: the request context opens inside the request recorder's `onRequest` hook**, not in a hook of its own, so both servers get it from the one call they already make. A case sends a 70 KB POST over a real socket and finds the request's ID on a record written below the route.
- **Task 2.4: `media_decode_interrupted` is written with `log.warn`**, its catalogue level, with the `batch_id` from the context opened when the command is claimed.
- **Task 2.5: `startLogCapture`** is the capture a fixture stops itself (`captureLogs` wraps it for a test). `loggedServer` passes its recorder's lists as `into`, so records from the process logger and from routes still handed the recorder read as one list, and stops capturing when the app closes. While several captures run the most recent receives the records.
- **Task 2.7: an event with a message renders as `event text: message`.** A message record needs `level` and `role` to count as the server's envelope; without a role it renders as a legacy line, as before.
- **Task 2.8: the listing attached to the PR is the real web process run directly**, with its lines rendered by `tooling/dev/log-format.cjs`, not a full `pnpm dev` run. `pnpm dev` also starts the agent VM, which this change does not touch.
- **#693 is fixed:** `errorRecord` reads each aggregate entry guarded and records `{ type: 'unreadable_error' }` for one that throws. **#845 is fixed:** `session_tool_failed` carries its request's ID from the context; `server.refusal.integration.test.ts` fails a tool's connection and matches the record's ID to that request's `tool_request_completed`.

## Tests that read the moved events (task 2.6)

Search, from `intake-server`: `git grep -ln "request_failed\|request_completed\|request_aborted\|tool_request_\|session_tool_failed\|media_decode_interrupted\|framework_" -- 'src/**/*.test.ts' 'tests/**/*.ts'`. Matches:

- `src/agents/tools/server.test.ts`: moved to `captureLogs`.
- `src/agents/tools/server.refusal.integration.test.ts`: moved to `captureLogs`.
- `src/events/log.pg-cause.integration.test.ts`: the request case moved to `captureLogs`; the direct `recordingLog` case writes to its own recorder and stays.
- `tests/api/web-logging.integration.test.ts`: reads through `loggedServer`, which now holds both sources; the `framework_info` and `framework_debug` assertions became assertions on a record with no event.
- `src/events/request-recorder.sequence.integration.test.ts`: reads through `loggedServer`; unchanged.
- `src/events/event-log.test.ts`: its `framework_*` cases build `fastifyLogger` on a recorder directly, which still works and goes with the adapter in task 6.
- `tests/operations/operations-recovery.functional.test.ts`: reads a real process's stderr; unchanged.

## Coordination with `node-tests-on-vitest`

The unit and policy move to Vitest (#944) merged while PR-A was in CI, so PR-A took the merge of `main` at `3a694927a`:

- `log.test.ts`, `log.contract.test.ts`, `event-log.test.ts` and `agents/tools/server.test.ts` were converted with `tooling/vitest-codemod/to-vitest.cjs`; the last two took this change's side of the conflict first, and differ from `main` only by this change's edits.
- The quiet preload is a Vitest setup file for the intake `unit` and `policy` projects (`tooling/test-placement/node-projects.cjs`), and stays an `--import` in the integration and functional scripts and in `run-test-files.cjs`.
- `captureLogs` registers its cleanup through `testCleanup(t).after`, which works under both runners.
- `tooling/tests/intake-suites.test.mjs` took `main`'s version, plus the empty preload file in its stand-in package.

## Task 3: the web process (PR-B)

The codemod converted 16 calls in 11 of the 268 source files in task 3's paths. It left three sites for a person:

- `capture/catalogue.ts`: a local copy of the target's logger, now unused, was deleted. The target's `log` field stays.
- `execution/worker-main.ts`: the handler for a failed cleanup configured a logger only when the run had not. It now tracks that with `logConfigured` and writes `process_stopped` through `log`.
- `main.ts`: the refusal for an unknown `INTAKE_LOG_LEVEL` configures the logger at `error`, then writes `web_startup_refused` through `log`.

**Renamed parameters.** A logger parameter the conversion leaves unused, or that would hide the imported `log`, is renamed with a leading underscore, which the lint configuration accepts. `main.ts`'s `main(_log)` still passes it to the functions that take one.

**Search (task 3.3).** `grep -rnE "\.write\("` over task 3's paths, outside tests, now matches only `child.stdin.write` in `research/child-transport.ts` and the `process.stdout` and `process.stderr` writes of `dev/setup.ts`. `grep -rnE "\.(child|enabled|redirect)\("` matches nothing there. The remaining uses of a logger parameter in these paths pass it on to another function, and task 6 deletes them.

**Newly visible records: none.** No caller outside tests passes a discarding logger to a converted function. The one `discardLog()` in `main.ts` goes to `attentionReader`, whose manual service only reads the workspace and never reaches `prepareSelection`.

**Tests moved to `captureLogs` (task 3.2).** Found by running every test file that names a converted event: `drain-deadline.test.ts`, `capture/catalogue.test.ts`, `capture/read.test.ts`, `header/binding.service.connection-health.integration.test.ts`, `inventory/inventory-credential.functional.test.ts` (3 tests), `review/manual.functional.test.ts` and `tests/api/web-logging.integration.test.ts`. Each keeps its assertions on the records unchanged, which is the before-and-after comparison the task asks for.

## Task 4: media and processing (PR-C)

The codemod converted 21 calls in 12 of the 185 source files under `src/media` and `src/processing`. One site was converted by hand: `media/drain.ts` chooses between `renditions_backfilled` and `renditions_skipped_mismatch` when the call runs, and both are `info`.

**Search (task 4.3).** Outside tests, `.write(` on a logger no longer matches in these paths, and nothing calls `.child(`, `.enabled(` or `.redirect(`. Five `discardLog()` defaults remain as parameters or option defaults (`media/backfill.service.ts` twice, `media/decoder-dispatcher.ts`, `media/figure-renders/figure-render-consumer.ts`, `media/figure-renders/figure-renders.service.ts`); task 6 deletes them.

**Newly visible records.** One caller outside tests relied on a discarding default: `media/local-dispatcher-main.ts` builds the decoder dispatcher without a logger, so its `decoder_decode_failed` and `decoder_request_escaped` records are now written, under role `unset` because that entry point configures no logger. Its launcher starts it with stderr ignored (`media/local-launcher.ts`), so they reach nothing today.

**The warning-failing test logger.** Six Match-sweep tests pass `failOnWarnings()` to the sweep, which now writes through `log`, so the helper would have stopped seeing the sweep's warnings. It now takes the test context, also captures the process's logger, and fails the test at its end on any `warn` or `error` record written there.

**Tests moved (task 4.2).** Tests that pass their logger on to code another task still owns use the new `capturedLog(t)`: a logger to pass, whose `records` hold everything written through it or through `log`, in order. Moved: `processing/match/sweep-schedule.test.ts` (11 tests and its seeded sequence), `processing/sweep-failures.test.ts` (10), `media/decoder-admission.functional.test.ts`, `tests/agents/agent-settings.integration.test.ts`, `tests/agents/question-figures.integration.test.ts`, `tests/processing/lot-groups.functional.test.ts` (2), `tests/processing/match.integration.test.ts` (7) and `media/media-backfill.functional.test.ts` (7). Assertions on the records are unchanged. Three settle-run tests of the Match file make API requests while they capture, whose `request_completed` records the capture would include. Those three and the two tests beside them capture with `keep` and read only the sweep's `match_` records.

## Open items

- A credential that spells part of an event code rewrites that code in the written line, since every string is redacted by value. Low: [#945](https://github.com/MitchReyno/InvenTree-Importer/issues/945).
- A timer, socket or listener first started inside a request, and kept for the life of the process, writes its later records under that request's ID, because Node keeps the context a resource was made in. Pooled database connections are handled; other such resources are not searched for. Low: [#946](https://github.com/MitchReyno/InvenTree-Importer/issues/946).
- Only pools made by `database()` open their connections outside the log context. The DBOS system pools in `session-worker-main.ts` and the dev pools do not; no request context exists in those processes today. No task opens a context in those processes, so this stays a limit to check if one ever does.
- `intake-server/ARCHITECTURE.md` and the README still describe the catalogue and the always-written lifecycle records; task 6 rewrites them (design, "Docs").

## Review rounds

### PR-A: impact check and adversarial pass before round 1 (2026-12-16)

Done by the implementing agent on the first commit.

- **Readers.** `log.ts` keeps every name its 196 importers use (`EventLog`, `processLog`, `processLogFromEnvironment`, `discardLog`, `recordingLog`); `processLog` no longer takes `fd` or `redactor`, and the only callers that passed them were `event-log.test.ts` and `tests/fixtures/log-child.ts`, both moved. `createServer`, `startSessionToolServer`, `installRequestRecorder`, `processMediaCommand` and the failure-run helpers keep their signatures. `database.ts` now imports `events/log.ts`; that module imports nothing that reaches `database.ts`, so there is no cycle, and the guest build and bundle-import files pass with it.
- **Siblings.** Search `git grep -n "new Pool(" -- 'intake-server/src'`: `db/database.ts` (now opens connections outside the log context), `agents/session/session-worker-main.ts` (DBOS system pools), `dev/agent-writer.ts` and `dev/scheduler-owner.ts`. The last three run in processes with no request context today and are left; see open items. Both Fastify servers take their logger options from `requestLogging()`.
- **Order.** The request context now opens in the recorder's `onRequest` hook, which both servers install before any other hook or route, so every later hook, handler and error handler of the request runs inside it.
- **State.** The logger's role, minimum and stream are process state set by `configureLog` at the entry point and by `swapLogStream` in tests. Captures restore both in any order (`log.test.ts`).
- **Tried to break.** Every call shape of the contract through `log`, a child logger, `request.log` (in the handler and after the response) and `fastify.log`; a 70 KB POST over a real socket (the context survives body parsing); two requests held in flight and released in reverse order; a timer started before a request firing during it; a pooled connection ended after the request that opened it (found the defect above, fixed); captures stopped out of order (found that an ended capture's settings stayed in force, fixed); a nested value with a throwing getter and a circular value; a tool whose transaction cannot get a connection; the web process stopped at `error` and at the default level.
- **Left open as known issues:** a credential that spells part of an event code (#945); a background resource first started inside a request keeps that request's ID on its later records (#946).

### PR-A round 1 (GPT-6.2 Sol, head `4eb77c378`, 2026-12-16)

One blocking finding, six non-blocking.

- **Blocking, fixed: the codemod left a local `log` in place.** A local such as `const log = target.log` that the rewrite leaves unused was only reported, so the converted `log.warn(…)` beside it still called the old logger (`capture/catalogue.ts`, `shared-vm/credentials/credential-command.ts`). The codemod now renames it to `_log` in the same edit and still reports it for removal; a test checks no local `log` remains.
- **Fixed: fields shaped like a request or reply lost the record's event.** Pino takes top-level `method`, `headers` and `socket` (or a `setHeader` function) for the object itself. The call hook drops `socket` and `setHeader`, neither of which JSON can carry.
- **Fixed: a null `req` or `res` threw in the serializer** and cost the record its identifier and message. Both serializers accept null.
- **Fixed: `error: null`** (a caught `throw null`) was dropped; it is recorded as a non-error cause again. `error: undefined` stays #725.
- **Fixed: the cut-down record dropped `route: null`**, which marks an unmatched request.
- **Fixed: task 2.8's text** named a `pnpm dev` listing; it now names the evidence attached.
- **Left as a known issue:** a credential used as a property name is not redacted (#948, Low), per the standing decision on redaction edge cases.

Impact check of these fixes: the hook's two deletions touch only fields JSON cannot write; no caller passes them. The serializers' callers are Pino alone. `fields.error !== undefined` changes only the null case; search `git grep -n "error: null" -- intake-server/src` finds no log call that passes it today. `cutDownLine` is read only by `finishedLine`; the byte bound holds, since `route: null` is shorter than any kept route string. The codemod change affects only a symbol that hides `log` and is unused; its other ten tests pass unchanged.

### PR-A round 2 (GPT-6.2 Sol, head `6a72263b2`, 2026-12-16)

One blocking finding, six non-blocking.

- **Blocking, fixed: the codemod's output did not build on real inputs.** A helper-only file got an unused `log` import; a logger built where it is used (`processLog({ … }).write(…)` in `main.ts` and `execution/worker-main.ts`) lost the call that configures it; nested bindings named `log`, or an existing `_log`, gave output that still resolved to an outer `log` or declared `_log` twice.
- **The loop was not converging on the codemod:** rounds 1 and 2 each found output that did not resolve or build. The rule the cases share is that the server's source, converted, type-checks as it did before and loses no effect. It is now tested directly: `log-codemod.test.cjs` converts every source file in memory and type-checks the whole program, allowing only an unused local the codemod itself named for removal. That test found one more case (a helper given `options.log ?? discardLog()`), also fixed. The codemod now adds the import only when it writes a `log` call, leaves a logger that is not a plain name or property for a person, renames every enclosing `log` binding, and picks a name not taken in an overlapping scope. A dry run then converted 63 calls in 36 files and named 13 for conversion by hand.
- **Fixed: logged request headers could carry the command (CSRF) token.** The web API registers the token with the redactor when it makes it.
- **Fixed: an oversized record whose `error` only resembles an error record wrote no line.** The shortening step is guarded and falls through to the cut-down record (mutation-checked).
- **Fixed: task 1.8 named the wrong runner.**
- **Left as a known issue (#949, Low):** a child logger made with its own options, `setBindings()`, or a custom stream that throws after storing a line can get past the guarantees. No code uses these.

Impact check of these fixes: `registerSecret` on the token affects only written log lines; the bootstrap response and the header comparison use the same string. Search `git grep -n "csrfToken" -- intake-server/src`: `api/server.ts` compares it and hands it to `bootstrap` in `config.ts` for the response; neither is a log line. `shortenedOrUndefined` is called only by `fittedLine`; a valid error record takes the same path as before. The codemod's changes are covered by its sixteen tests and the whole-source check.

### PR-A round 3 (GPT-6.2 Sol, head `f7108f65d`, 2026-12-16)

No blocking findings. Four non-blocking, all fixed in one batch:

- **The codemod could change when a call's arguments run.** A level override that does work of its own (a call, an await, an assignment) is left for a person, since the converted call reads the level before it builds the fields. A `?.write` on a logger that may be absent is left too.
- **The whole-source check read only semantic errors.** It reads syntax errors as well, and a logger bound from an array is renamed in place (`[log]` became `[log: _log]`).
- **A request or reply whose `method` or `statusCode` throws when read** sent the whole call to the last-resort path. Each serializer reads its one field guarded and writes the unreadable marker.
- **The pooled-connection test closed its database before its pool** on an early failure; one cleanup now closes the pool first.

After the batch a dry run converts 61 calls in 35 files and names 15 for conversion by hand.

Impact check: the serializers are called only by Pino, and a readable request or reply gives the same `{ method }` or `{ status }` as before (the header-leak case in `log-contract.integration.test.ts` still passes). The codemod's two new refusals only move calls from converted to named; the whole-source check passes with syntax errors included.

### PR-A round 4 (GPT-6.2 Sol, head `1cb4b2664`, 2026-12-16)

No blocking findings, for the second round running, so the loop stops. Two non-blocking findings were fixed in a last commit that no round reviewed:

- **The codemod could still change a level chosen while the fields are built** (`{ result: (level = choose()) }, { level }`). A level read when the call runs is converted only when neither it nor the fields do work of their own; otherwise the call is named for a person. No source file has such a call.
- **The pooled-connection test skipped closing its database if closing the pool failed.** The database closes in a `finally`.

### PR-B: impact check and adversarial pass before round 1 (2026-12-16)

- **Readers.** Each converted function's callers still pass a logger, and its signature is unchanged, so nothing outside the function bodies changes. `pnpm typecheck:intake` and `pnpm lint:unused` pass.
- **Bound identifiers.** A record written through `log` loses anything a passed child logger had bound. No source file outside the logger module calls `.child(`, so no converted call had bound fields to lose.
- **Role and level.** A converted call takes its role and level from the process's configuration, not the passed logger. Each entry point in these paths configures the logger through `processLog` or `processLogFromEnvironment` before the converted code runs, and the apply worker's failed-cleanup handler still configures it at `error` when the run had not. A process that never configured it would write under role `unset` at `info`.
- **Order.** In `main.ts` and `execution/worker-main.ts` the configuring call still comes before the first write.
- **Tried to break.** A test that passes a recorder to a converted function and asserts no record would now pass without checking anything. Searching the tests that name a converted event found none of that shape: each asserts a record that is present.

### PR-B round 1 (GPT-6.2 Sol, head `1ab24ac65`, 2026-12-16)

No blocking findings. One non-blocking finding, fixed in a commit no round reviewed: the verification lines of tasks 3 to 5 named `npx tsx --test` for unit files, which run on Vitest since #944.

### PR-C: impact check and adversarial pass before round 1 (2026-12-16)

- **Readers.** Signatures are unchanged and callers still pass their logger. `failOnWarnings` gained a parameter; its six call sites, found with `grep -rn "failOnWarnings("`, all pass the test context.
- **Siblings.** The same search as PR-B for tests that name a converted event, including the failure-run events, found the files listed under task 4.
- **Bound identifiers, role and level.** As PR-B: no source calls `.child(`, and each worker entry point configures the logger before the converted code runs. The local decoder dispatcher is the exception recorded above.
- **Tried to break.** `capturedLog` nested inside another capture, as the seeded sweep sequence does once per seed: the newest capture receives the records and each stops in turn at the test's end. A test that expects no warning from the sweep while other code writes a warning through `log` would now fail; the six tests pass, so none does.

### PR-C round 1 (GPT-6.2 Sol, head `32add0291`, 2026-12-16)

One blocking finding, fixed: seven tests of `media/media-backfill.functional.test.ts` still read a passed recorder. They skip themselves unless `INTAKE_MEDIA_DECODER_IMAGE` names an image, so the local run had shown 20 skipped cases and no failure. They now use `capturedLog(t)`.

**What hid it, and the check added.** A skipped case proves nothing about the conversion. The decoder image was built with `intake-server/scripts/build-media-image.cjs`, as CI does, and all 25 integration and functional files under `src/media` and `tests/media` were run with it set: every one passes with no case skipped. `media/stop-report.functional.test.ts` keeps its `recordingLog`: it writes to that recorder itself.

### PR-C round 2 (GPT-6.2 Sol, head `f73e38d70`, 2026-12-16)

No blocking findings. It cross-checked the remaining recorder uses against the sites PR-B and PR-C converted and found none stale. One non-blocking finding, fixed in a docs-only commit no round reviewed: these notes said five Match tests make API requests while capturing, and three do.

### PR-C: CI failure and the merge of `main` (2026-12-16)

- **A failing tooling test.** CI's "Packages and tooling" job failed on `4b2dc2453`: the codemod's whole-source test required more than 20 files still to change, and 12 were left. The tooling suite had not been run locally for this PR. The floor is now on source files read, which does not shrink as areas are converted.
- **Merge of `main` at `3c1f73726`** (#950, intake integration tests on Vitest). Three files conflicted: `tests/agents/agent-settings.integration.test.ts`, `tests/agents/question-figures.integration.test.ts` and `tests/processing/match.integration.test.ts`. Each took `main`'s Vitest version, and this change's edits were applied again with the same steps as before.
- Neither commit had a review round of its own.

