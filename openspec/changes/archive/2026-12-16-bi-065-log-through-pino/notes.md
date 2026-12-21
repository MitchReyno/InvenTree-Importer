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

## Coordination with `bi-064-node-tests-on-vitest`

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

## Task 5: agents, the guest and raw-output events (PR-D)

The codemod converted 25 calls in 12 of the 173 source files under `src/agents`. Six sites were converted by hand:

- `held-capacity.service.ts` chooses between `held_capacity_released` (`info`) and `agent_reap_unconfirmed` (`warn`) when the call runs, so the level is chosen with it.
- `vm-drain.service.ts` chooses between `vm_agent_drain_waiting` and `vm_agent_drain_complete`, both `info`. Both were always-written records; the design removes that flag, so they now follow the minimum level.
- `shared-vm/turns/turn-timing.ts` writes one of four timing events, all `info`.
- `shared-vm/credentials/claude-token-check.ts` wrote through an optional logger; it now writes through `log`. Its one caller outside tests always passed a logger.
- `model-catalog/worker.service.ts` passed `options.log ?? discardLog()` to the failure-run helper; it passes `undefined`.
- `shared-vm/credentials/credential-command.ts` kept a logger it no longer used; the line is removed.

**Raw-output events (5.1, design D7).** `RawOutputEvents` holds no logger. `enable()` switches the events on and returns a function that puts the previous setting back; `emit` formats through `formatRecord` with the event's catalogue level, so the line carries the process's role, redaction and minimum level. `attach` takes a logger and does nothing. RED first: the rewritten `raw-output-events.functional.test.ts` failed 13 of 14 with `sink.enable is not a function`, then passed. It also checks that an event's line goes to the sink's writer and not to the process's stream, and that `attach` switches nothing on.

**`rawOutputEvents.attach` callers (5.2).** `grep -rn "rawOutputEvents\.attach" src tests` found 17:

- Moved to `enable()`: the four entry points that need the events (`agents/session/session-worker-main.ts`, `agents/shared-vm/guest-main.ts`, `credential-main.ts`, `tool-worker.ts`), and three test helpers that read the events (`raw-output-storage.service.functional.test.ts`, `raw-output-storage.service.connection.integration.test.ts`, `shared-vm/shared-vm-raw-output.functional.test.ts`), which also capture at `debug` as their recorder did.
- Left calling `attach` with a discarding logger, which did and does keep the events off: `src/main.ts`, `src/dev/setup.ts`, `tests/support/vm-smoke-world.ts` and six browser fixtures under `tests/fixtures`. Task 6 removes these calls with `attach`.
- The remaining match is the sink's own test of `attach`.

**Guest marker (5.6).** `events/interface-lines.ts` exports `writeTurnClaimed`, and `guest-main.ts` passes it as `onClaimed`. RED first: the new case in `events/log-writing.functional.test.ts` failed on the missing export, then passed. It runs `tests/fixtures/log-child.ts turn-claimed` in a child process: stderr holds one line exactly equal to `bench-turn-claimed` and one JSON record, and stdout is empty.

**Guest start-up in the runner image (5.5).** Built the app (`runtime` target), tools and runner (`personal` target) images from this worktree under check-only tags, then ran `node --no-experimental-strip-types --enable-source-maps dist/guest/guest-main.mjs` in the runner image with no pairing material and no network. It exited 1 with nothing on stdout and one line on stderr: a JSON record with `"level":"error"`, `"role":"vm-guest"`, `"event":"guest_turn_refused"` and the `ENOENT` for `/run/bench-pair/ca.pem` as its cause. `require.resolve('pino')` in the image gives `/app/node_modules/.pnpm/pino@10.4.0/node_modules/pino/pino.js`. The images were removed afterwards, and the personal VM and its `bench-intake-runner:personal-dev` image were not touched.

