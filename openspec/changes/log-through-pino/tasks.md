# Implementation and delivery tasks

## Plan context

- Change name: `log-through-pino` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-065](../../../docs/PLANNED_FUNCTIONALITY.md).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md), and the [`server-logging`](specs/server-logging/spec.md) and [`operations-backup-restore`](specs/operations-backup-restore/spec.md) deltas.
- Reuse decision: Pino 10.4.0 as the logger, with the project's redactor and error records plugged in.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

Before the first edit, read `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `TESTING.md` and `intake-server/TESTING.md`, as `AGENTS.md` requires.

## Task map and dependencies

| Task | Type | Outcome | Prerequisites |
| --- | --- | --- | --- |
| 1 | Behavioral | The Pino logger module exists, and the old names and shared helpers work on top of it | `inject-the-clock` archived; the intake moves of `group-source-folders` merged |
| 2 | Behavioral | Fastify and the request recorder use the instance, records carry their identifiers, and the launcher renders messages | 1 |
| 3 | Refactor | The web process and its services call `log` directly | 2 |
| 4 | Refactor | Media and processing call `log` directly | 2 |
| 5 | Refactor | Agents, the VM guest and raw-output events call `log` directly | 2 |
| 6 | Removal and docs | The old interface, catalogue and adapter are gone, and the documents describe the new logging | 3, 4, 5 |
| 7 | Sync and archive | Specs synced and change archived | Every other PR merged |

Tasks 3, 4 and 5 are independent of each other: task 1 leaves every shared helper accepting the logger its callers still pass, and task 6 removes those parameters.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | The logger module with the old names working on top of it, the Fastify wiring, request context, the request recorder, the shared helpers' optional parameters and the launcher's renderer; every existing call site and test still compiles | 1, 2 | The behaviour change lands once, behind the old interface, and can be reviewed without the mechanical conversion | The prerequisites of task 1 | Base `main`; branch `feat/log-through-pino-foundation`; subject `feat(log-through-pino): log through one Pino instance` | The task checks, `pnpm test:dev`, review, CI green including the full PostgreSQL and process tiers |
| PR-B | The web process and its services converted | 3 | One process's call sites and tests | PR-A | Base `main`; branch `refactor/log-through-pino-web`; subject `refactor(log-through-pino): convert the web process` | The task checks, review, CI green |
| PR-C | Media and processing converted | 4 | The worker processes outside agents | PR-A | Base `main`; branch `refactor/log-through-pino-workers`; subject `refactor(log-through-pino): convert media and processing` | The task checks, review, CI green |
| PR-D | Agents, the guest and raw-output events converted | 5 | The largest area, with the guest bundle and the off-loop writer | PR-A | Base `main`; branch `refactor/log-through-pino-agents`; subject `refactor(log-through-pino): convert agents and the guest` | The task checks, the guest build, review, CI green |
| PR-E | The old names, the shared helpers' optional parameters, the catalogue and the adapter deleted; documents updated | 6 | Deletion is safe only when nothing imports the old names | PR-B, PR-C and PR-D | Base `main`; branch `refactor/log-through-pino-remove-old`; subject `refactor(log-through-pino): remove the old logger` | Typecheck, `pnpm lint:unused`, Markdown checks, review, CI green |
| PR-Z | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 7 | Closes the change once all delivered work has merged | Every other bundle merged | Base `main`; branch `docs/log-through-pino-archive`; subject `docs(log-through-pino): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The logger module

- PR delivery: PR-A.
- Outcome: `src/events/log.ts` exports `log`, `configureLog`, `withLogContext` and `formatRecord`. The old names and the shared helpers work on top of it, so no call site or test outside `src/events` changes.
- Scope and approach: design D1, D2, D4, D5, D8 and D10. Add `pino` as a direct dependency of `intake-server` at the version the lockfile already resolves. Keep `error-record.ts`, the redactor, `parseLogLevel` and `writeWhole` as they are. Update `docs/development.md` where it tells an operator to wait for a lifecycle record.
- Prerequisites: `inject-the-clock` archived, and the intake moves of `group-source-folders` merged.
- Acceptance: the delta's "One record envelope" and "A minimum level set by configuration"; the main spec's redaction, error-record and "lead with the server's own error" requirements; both deltas' wording on `web_draining`.
- TDD approach: RED first for the new behaviour, listed in 1.3. The existing logger tests are the characterization suite for everything kept.
- Verification, from `intake-server/`:
  - unit files: `npx tsx --test src/events/event-log.test.ts tests/events/event-log.policy.test.ts`, the new module's test file and the redaction unit files;
  - integration and functional files: `pnpm db:intake test:files src/events/log-writing.functional.test.ts tests/agents/build-guest.functional.test.ts tests/agents/guest-bundle-imports.functional.test.ts`, plus each failure-run test file;
  - `pnpm typecheck:intake`, `pnpm lint:readability` and `pnpm lint:tests`.
