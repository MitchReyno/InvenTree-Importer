# Implementation and delivery tasks

## Plan context

- Change name: `bi-065-log-through-pino` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-065](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md), and the [`server-logging`](specs/server-logging/spec.md) and [`operations-backup-restore`](specs/operations-backup-restore/spec.md) deltas.
- Reuse decision: Pino 10.4.0 as the logger, with the project's redactor and error records plugged in.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

Before the first edit, read `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `TESTING.md` and `intake-server/TESTING.md`, as `AGENTS.md` requires.

## Task map and dependencies

| Task | Type                      | Outcome                                                                                                                   | Prerequisites                                                                                |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1    | Behavioral                | The Pino logger module exists and meets its guarantees, and the old names work on top of it                               | `bi-055-inject-the-clock` archived; the intake moves of `bi-063-group-source-folders` merged |
| 2    | Behavioral                | Fastify and the request recorder use the instance, records carry their identifiers, and the launcher renders messages     | 1                                                                                            |
| 3    | Refactor, phase 1         | The web process and its services write through `log`                                                                      | 2                                                                                            |
| 4    | Refactor, phase 1         | Media and processing write through `log`                                                                                  | 2                                                                                            |
| 5    | Refactor, phase 1         | Agents, the VM guest and raw-output events write through `log`                                                            | 2                                                                                            |
| 6    | Removal and docs, phase 2 | Every logger parameter, the old names, the catalogue and the adapter are gone, and the documents describe the new logging | 3, 4, 5                                                                                      |
| 7    | Sync and archive          | Specs synced and change archived                                                                                          | Every other PR merged                                                                        |

Tasks 3, 4 and 5 are independent of each other and can merge in any order. They follow one rule (design D10): no logger parameter is removed and no signature narrowed before task 6, so no caller in another area breaks.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                               | Task/checklist coverage | Why this boundary is sensible                                                                                       | Prerequisites and merge order | Base, branch and subject                                                                                                         | Verification and merge gates                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The logger module and its contract test, the old names working on top of it, the phase 1 codemod, the Fastify wiring, request context, the request recorder and the launcher's renderer | 1, 2                    | The behaviour change lands once, behind the old interface, and can be reviewed without the mechanical conversion    | The prerequisites of task 1   | Base `main`; branch `feat/log-through-pino-foundation`; subject `feat(log-through-pino): log through one Pino instance`          | The task checks, `pnpm test:dev`, review, CI green including the full PostgreSQL and process tiers                          |
| PR-B   | The web process and its services write through `log`; no signature changes                                                                                                              | 3                       | One process's function bodies and tests                                                                             | PR-A                          | Base `main`; branch `refactor/log-through-pino-web`; subject `refactor(log-through-pino): convert the web process`               | The task checks, review, CI green                                                                                           |
| PR-C   | Media and processing write through `log`; no signature changes                                                                                                                          | 4                       | The worker processes outside agents                                                                                 | PR-A                          | Base `main`; branch `refactor/log-through-pino-workers`; subject `refactor(log-through-pino): convert media and processing`      | The task checks, review, CI green                                                                                           |
| PR-D   | Agents, the guest and raw-output events write through `log`; no signature changes                                                                                                       | 5                       | The largest area, with the guest and the off-loop writer                                                            | PR-A                          | Base `main`; branch `refactor/log-through-pino-agents`; subject `refactor(log-through-pino): convert agents and the guest`       | The task checks, the guest checks, review, CI green                                                                         |
| PR-E   | Every logger parameter and argument, the old names, the catalogue and the adapter deleted; documents updated                                                                            | 6                       | Removal is safe only when nothing writes through a passed logger, and doing it at once leaves no half-removed state | PR-B, PR-C and PR-D           | Base `main`; branch `refactor/log-through-pino-remove-old`; subject `refactor(log-through-pino): remove the passed-down loggers` | Typecheck, `pnpm lint:unused`, Markdown checks, review, CI green                                                            |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                                               | 7                       | Closes the change once all delivered work has merged                                                                | Every other bundle merged     | Base `main`; branch `docs/log-through-pino-archive`; subject `docs(log-through-pino): sync specs and archive`                    | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The logger module

- PR delivery: PR-A.

- Outcome: `src/events/log.ts` exports `log`, `configureLog`, `withLogContext` and `formatRecord`, and meets guarantees G1 to G6 in the design. The old names work on top of it, so no call site or test outside `src/events` changes. The phase 1 codemod exists and is tested.

- Scope and approach: design D1, D2, D4, D5, D8 and D10. Add `pino` as a direct dependency of `intake-server` at the version the lockfile already resolves. Keep `error-record.ts`, the redactor, `parseLogLevel` and `writeWhole` as they are. Update `docs/development.md` where it tells an operator to wait for a lifecycle record.

- Prerequisites: `bi-055-inject-the-clock` archived, and the intake moves of `bi-063-group-source-folders` merged.

- Acceptance: the delta's "One record envelope" and "A minimum level set by configuration"; the main spec's redaction, error-record and "lead with the server's own error" requirements; both deltas' wording on `web_draining`.

- TDD approach: RED first with the contract test (1.3), which fails until the module meets every guarantee. The existing logger tests are the characterization suite for everything kept.

- Verification, from `intake-server/`. Direct `tsx --test` runs pass the same preloads as the package scripts:
  - unit files: `npx tsx --test src/events/event-log.test.ts tests/events/event-log.policy.test.ts`, the new module's test file and the redaction unit files;
  - integration and functional files: `pnpm db:intake test:files src/events/log-writing.functional.test.ts tests/agents/build-guest.functional.test.ts tests/agents/guest-bundle-imports.functional.test.ts`, plus each failure-run test file;
  - `pnpm typecheck:intake`, `pnpm lint:readability` and `pnpm lint:tests`.

- Risks and decisions: Pino resolving for the guest build, context across DBOS, and the cost of parsing each line. Each is measured here and recorded in `notes.md`.

- [x] 1.1 Baseline: run the verification files on the branch point and record the result.

- [x] 1.2 Proof of fit, recorded in `notes.md` before any other work:
  - [x] 1.2.1 Add the dependency and confirm `pino` resolves from the guest's output directory, which is where the built guest loads third-party packages. Build a temporary guest entry that imports it, since the normal build checks only the imports it meets and nothing imports Pino yet.
  - [x] 1.2.2 Write a record inside a DBOS workflow step started from a request wrapped in `AsyncLocalStorage.run`, and record whether the identifier is present.
  - [x] 1.2.3 Time 10,000 records through the parse, redact and write path, and record the cost per record.

- [x] 1.3 RED: write the contract test from the design ("The guarantees, and how they are proven") for the `log` rows of its matrix: every call shape, outside and inside a context. Assert on the raw line: exactly one line per enabled call, each envelope and identifier key once, G1 to G6, and the expected error record on error rows. Task 2 adds the `request.log` and `fastify.log` rows.

- [x] 1.4 RED: add failing unit tests for what the matrix does not cover:
  - [x] 1.4.1 the size cap's first stage, and the fallback's byte bound with five maximum-length identifiers, a `route` and an error;
  - [x] 1.4.2 a token redacted in a message, a field and an error's text;
  - [x] 1.4.3 the level policy: `trace`, `fatal` and `silent` refused from `INTAKE_LOG_LEVEL`; a `trace` call written as `debug` at a `debug` minimum; `configureLog` changing what `formatRecord` yields.

- [x] 1.5 GREEN: write the module (D1, D2), its output stream (D4) and the call hook (D2, D5). Make `errorRecord` record an aggregate entry that throws when read as a marker and keep the rest; if that closes #693, remove its `TODO` and say `Fixes #693` in the PR.