**Search (5.7).** Outside tests, `.write(` on a logger no longer matches under `src/agents`, and nothing calls `.child(`, `.enabled(` or `.redirect(`. Every failure-run helper call passes `undefined`. Seven `discardLog()` defaults remain as parameters or option defaults (`session/session-runner.service.ts` twice, `shared-vm/coordinator.ts`, `shared-vm/credentials/codex-login.ts`, `credential-command.ts`, `credential-process.ts`, `shared-vm/turns/guest-turn.ts`); they pass the logger on and task 6 deletes them.

**Newly visible records.** None found. Each function whose logger defaulted to a discarding one is called outside tests with a logger: `startSessionBridge` and `interruptRunningSessions` from `session-worker-main.ts`, `CodexAccount`, `checkClaudeToken` and `startCommandService` from `credential-process.ts`, and `serveGuestTurn` from `guest-main.ts`.

**Tests moved (5.4).** To `capturedLog(t)` or a capture: `shared-vm/credentials/claude-token-check.test.ts`, `shared-vm-credential-intent.test.ts`, `shared-vm/turns/turn-end.codec.test.ts`, `model-catalog/model-catalog.functional.test.ts`, `raw-output-storage.service.functional.test.ts`, `shared-vm/coordinator.turn-capacity.functional.test.ts`, `credential-process.functional.test.ts`, `shared-vm-claude-catalog.functional.test.ts`, `shared-vm-credential-command.functional.test.ts`, `shared-vm-provider-status.functional.test.ts`, `shared-vm-turn-end.functional.test.ts`, `stage-profile-vm.functional.test.ts`, `held-capacity.service.integration.test.ts` and `supervisor-fence.service.integration.test.ts`. Two needed more than a swap: the settlement-fence test in `raw-output-storage.service.functional.test.ts` watched for `settlement_fence_refused` through `redirect` and now watches through a capture started inside its stderr helper, since the newest capture receives the records; and the turn-end hop test read a second recorder from its bridge fixture and now reads the one capture.

## Task 6: remove the passed-down loggers (PR-E)

**Counts before (6.1).** Under `src` (tests beside the code included) and `tests`, as files / uses: `EventLog` 72 / 176 and 4 / 9; `discardLog` 70 / 225 and 40 / 140; `recordingLog` 6 / 25 and 4 / 9; `processLog` 7 / 26 and 2 / 4; `RecordingLog` 3 / 6 and 3 / 6; `rawOutputEvents.attach` 2 and 7 files; failure-run helper calls passing `undefined` 21 in 16 files. After: none of these names, no `events/catalogue` import and no `fastify-logger` import remains (`grep -rnE` over `src` and `tests`).

**How (6.2).** A one-off script on the TypeScript language service, not committed, removed each parameter typed as a logger together with the argument at that position in every call found by find-references, then each logger property with its object-literal and destructuring uses. Unused imports were removed with the language service's organise-imports. The typecheck then named what was left, which was finished by hand: the callback type of `runEntrypoint`, functions passed as values through `withLegacyClock`, class fields, and helpers in tests.

**The events module (6.3, 6.4).**

- `log.ts` loses `EventLog`, `processLog`, `processLogFromEnvironment`, `discardLog`, `recordingLog` and `RecordingLog`, and gains `configureLogFromEnvironment(role, env)`. `Level` and the binding names move to `record-line.ts` and are exported from `log.ts`.
- `catalogue.ts` and `fastify-logger.ts` are deleted. Nothing declares an event's level or fields any more.
- `runEntrypoint` configures the logger and calls `main()` with no argument. Its stop records were all `error` in the catalogue and are written with `log.error`.
- The failure-run helpers take only the two event names. They write the failure at `warn` and the recovery at `info`: every one of the 19 pairs in `src` had exactly those levels in the catalogue.
- `RawOutputEvents.attach` is deleted with its ten callers. The events keep a level table of their own in `raw-output-events.ts`, copied from the catalogue (`raw_output_disabled` is `info`, the rest `warn`), because one call site chooses its event when it runs.
- `turn-timing.ts` declares its timing fields itself.
- The codemod and its test are deleted.