- Risks and decisions: Pino resolving for the guest build, context across DBOS, and the cost of parsing each line. Each is measured here and recorded in `notes.md`.

- [ ] 1.1 Baseline: run the verification files on the branch point and record the result.
- [ ] 1.2 Proof of fit, recorded in `notes.md` before any other work:
  - [ ] 1.2.1 Add the dependency and confirm `node scripts/build-guest.cjs` resolves `pino` from the output directory, which is where the built guest loads third-party packages.
  - [ ] 1.2.2 Write a record inside a DBOS workflow step started from a request wrapped in `AsyncLocalStorage.run`, and record whether the identifier is present.
  - [ ] 1.2.3 Time 10,000 records through the parse, redact and write path, and record the cost per record.
- [ ] 1.3 RED: add failing tests for:
  - [ ] 1.3.1 a `message`-only record, a record with `event` and `message`, and free fields kept;
  - [ ] 1.3.2 caller fields named `time`, `level` and `role` dropped, with each envelope key written once;
  - [ ] 1.3.3 a token redacted in a message, a field and an error's text, and a string clipped with its marker;
  - [ ] 1.3.4 both stages of the size cap: an oversized error record shortened, then an oversized `request_failed` and an oversized message-only record cut to the fallback the spec defines;
  - [ ] 1.3.5 an error whose `message` getter throws, through `log.error(error)` and `log.error({ err: error })`, recorded without throwing;
  - [ ] 1.3.6 the level policy: `trace`, `fatal` and `silent` refused from `INTAKE_LOG_LEVEL`; a `trace` call written as `debug` at a `debug` minimum; `configureLog` changing what `formatRecord` yields.
- [ ] 1.4 GREEN: write the module (D1, D2), its output stream (D4) and the error hook (D5).
- [ ] 1.5 Make the old names work on the module (D10): `EventLog` (`write`, `child`, `redirect`, `enabled`), `processLog`, `discardLog` and `recordingLog`. Adapt the existing logger tests only where they assert `dropped_fields` or an always-written record below the minimum.
- [ ] 1.6 Make the logger parameter optional and unused in `runEntrypoint` and the failure-run helpers, keeping the invalid-level refusal path and registering the environment's credentials before the level is read. Their tests keep passing unchanged.
- [ ] 1.7 Add `captureLogs` to `tests/support` and the quiet preload to the test scripts (D8), with a test that a captured record does not reach stderr.
- [ ] 1.8 Update `docs/development.md`: a lifecycle record such as `vm_agent_drain_complete` needs the default level.
- [ ] 1.9 Run the verification commands and the checks named above.

## 2. Fastify, request context and the launcher

- PR delivery: PR-A.
- Outcome: both servers pass the Pino instance to Fastify, the request recorder writes through it, records carry their identifiers, and the dev launcher renders `message`.
- Scope and approach: design D3, D6 and D9. Files: `src/api/server.ts`, `src/agents/tools/server.ts`, `src/events/request-recorder.ts`, `src/media/worker.service.ts`, `tests/support/web-logging.ts`, `tooling/dev/log-format.cjs`. The server factories keep an optional, unused logger parameter until task 6. `src/events/fastify-logger.ts` is left in place, unused, until task 6.
- Prerequisites: task 1.
- Acceptance: the delta's "Records carry their request and work identifiers" and its "Web API request IDs and request records"; the main spec's tool-server and interface-line requirements unchanged.
- TDD approach: RED for each scenario of the identifiers requirement, and for a header and query string absent from a `request.log` record. The request-recorder sequence test is the characterization suite for the recorder.
- Verification:
  - from `intake-server/`: `pnpm db:intake test:files tests/api/web-logging.integration.test.ts tests/api/web-process-logging.functional.test.ts src/events/request-recorder.sequence.integration.test.ts src/agents/tools/server.refusal.integration.test.ts`, plus the media worker's integration file;
  - `npx tsx --test src/agents/tools/server.test.ts`;
  - `pnpm test:dev` for the renderer;
  - the full PostgreSQL and process tiers in CI.