- [x] 1.6 Make the old names work on the module (D10): `processLog` and `EventLog` (`write`, `child`, `redirect`, `enabled`) write through it; `discardLog` writes nothing; `recordingLog` stays an independent recorder with its own options. Move the file-backed and closed-stream tests in `event-log.test.ts` to the exported stream factory on a real file descriptor, since `processLog` no longer honours `fd` or `redactor`. Replace the old fallback assertions with the new fallback's, and adapt the other logger tests only where they assert `dropped_fields` or an always-written record below the minimum.

- [x] 1.7 Have `runEntrypoint` call `configureLog` and keep handing `main` a logger, keeping the invalid-level refusal path and registering the environment's credentials before the level is read. The failure-run helpers accept `undefined` as their first argument, writing to the logger when given one and to `log` when given `undefined`, with a test for each. Their existing tests keep passing unchanged.

- [x] 1.8 Add `captureLogs` to `tests/support` and the quiet preload to the test scripts and to the file-selecting runner (`scripts/run-test-files.cjs`), and document the preload for direct `tsx --test` runs in `intake-server/TESTING.md` (D8). Test that importing the module with no clock installed succeeds, that an uncaptured write with no clock installed neither writes nor throws, that a captured record does not reach stderr, and that its `time` comes from the installed test clock.

