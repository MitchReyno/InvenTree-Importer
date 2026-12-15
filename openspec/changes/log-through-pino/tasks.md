# Implementation and delivery tasks

## Plan context

- Change name: `log-through-pino` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-065](../../../docs/PLANNED_FUNCTIONALITY.md).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the [`server-logging` delta](specs/server-logging/spec.md).
- Reuse decision: Pino 10.4.0 as the logger, with the project's redactor and error records plugged in.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

Before the first edit, read `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `TESTING.md` and `intake-server/TESTING.md`, as `AGENTS.md` requires.

## Task map and dependencies

| Task | Type | Outcome | Prerequisites |
| --- | --- | --- | --- |
| 1 | Behavioral | The Pino logger module exists, and the old interface writes through it | `inject-the-clock` archived; the intake moves of `group-source-folders` merged |
| 2 | Behavioral | Fastify uses the instance, requests carry their ID on every record, and the launcher renders messages | 1 |
| 3 | Refactor | The web process and its services call `log` directly | 2 |
| 4 | Refactor | Media and processing call `log` directly | 2 |
| 5 | Refactor | Agents, the VM guest and raw-output events call `log` directly | 2 |
| 6 | Removal and docs | The old interface, catalogue and adapter are gone, and the documents describe the new logging | 3, 4, 5 |
| 7 | Sync and archive | Specs synced and change archived | Every other PR merged |

Tasks 3, 4 and 5 are independent of each other.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | The logger module, the Fastify wiring, request context and the launcher's renderer; every existing call site still compiles | 1, 2 | The behaviour change lands once, behind the old interface, and can be reviewed without the mechanical conversion | The prerequisites of task 1 | Base `main`; branch `feat/log-through-pino-foundation`; subject `feat(log-through-pino): log through one Pino instance` | The task checks, `pnpm test:dev`, review, CI green including the full PostgreSQL and process tiers |
| PR-B | The web process and its services converted | 3 | One process's call sites and tests | PR-A | Base `main`; branch `refactor/log-through-pino-web`; subject `refactor(log-through-pino): convert the web process` | The task checks, review, CI green |
| PR-C | Media and processing converted | 4 | The worker processes outside agents | PR-A | Base `main`; branch `refactor/log-through-pino-workers`; subject `refactor(log-through-pino): convert media and processing` | The task checks, review, CI green |
| PR-D | Agents, the guest and raw-output events converted | 5 | The largest area, with the guest bundle and the off-loop writer | PR-A | Base `main`; branch `refactor/log-through-pino-agents`; subject `refactor(log-through-pino): convert agents and the guest` | The task checks, the guest build, review, CI green |
| PR-E | The old interface, catalogue and adapter deleted; documents updated | 6 | Deletion is safe only when nothing imports the old names | PR-B, PR-C and PR-D | Base `main`; branch `refactor/log-through-pino-remove-old`; subject `refactor(log-through-pino): remove the old logger` | Typecheck, `pnpm lint:unused`, Markdown checks, review, CI green |
| PR-Z | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup. | 7 | Closes the change once all delivered work has merged | Every other bundle merged | Base `main`; branch `docs/log-through-pino-archive`; subject `docs(log-through-pino): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

## 1. The logger module

- PR delivery: PR-A.
- Outcome: `src/events/log.ts` exports `log`, `configureLog`, `withLogContext` and `formatRecord`. `processLog`, `recordingLog`, `discardLog` and `EventLog` are re-implemented on top of it, so no call site changes.
- Scope and approach: design D1, D2, D4, D5, D8 and D10. Add `pino` as a direct dependency of `intake-server` at the version the lockfile already resolves. Keep `error-record.ts`, the redactor and `writeWhole` as they are.
- Prerequisites: `inject-the-clock` archived, and the intake moves of `group-source-folders` merged.
- Acceptance: the delta's "One record envelope" and "A minimum level set by configuration", and the main spec's redaction and error-record requirements.
- TDD approach: RED first for the new behaviour (a `message`-only record, free fields kept, redaction of a token in a message). The existing logger tests are the characterization suite for everything kept.
- Verification, from `intake-server/`:
  - `npx tsx --test src/events/*.test.ts src/redaction/*.test.ts`;
  - `pnpm typecheck:intake`, `pnpm lint:readability` and `pnpm lint:tests`;
  - `node scripts/build-guest.cjs`.
- Risks and decisions: the guest bundle's size and start-up, context across DBOS, and the cost of parsing each line. Each is measured here and recorded in `notes.md`.

- [ ] 1.1 Baseline: run the events and redaction tests on the branch point and record the result.
- [ ] 1.2 Proof of fit, recorded in `notes.md` before any other work:
  - [ ] 1.2.1 Build the guest with Pino imported, and record the bundle's size before and after and that it starts.
  - [ ] 1.2.2 Write a record inside a DBOS workflow step started from a request wrapped in `AsyncLocalStorage.run`, and record whether the identifier is present.
  - [ ] 1.2.3 Time 10,000 records through the parse, redact and write path, and record the cost per record.
- [ ] 1.3 RED: add failing tests for a `message`-only record, a record with `event` and `message`, free fields kept, a token redacted in a message and in a field, a string clipped with its marker, and a record held to 65536 bytes.
- [ ] 1.4 GREEN: write the module (D1, D2), its output stream (D4) and error formatting (D5).
- [ ] 1.5 Re-implement `processLog`, `recordingLog`, `discardLog` and `EventLog` (`write`, `child`, `redirect`, `enabled`) on the module, and adapt the existing logger tests only where they assert `dropped_fields` or an always-written record below the minimum.
- [ ] 1.6 Add `captureLogs` to `tests/support` and the quiet preload to the test scripts (D8), with a test that a captured record does not reach stderr.
- [ ] 1.7 Run the verification commands and the checks named above.