- Risks and decisions: tests that assert `framework_*` events change to assert the message.

- [ ] 2.1 Baseline: run the verification files and `pnpm test:dev`.
- [ ] 2.2 RED, web API and tool server:
  - [ ] 2.2.1 a service-level record carries the response's `correlation_id`, and two interleaved requests keep their own IDs;
  - [ ] 2.2.2 a socket error logged through `request.log` after the response, and an aborted request, each carry the request's ID;
  - [ ] 2.2.3 a timer started at process start carries none, and a database pool error raised after the request that opened the connection carries none;
  - [ ] 2.2.4 code below a route that logs its own `request_id` field gets the request's ID, once;
  - [ ] 2.2.5 `request.log.info({ req })` leaks no header or query string.
- [ ] 2.3 GREEN: pass `loggerInstance: log` with `requestIdLogLabel`, add the `onRequest` context hook to both servers, and convert the request recorder to `log`, keeping its explicit IDs and levels.
- [ ] 2.4 RED then GREEN, media: a record written during a claimed command's decode carries its `batch_id`, and an idle pass's record carries none. Open the context when the command is claimed.
- [ ] 2.5 Move `tests/support/web-logging.ts` and the tool-server fixtures to `captureLogs`, so they see what Fastify writes through the root logger.
- [ ] 2.6 RED then GREEN in `tooling/tests/dev-log-format.test.cjs`: a record with `message` and no `event` renders as a structured line, one with both shows both, and an event record with no `time` renders as it does today.
- [ ] 2.7 Run the verification commands; attach a `pnpm dev` start and stop listing to the PR.

## 3. Convert the web process and its services