- [x] 1.9 Write the phase 1 codemod under `tooling/`, with tests for each call shape it converts, including the per-call level override and a logger passed to a failure-run helper.

- [x] 1.10 Update `docs/development.md`: a lifecycle record such as `vm_agent_drain_complete` needs the default level.

- [x] 1.11 Run the verification commands and the checks named above.

## 2. Fastify, request context and the launcher

- PR delivery: PR-A.

- Outcome: both servers pass the Pino instance to Fastify, the request recorder writes through it, records carry their identifiers, and the dev launcher renders `message`.

- Scope and approach: design D3, D6 and D9. Files: `src/api/server.ts`, `src/agents/tools/server.ts`, `src/events/request-recorder.ts`, `src/media/worker.service.ts`, `tests/support/web-logging.ts`, `src/events/log.pg-cause.integration.test.ts`, `tooling/dev/log-format.cjs`. The server factories keep their logger parameter, unused, until task 6, so callers under `src/operations`, `src/records` and `tests/support` are untouched. `src/events/fastify-logger.ts` is left in place, unused, until task 6.

- Prerequisites: task 1.

- Acceptance: the delta's "Records carry their request and work identifiers" and its "Web API request IDs and request records"; the main spec's tool-server and interface-line requirements unchanged.

- TDD approach: RED for each scenario of the identifiers requirement, and for a header and query string absent from a `request.log` record. The request-recorder sequence test is the characterization suite for the recorder.

- Verification:
  - from `intake-server/`: `pnpm db:intake test:files tests/api/web-logging.integration.test.ts tests/api/web-process-logging.functional.test.ts src/events/request-recorder.sequence.integration.test.ts src/events/log.pg-cause.integration.test.ts src/agents/tools/server.refusal.integration.test.ts`, plus the media worker's integration file;
  - `npx tsx --test src/agents/tools/server.test.ts`;
  - `pnpm test:dev` for the renderer;
  - the full PostgreSQL and process tiers in CI.

- Risks and decisions: tests that assert `framework_*` events change to assert the message.

- [x] 2.1 Baseline: run the verification files and `pnpm test:dev`.

- [x] 2.2 RED, web API and tool server. Add the `request.log` and `fastify.log` rows to the contract test, built by the real server factories with `SilentLogController`, and these cases:
  - [x] 2.2.1 a service-level record carries the response's `correlation_id`, and two interleaved requests keep their own IDs;
  - [x] 2.2.2 a socket error logged through `request.log` after the response, and an aborted request, each carry the request's ID;
  - [x] 2.2.3 a timer started at process start carries none, and a database pool error raised after the request that opened the connection carries none;
  - [x] 2.2.4 a caller's own `request_id` field is replaced by the request's, once, from code below a route and through `request.log` in a late callback;
  - [x] 2.2.5 `request.log.info({ req })` leaks no header or query string.

- [x] 2.3 GREEN: pass `loggerInstance: log`, set `requestIdLogLabel` on `SilentLogController`, and add the `onRequest` context hook to both servers. Convert to `log` the request recorder, keeping its explicit IDs and levels, and the factories' own writes: `request_failed`, `tool_request_failed` and `session_tool_failed`. Keep both factory signatures.

- [x] 2.4 RED then GREEN, media: a record written during a claimed command's decode carries its `batch_id`, and an idle pass's record carries none. Open the context when the command is claimed.

- [x] 2.5 Have `tests/support/web-logging.ts` and the tool-server fixtures collect from both the recorder they still pass to unconverted routes and `captureLogs`, as one list (D10). Every existing assertion, such as the projection-fault test's `live_socket_closed` beside `request_completed`, keeps passing unchanged. Install a clock in these fixtures through `tests/support/clocks.ts`, since a capturing test now reads the process-wide clock, and keep the one the request-recorder sequence test already installs.

- [x] 2.6 Move every test that reads `request_failed`, `tool_request_failed` or `session_tool_failed` straight from a recorder to `captureLogs`, including `src/events/log.pg-cause.integration.test.ts`. Find them by search and record the matches in `notes.md`.