**Tests (6.3).** `tests/support/logs.ts` keeps `captureLogs`, `startLogCapture` and `loggedErrorLine`; `failOnWarnings(t)` now returns nothing and only checks at the test's end; `capturedLog` and the `into` option are gone, and their callers use `captureLogs(t)`. `tests/support/web-logging.ts` hands a route the capture. `event-log.test.ts` writes through `log` under a capture. Deleted, as tests of removed behaviour: the two Fastify adapter tests, the catalogue's field typecheck, the per-call level override, child bindings (context is covered in `log.test.ts`), and the failure-run case for "no logger given", which is now the only case and is covered by the two tests beside it.

**Found while converting.**

- Where a test passed `failOnWarnings(t)` as the logger argument, removing the argument removed the check. It is back as a statement at all six sites (`match.integration` four, `match-drift.integration`, `stage-briefs.functional`). A per-file count of capture calls before and after found no other loss.
- `tests/support/vm-hops.ts` now captures for its bridge fixture, so in the turn-end hop test the fixture's capture, being newer, receives the later records; the test reads the hops after the fixture from `fixture.log`, as it did before PR-D.
- Trailing `undefined` arguments left where a logger had been last were removed, except three that a required parameter still needs.

**Documents (6.5).** `intake-server/CODE_GUIDELINES.md` gains a Logging section (the raw-output rule moves into it from Time), and `intake-server/ARCHITECTURE.md` gains one describing the module as built. Each claim was read against `log.ts`, `record-line.ts`, `entrypoint.ts`, `request-recorder.ts`, `log-controller.ts`, `db/database.ts` and the entry points. The README's startup-refusal paragraph and `docs/development.md` already matched. Task 6's own verification line named `npx tsx --test` for unit files and now names Vitest.

**Related known issues (6.6).** #693 and #845 were fixed and closed by PR-A. #706 (launcher), #829 (catch handlers that bind no error) and #839 (a full raw-output queue counting events below the minimum level) are not changed by this task and stay open with their TODOs.

## Open items