- PR delivery: PR-B.
- Outcome: no file under `src/api`, `src/capture`, `src/review`, `src/operator-review`, `src/attention`, `src/header`, `src/inventory`, `src/live`, `src/research`, `src/execution` or `src/dev`, nor `main.ts` and `drain-deadline.ts`, passes a logger or takes one, apart from the optional parameters task 1 and task 2 left on shared helpers.
- Scope and approach: design D10. Write the codemod under `tooling/` and keep it for tasks 4 and 5. Convert `log.write` calls, remove logger parameters and their `discardLog` defaults, and move tests from `recordingLog` to `captureLogs`.
- Prerequisites: task 2.
- Acceptance: behaviour unchanged. Every record these modules wrote before is still written, with the same event code, level and fields.
- TDD approach: a refactor on existing coverage. Before converting, capture each affected test file's asserted records; they must match afterwards.
- Verification: the affected unit files with `npx tsx --test`, the affected integration and functional files with `pnpm db:intake test:files`, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`; the full tiers in CI.
- Risks and decisions: a function that defaulted to `discardLog` now writes. List each one in the PR body, so a newly visible record is expected, not a surprise.

- [ ] 3.1 Write the codemod with tests for each call shape it converts, including the per-call level override.
- [ ] 3.2 Run it over this task's directories, then remove the logger parameters and defaults by hand.
- [ ] 3.3 Convert the affected tests to `captureLogs`, and delete `discardLog` arguments.
- [ ] 3.4 Search for every remaining `EventLog`, `discardLog` and `.write('` under this task's paths, record the matches in `notes.md`, and resolve each.
- [ ] 3.5 Run the verification commands.

## 4. Convert media and processing

- PR delivery: PR-C.
- Outcome: no file under `src/media` or `src/processing` takes or passes a logger.
- Scope and approach: as task 3, with the codemod it wrote.
- Prerequisites: task 2. Task 3's codemod, taken from `main` or cherry-picked if PR-B has not merged.
- Acceptance and TDD approach: as task 3.
- Verification: the affected unit files with `npx tsx --test`, the affected integration and functional files with `pnpm db:intake test:files`, typecheck and lint; the full tiers in CI. Build the decoder image first if a PostgreSQL or process file needs it.
- Risks and decisions: the media drain, dispatcher and render worker default to `discardLog` at five sites.

- [ ] 4.1 Run the codemod over `src/media` and `src/processing`, then remove the logger parameters and defaults.
- [ ] 4.2 Convert the affected tests.
- [ ] 4.3 Search for remaining `EventLog`, `discardLog` and `.write('` under these paths, record and resolve each.
- [ ] 4.4 Run the verification commands.

## 5. Convert agents, the guest and raw-output events

- PR delivery: PR-D.
- Outcome: no file under `src/agents` takes or passes a logger. Raw-output events format through `formatRecord` and are switched on by `enable()`.
- Scope and approach: as task 3, plus design D7. The session, native and guest entry points call `configureLog` through `runEntrypoint`.
- Prerequisites: task 2, and the codemod as in task 4.
- Acceptance: as task 3. The main spec's "Interface lines keep their text and stream" guest scenario, and the raw-output events stay off in the web process.
- TDD approach: a refactor on existing coverage, with RED first for `enable()`: an event emitted before it is dropped, and one after it is queued.
- Verification: the affected unit files with `npx tsx --test`; the affected integration and functional files with `pnpm db:intake test:files`, including `src/agents/shared-vm/guest-main.functional.test.ts`, `tests/agents/build-guest.functional.test.ts` and `tests/agents/guest-bundle-imports.functional.test.ts`; the built guest started in the runner image (5.4); typecheck and lint; the full tiers in CI. A real-VM turn is not part of this task.
- Risks and decisions: this is the largest area (28 files). Session code whose behaviour depends on event order keeps its sequence tests unchanged.

- [ ] 5.1 RED then GREEN: replace `rawOutputEvents.attach` with `enable()` and `formatRecord`, and update the entry points that call it.
- [ ] 5.2 Run the codemod over `src/agents`, then remove the logger parameters and defaults.
- [ ] 5.3 Convert the affected tests.
- [ ] 5.4 Build the runner image, start the built guest entry in it, and record in `notes.md` that it loads Pino from the image and writes its JSON records and the exact line `bench-turn-claimed` to stderr. `tooling/tests/relay-turns.test.cjs` uses a fake guest, so it does not show this.
- [ ] 5.5 Search for remaining `EventLog`, `discardLog` and `.write('` under `src/agents`, record and resolve each.
- [ ] 5.6 Run the verification commands.

## 6. Remove the old logger and update the documents

- PR delivery: PR-E.
- Outcome: `catalogue.ts`, `fastify-logger.ts`, the `EventLog` interface, `processLog`, `recordingLog`, `discardLog`, the optional logger parameters on `runEntrypoint`, the failure-run helpers and the server factories, and the codemod are deleted. The documents describe the logging as built.
- Scope and approach: delete what nothing imports. Update `intake-server/CODE_GUIDELINES.md`, `ARCHITECTURE.md`, `README.md`, `TESTING.md` and `docs/development.md`.
- Prerequisites: tasks 3, 4 and 5 merged.
- Acceptance: a repository search finds no import of the removed names.
- TDD approach: not test-first. The typecheck and `pnpm lint:unused` prove the removal.
- Verification: `pnpm typecheck:intake`, `pnpm lint:unused`, `pnpm lint:readability`, `pnpm lint:markdown`, the events unit files with `npx tsx --test` and the events integration and functional files with `pnpm db:intake test:files`; the full tiers in CI.
- Risks and decisions: check each known issue the proposal lists as related (#706, #829, #839, #845). For each one this change fixed, remove its `TODO` and say `Fixes #n` in this PR.

- [ ] 6.1 Search the repository for the removed names and record the result in `notes.md`.
- [ ] 6.2 Delete the old names, the shared helpers' optional parameters, the catalogue, the adapter and the codemod. Move the failure-run and request-recorder tests to `captureLogs` first, so their coverage stays; delete only tests of removed behaviour.
- [ ] 6.3 Update the documents, and check every logging claim in them against the code.
- [ ] 6.4 Review the related known issues and close or update each.
- [ ] 6.5 Run the verification commands.

## 7. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.
- Prerequisites: Every other task is complete and every other PR bundle has merged.
- Verification: `pnpm openspec:overlap --change log-through-pino`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 7.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).
- [ ] 7.2 Run `pnpm openspec:overlap --change log-through-pino`, then sync the delta specs into the main specs.
- [ ] 7.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