- [x] 2.7 RED then GREEN in `tooling/tests/dev-log-format.test.cjs`: a record with `message` and no `event` renders as a structured line, one with both shows both, and an event record with no `time` renders as it does today.

- [x] 2.8 Run the verification commands; attach to the PR a start and stop listing of the real web process, rendered by the launcher's formatter. A full `pnpm dev` run was not made, since it also starts the agent VM; `notes.md` records the substitution.

## 3. Convert the web process and its services

- PR delivery: PR-B.

- Outcome: every function under `src/api`, `src/capture`, `src/review`, `src/operator-review`, `src/attention`, `src/header`, `src/inventory`, `src/live`, `src/research`, `src/execution`, `src/operations`, `src/records` and `src/dev`, and in `main.ts` and `drain-deadline.ts`, writes through `log`. Every logger parameter and default stays, unused.

- Scope and approach: design D10, phase 1, using the codemod task 1 added.

- Prerequisites: task 2.

- Acceptance: behaviour unchanged. Every record these modules wrote before is still written, with the same event code, level and fields. No exported signature changes.

- TDD approach: a refactor on existing coverage. Before converting, capture each affected test file's asserted records; they must match afterwards.

- Verification: the affected unit files with `npx vitest run --project unit <file>` from `intake-server`, the affected integration and functional files with `pnpm db:intake test:files`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`; the full tiers in CI.

- Risks and decisions:
  - A function whose caller passed `discardLog`, or left a defaulted logger off, now writes. List each one in the PR body, so a newly visible record is expected.
  - A parameter left unused must pass lint. Mark it the way the lint configuration accepts, and say so in `notes.md`.

- [x] 3.1 Run it over this task's paths, and replace each body's use of its passed logger with `log`, passing `undefined` where it passed a logger to the failure-run helpers. Leave every parameter and default in place.

- [x] 3.2 Move every test that reads these functions' records from a recorder to `captureLogs`, including tests outside this task's paths. Find them by running the affected files, and by CI's full tiers.

- [x] 3.3 Search this task's paths for `.write('` and for uses of a logger parameter, record the matches in `notes.md`, and resolve each.

- [x] 3.4 Run the verification commands.

## 4. Convert media and processing

- PR delivery: PR-C.

- Outcome: every function under `src/media` and `src/processing` writes through `log`. Every logger parameter and default stays, unused.

- Scope and approach: as task 3.

- Prerequisites: task 2.

- Acceptance and TDD approach: as task 3.

- Verification: the affected unit files with `npx vitest run --project unit <file>` from `intake-server`, the affected integration and functional files with `pnpm db:intake test:files`, typecheck and lint; the full tiers in CI. Build the decoder image first if a PostgreSQL or process file needs it.

- Risks and decisions: the media drain, dispatcher and render worker default to `discardLog` at five sites, so their records become visible to any caller that relied on the default.

- [x] 4.1 Run the codemod over `src/media` and `src/processing`, and replace each body's use of its passed logger with `log`, passing `undefined` where it passed a logger to the failure-run helpers. Leave every parameter and default in place.

- [x] 4.2 Move every test that reads these functions' records from a recorder to `captureLogs`, including tests outside these paths.

- [x] 4.3 Search these paths for `.write('` and for uses of a logger parameter, record and resolve each.

- [x] 4.4 Run the verification commands.

## 5. Convert agents, the guest and raw-output events

- PR delivery: PR-D.

- Outcome: every function under `src/agents` writes through `log`. Raw-output events format through `formatRecord` and are switched on by `enable()`. Every logger parameter and default stays, unused, and `rawOutputEvents.attach` stays as a call that does nothing.

- Scope and approach: as task 3, plus design D7.

- Prerequisites: task 2.

- Acceptance: as task 3. The main spec's "Interface lines keep their text and stream" guest scenario holds, and raw-output events stay off in the web process.

- TDD approach: a refactor on existing coverage, with RED first for `enable()`: an event emitted before it is dropped, and one after it is queued.

- Verification:
  - the affected unit files with `npx vitest run --project unit <file>` from `intake-server`;
  - the affected integration and functional files with `pnpm db:intake test:files`, including `src/agents/shared-vm/guest-main.functional.test.ts`, `src/agents/shared-vm/turns/guest-turn.claim.functional.test.ts`, `tests/agents/build-guest.functional.test.ts` and `tests/agents/guest-bundle-imports.functional.test.ts`;
  - the guest's start-up in the runner image (5.4);
  - typecheck and lint; the full tiers in CI.
  - A real-VM turn is not part of this task.

- Risks and decisions: this is the largest area (28 files). Session code whose behaviour depends on event order keeps its sequence tests unchanged.

- [x] 5.1 RED then GREEN: add `enable()` and `formatRecord` to raw-output events, make `attach` do nothing, and have the session worker, guest, credential and tool-worker entry points call `enable()`. Update the raw-output start-up rule in `intake-server/CODE_GUIDELINES.md` to name `enable()` in the same commit, so the guidelines never tell a new entry point to call `attach`.

- [x] 5.2 Search `src` and `tests` for `rawOutputEvents.attach`, record the matches in `notes.md`, and move each caller that needs the events on to `enable()`. The web process and `dev/setup.ts` need nothing.

- [x] 5.3 Run the codemod over `src/agents`, and replace each body's use of its passed logger with `log`, passing `undefined` where it passed a logger to the failure-run helpers. Leave every parameter and default in place.

- [x] 5.4 Move every test that reads these functions' records from a recorder to `captureLogs`, including tests outside `src/agents`.

- [x] 5.5 Guest start-up: build the runner image, start the built guest entry in it with no pairing material, and record in `notes.md` that it loads Pino from the image and writes its refusal as one JSON record on stderr.

- [x] 5.6 Guest marker, RED then GREEN: add `writeTurnClaimed` to `events/interface-lines.ts`, have the guest entry point pass it as `onClaimed`, and add a functional test that runs it in a child process beside a `log` call. Stderr holds one line exactly equal to `bench-turn-claimed` and one JSON record, and stdout is empty.

- [x] 5.7 Search `src/agents` for `.write('` and for uses of a logger parameter, record and resolve each.

- [x] 5.8 Run the verification commands.

## 6. Remove the passed-down loggers and update the documents

- PR delivery: PR-E.

- Outcome: no function in `src` or `tests` takes or passes a logger. `catalogue.ts`, `fastify-logger.ts`, the `EventLog` interface, `processLog`, `recordingLog`, `discardLog`, `rawOutputEvents.attach` and the codemod are deleted. The documents describe the logging as built.

- Scope and approach: design D10, phase 2. One mechanical pass over every area at once, so no caller is left passing an argument a function no longer takes. Update `intake-server/CODE_GUIDELINES.md`, `ARCHITECTURE.md`, `README.md`, `TESTING.md` and `docs/development.md`.

- Prerequisites: tasks 3, 4 and 5 merged.

- Acceptance: a repository search finds no logger parameter, no import of a removed name and no `discardLog` argument. Behaviour is unchanged.

- TDD approach: not test-first. The typecheck and `pnpm lint:unused` prove the removal; the existing suites prove behaviour.

- Verification: `pnpm typecheck:intake`, `pnpm lint:unused`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm lint:markdown`; the events unit files with `npx vitest run --project unit <file>` from `intake-server`; the events integration and functional files with `pnpm db:intake test:files`; the full tiers in CI.

- Risks and decisions: check each known issue the proposal lists as related (#693, #706, #829, #839, #845). For each one this change fixed, remove its `TODO` and say `Fixes #n` in this PR.

- [x] 6.1 Search `src` and `tests` for logger parameters, arguments and the names to be removed, and record the counts in `notes.md`.

- [x] 6.2 Remove every logger parameter, default and argument, including the server factories' and their callers under `src/operations`, `src/records` and `tests/support`. `runEntrypoint` stops handing `main` a logger.

- [x] 6.3 Remove the failure-run helpers' first parameter and every `undefined` passed to it. Move the remaining tests and fixtures that use `recordingLog` or `discardLog`, `tests/support/web-logging.ts` included, to `captureLogs` or to nothing, so the failure-run, request-recorder and logger coverage stays. Delete only tests of removed behaviour.

- [x] 6.4 Delete the old names, the catalogue, the adapter and the codemod.

- [x] 6.5 Update the documents, and check every logging claim in them against the code.

- [x] 6.6 Review the related known issues and close or update each.

- [x] 6.7 Run the verification commands.

## 7. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-065-log-through-pino`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 7.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 7.2 Run `pnpm openspec:overlap --change bi-065-log-through-pino`, then sync the delta specs into the main specs.

- [x] 7.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