- A credential that spells part of an event code rewrites that code in the written line, since every string is redacted by value. Low: [#945](https://github.com/MitchReyno/InvenTree-Importer/issues/945).
- A timer, socket or listener first started inside a request, and kept for the life of the process, writes its later records under that request's ID, because Node keeps the context a resource was made in. Pooled database connections are handled; other such resources are not searched for. Low: [#946](https://github.com/MitchReyno/InvenTree-Importer/issues/946).
- Only pools made by `database()` open their connections outside the log context. The DBOS system pools in `session-worker-main.ts` and the dev pools do not; no request context exists in those processes today. No task opens a context in those processes, so this stays a limit to check if one ever does.
- A credential used as a property name is not redacted. Low: [#948](https://github.com/MitchReyno/InvenTree-Importer/issues/948).
- Pino child options, `setBindings` or a throwing custom stream can bypass the logger's guarantees. Low: [#949](https://github.com/MitchReyno/InvenTree-Importer/issues/949).
- A media worker's stop record lacks the batch of the command that failed, when the rejection leaves the command's log context. Low: [#961](https://github.com/MitchReyno/InvenTree-Importer/issues/961).
- Related issues this change left as they were: [#706](https://github.com/MitchReyno/InvenTree-Importer/issues/706) (launcher level check), [#725](https://github.com/MitchReyno/InvenTree-Importer/issues/725) (an explicit `error: undefined`), [#829](https://github.com/MitchReyno/InvenTree-Importer/issues/829) (catch handlers that bind no error) and [#839](https://github.com/MitchReyno/InvenTree-Importer/issues/839) (a full raw-output queue counting events below the minimum level).
- The VM smoke tests were not run during this change. Their mounted test files need an app image built from the same checkout.

**Final state (2026-12-16).** The plan ([#923](https://github.com/MitchReyno/InvenTree-Importer/pull/923)) and PR-A to PR-E ([#947](https://github.com/MitchReyno/InvenTree-Importer/pull/947), [#951](https://github.com/MitchReyno/InvenTree-Importer/pull/951), [#953](https://github.com/MitchReyno/InvenTree-Importer/pull/953), [#954](https://github.com/MitchReyno/InvenTree-Importer/pull/954), [#958](https://github.com/MitchReyno/InvenTree-Importer/pull/958)) are merged. Every open item above about merged behaviour has an issue, except the two stated limits (pools outside `database()`, and the smoke image).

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

### PR-D: impact check and adversarial pass before round 1 (2026-12-16)

- **Readers.** Exported signatures are unchanged except `RawOutputEvents`: its constructor no longer takes a logger (two test call sites, both updated) and it gains `enable()`. Every caller of `attach` still compiles. `interface-lines.ts` now imports the marker constant from `agents/shared-vm/turns/turn-claimed.ts`, a module with no imports, so the guest bundle gains nothing.
- **Siblings.** Tests naming a converted event, a failure-run event or a `raw_output_` event: 140 integration and functional files. The 16 that build a recorder were run, 11 failed and were moved; of the rest, the 23 under `src/agents` and `tests/agents` that read records or stderr were run and pass. `session-continuation-groups.integration.test.ts` was left to CI because it can hang ([#825](https://github.com/MitchReyno/InvenTree-Importer/issues/825)).
- **Order.** Each entry point's `main` receives the logger `runEntrypoint` configured, so `enable()` runs after the role and level are set, as `attach` did.
- **State.** `enabled` is set once at start and never cleared outside tests.
- **Tried to break.** An event below the minimum level (not queued); an event before `enable()` (dropped, not counted); a capture running while an event is emitted (the line reaches the sink's writer only); nested `enable()` in tests (the returned function restores the earlier setting); `attach` with a logger (switches nothing on); the marker beside a record in one process (two whole lines). The drain events lose their always-written flag, as the design says. Found and fixed: the first `enable()` returned a function that switched the events off instead of restoring the earlier setting.

### PR-D round 1 (GPT-6.2 Sol, head `b79779f6a`, 2026-12-16)

Two blocking and one non-blocking, all fixed:

- `attach` had an inferred return type of `() => undefined` where it was `() => void` (D10 keeps exported signatures). It now declares `() => void`.
- The guest marker test filtered empty lines and compared against the production constant, so it would have passed a marker without its newline or with a changed spelling; the relay matches both. It now compares stderr with the record followed by the literal `bench-turn-claimed\n`. Checked by removing the newline from `writeMarker`: the test fails.
- Non-blocking: the `attach` test passed a discarding logger, which could not have shown an `attach` that still formatted through it. It passes a recorder.

Impact check of the fixes: the return type has no reader that used the narrower type (`grep -rn "rawOutputEvents.attach"`: every caller discards or calls the result); the two test edits touch no source.

### PR-D round 2 (GPT-6.2 Sol, head `6e90d91e4`, 2026-12-16)

No blocking findings; the three round 1 fixes were confirmed. One non-blocking wording point, fixed in the next commit (docs only, not reviewed again): the guidelines said a process that discards the events "calls nothing", while the web process and `dev/setup.ts` still call the no-op `attach`. The rule now says such a process does not call `enable()`.

### PR-E: impact check and adversarial pass before round 1 (2026-12-16)

- **Readers.** Every signature that took a logger changed, in one commit; the typecheck over `src` and `tests` is the proof that no caller is left. Entry points: each `main` takes no argument, and `runEntrypoint` configures the logger first, as before.
- **Siblings.** The same removal applies to parameters, properties, class fields and callback types; the script named the callback types and class fields it would not touch, and each was done by hand.
- **Order.** `main.ts` and the apply worker configure the logger at the same points as before, with `configureLog` in place of `processLog`.
- **State.** None added. The raw-output `enabled` flag is unchanged.
- **Tried to break.** An argument with an effect removed with its parameter (found: `failOnWarnings(t)`, fixed); a capture nested under a fixture's capture (found in the turn-end test, fixed); a helper that read a recorder parameter (three, restored with the capture type); a required parameter after a removed trailing argument (three, restored); failure-run levels against every pair in the old catalogue; raw-output levels against the old catalogue; the stop record when `INTAKE_LOG_LEVEL` is invalid (still written at `error` under the role).

### PR-E round 1 (GPT-6.2 Sol, on `9f41342ff`): four blocking, one non-blocking

- **Blocking, fixed: the mounted test files no longer fit an older app image.** `withLegacyClock` put the clock where an image built before this change expects a logger, so the first request failed. Any image old enough to need the clock also needs the logger, which these files can no longer pass, so the helpers served nothing. `withLegacyClock` and `legacyClockOption` are deleted with their seven uses, `intake-server/TESTING.md` says the smoke image must be built from the same checkout as the tests, and BI-055's follow-up note about the helpers is removed from the index.
- **Blocking, fixed: the failure-run tests no longer checked levels.** Both tests assert the level of each record. Mutation: writing recoveries at `warn` fails both (restored from a backup copy).
- **Blocking in part, fixed: leftover names.** The sweep test's alias `processLog` is renamed and `tests/placement.json` no longer names `recordingLog`. Not changed: `tests/support/log-contract.ts` takes a `Logger` on purpose, because the contract suite runs the same calls against the root logger, a child and Fastify's.
- **Blocking, fixed: the guidelines said a failure run writes `info` when it ends.** It writes it when the work next succeeds; `gone` forgets the run silently.
- **Non-blocking, fixed:** the architecture section names the byte-limit cut-down as the other way a field is removed.

Impact check of the fixes: the helpers' only users were the three mounted files (search `withLegacyClock|legacyClockOption` over the repository: none left outside archived plans). A current build ignored the extra argument, so removing it changes nothing for a current image; typecheck, the two unit files and six integration and functional files that use `tests/support/processing.ts` pass.

### PR-E round 2 (GPT-6.2 Sol, on `d356bc4dd`): two blocking, one non-blocking

- **Blocking, fixed: the unkeyed failure-run test no longer checked the error.** It asserts each failed record's error message again.
- **Blocking, fixed: a comment in `live/routes.ts` named the removed `framework_error` event.** A search of `src` and `tests` for `framework_` finds no other.
- **Non-blocking, fixed:** the guidelines heading says registered credentials, which include a database URL's password.

### PR-E round 3 (GPT-6.2 Sol, on `f65bcba57`): no blocking findings

One non-blocking finding, fixed: the shared guidelines still said the VM smoke tests keep relative imports to load over older app images.

### PR-Z review (GPT-6.2 Sol, on `4f165a566`): four blocking

- **Fixed: five relative links broke when the change moved** (`proposal.md`, `tasks.md`); each is rebased from the archived directory.
- **Fixed: the session tool requirement promised one record per request whatever the level.** Since PR-A the record follows the minimum level, as the web request requirement already says. The main spec says so, and the archived delta carries the requirement as modified so the two still agree.
- **Fixed: the final open items omitted [#949](https://github.com/MitchReyno/InvenTree-Importer/issues/949).**
- **Open: the overlap check's two warnings.** The archive guide asks for the user's confirmation of sync order on any warning. The other two changes modify different requirements of `operations-backup-restore`, so order cannot change the result; the PR waits for that confirmation before merging.

### PR-Z review round 2 (on `f31c77484`): two blocking

- **Fixed: `session_tool_failed` in the same requirement is also subject to the minimum level** (it is written at `warn`).
- **Out of scope, already recorded:** the credential reply listener retries a failed connection or `LISTEN` without a record, against the retry-loop requirement. This change did not touch that path; it is one of the catch handlers listed in [#829](https://github.com/MitchReyno/InvenTree-Importer/issues/829).

### PR-Z review round 3 (on `c1a467e3e`): one blocking by the reviewer's reading, recorded as a known issue

A database disconnect while a media worker publishes a claimed command stops the process, and the stop record is written outside the command's context, so it lacks `batch_id`. The failure is recorded with its error; only the identifier is missing, and reaching it needs a database failure. Under the bar agreed for this change (a failure logged with less detail is Low, not blocking) it is filed as [#961](https://github.com/MitchReyno/InvenTree-Importer/issues/961) with a `TODO(#961)` at the site. Two non-blocking notes: the envelope's 256-character cap on `type`, `name` and `code` is not spelled out in the spec, and #829 again. The loop stops here: no finding remains that a user reaches on an ordinary path.