## 2. Fastify, request context and the launcher

- PR delivery: PR-A.
- Outcome: both servers pass the Pino instance to Fastify, every record written during a request carries its `request_id`, and the dev launcher renders `message`.
- Scope and approach: design D3, D6 and D9. Files: `src/api/server.ts`, `src/agents/tools/server.ts`, `src/media/worker.service.ts`, `src/events/fastify-logger.ts` (left in place, unused, until task 6), `tooling/dev/log-format.cjs`.
- Prerequisites: task 1.
- Acceptance: the delta's "Records carry their request and work identifiers"; the main spec's request-record, tool-server and interface-line requirements unchanged.
- TDD approach: RED for each scenario of the new requirement, and for a header and query string absent from a `request.log` record.
- Verification:
  - from `intake-server/`, the web logging, request-recorder sequence and tool-server test files individually;
  - `pnpm test:dev` for the renderer;
  - the full PostgreSQL and process tiers in CI.
- Risks and decisions: tests that assert `framework_*` events change to assert the message.

- [ ] 2.1 Baseline: run the web logging, request-recorder and tool-server tests, and `pnpm test:dev`.
- [ ] 2.2 RED: a service-level record carries the response's `correlation_id`; two interleaved requests keep their own IDs; a timer started at process start carries none; a database pool error raised after the request that opened the connection carries none; `request.log.info({ req })` leaks no header or query string.
- [ ] 2.3 GREEN: pass `loggerInstance: log` with `childLoggerFactory`, add the `onRequest` context hook to both servers, and replace the media worker's `child()` with `withLogContext`.
- [ ] 2.4 RED then GREEN in `tooling/tests/dev-log-format.test.cjs`: a record with `message` and no `event` renders as a structured line, and one with both shows both.
- [ ] 2.5 Run the verification commands; attach a `pnpm dev` start and stop listing to the PR.

## 3. Convert the web process and its services

- PR delivery: PR-B.
- Outcome: no file under `src/api`, `src/capture`, `src/review`, `src/operator-review`, `src/attention`, `src/header`, `src/inventory`, `src/live`, `src/research`, `src/execution`, `src/dev`, nor `main.ts`, `drain-deadline.ts`, `events/entrypoint.ts` and `events/failure-run.ts`, takes or passes a logger.
- Scope and approach: design D10. Write the codemod under `tooling/` and keep it for tasks 4 and 5. Convert `log.write` calls, remove logger parameters and their `discardLog` defaults, and move tests from `recordingLog` to `captureLogs`.
- Prerequisites: task 2.
- Acceptance: behaviour unchanged. Every record these modules wrote before is still written, with the same event code, level and fields.
- TDD approach: a refactor on existing coverage. Before converting, capture each affected test file's asserted records; they must match afterwards.
- Verification: the affected unit and functional test files individually, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`; the full tiers in CI.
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
- Verification: the media and processing test files that cover the change individually, typecheck and lint; the full tiers in CI. Build the decoder image first if a PostgreSQL or process file needs it.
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
- Verification: the agents test files that cover the change individually, `node scripts/build-guest.cjs`, typecheck and lint; the full tiers in CI. A real-VM run is not part of this task.
- Risks and decisions: this is the largest area (28 files). Session code whose behaviour depends on event order keeps its sequence tests unchanged.

- [ ] 5.1 RED then GREEN: replace `rawOutputEvents.attach` with `enable()` and `formatRecord`, and update the entry points that call it.
- [ ] 5.2 Run the codemod over `src/agents`, then remove the logger parameters and defaults.
- [ ] 5.3 Convert the affected tests.
- [ ] 5.4 Build the guest and run the relay test that reads `bench-turn-claimed` beside the guest's records.
- [ ] 5.5 Search for remaining `EventLog`, `discardLog` and `.write('` under `src/agents`, record and resolve each.
- [ ] 5.6 Run the verification commands.

## 6. Remove the old logger and update the documents

- PR delivery: PR-E.
- Outcome: `catalogue.ts`, `fastify-logger.ts`, the `EventLog` interface, `processLog`, `recordingLog`, `discardLog` and the codemod are deleted. The documents describe the logging as built.
- Scope and approach: delete what nothing imports. Update `intake-server/CODE_GUIDELINES.md`, `ARCHITECTURE.md`, `README.md`, `TESTING.md` and `docs/development.md`.
- Prerequisites: tasks 3, 4 and 5 merged.
- Acceptance: a repository search finds no import of the removed names.
- TDD approach: not test-first. The typecheck and `pnpm lint:unused` prove the removal.
- Verification: `pnpm typecheck:intake`, `pnpm lint:unused`, `pnpm lint:readability`, `pnpm lint:markdown`, the events tests; the full tiers in CI.
- Risks and decisions: check each known issue the proposal lists as related (#706, #829, #839, #845). For each one this change fixed, remove its `TODO` and say `Fixes #n` in this PR.

- [ ] 6.1 Search the repository for the removed names and record the result in `notes.md`.
- [ ] 6.2 Delete the old interface, the catalogue, the adapter, their tests and the codemod.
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
