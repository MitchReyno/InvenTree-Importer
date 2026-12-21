# Implementation and delivery tasks

## Plan context

- Change: `bi-056-structured-intake-logging`. Every branch and commit/PR subject includes it.
- Plan: [proposal](proposal.md) (problem, evidence, reuse assessment recommending an in-house writer behind a typed facade), [design](design.md) (with its three plan-wide rules) and the [`server-logging` spec](specs/server-logging/spec.md).
- BI item: [BI-056](./). The index owns its status.
- Known issues: planned fix for [#507](https://github.com/MitchReyno/InvenTree-Importer/issues/507). Related: [#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443), [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441) and [#631](https://github.com/MitchReyno/InvenTree-Importer/issues/631).
- Before any code change, read the [shared](../../../../CODE_GUIDELINES.md) and [intake-server](../../../../intake-server/CODE_GUIDELINES.md) code guidelines, `intake-server/ARCHITECTURE.md` and `intake-server/TESTING.md`.

## Completion and commit ordering

Complete and verify a checkbox action, then check it before committing its work, staging `tasks.md` in the same commit. Leave incomplete actions and parents with unfinished subtasks unchecked. Review, publication, CI and merge actions stay pending until they happen. The only later correction is in PR-Z, which checks lines whose actions were done but left unticked.

## Task map and dependencies

| Task                                                | Type                 | Prerequisites                       | Acceptance                                                           |
| --------------------------------------------------- | -------------------- | ----------------------------------- | -------------------------------------------------------------------- |
| 1. Logging layer                                    | Behavior (library)   | None                                | Envelope; minimum level; declared fields; error records; redaction   |
| 2. Renderer reads the envelope                      | Behavior (tooling)   | None (reads both shapes)            | Saved logs requirement, terminal rendering                           |
| 3. Web API requests and web process                 | Behavior             | 1, 2                                | Request IDs and records; request errors; interface lines; envelope   |
| 4. Workers, media, review, execution and operations | Behavior (migration) | 1, 2                                | Kept causes; interface lines; envelope                               |
| 5. Agents, VM and the session tool server           | Behavior (migration) | 1, 2, 3 (reuses its Fastify wiring) | Kept causes (#507); request IDs for the tool server; interface lines |
| 6. Saved dev logs                                   | Behavior (tooling)   | 1 (the shared redactor)             | The development launcher keeps recent logs                           |
| 7. Sync specs and archive                           | Lifecycle            | Tasks 1–6 merged                    | —                                                                    |

Tasks 4, 5 and 6 each need only PR-A, apart from task 5's reuse of task 3's wiring, which is also in PR-A.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                   | Task/checklist coverage       | Why this boundary is sensible                                                                                                                                        | Prerequisites and merge order            | Base, branch and subject                                                                                             | Verification and merge gates                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-P   | The plan, plus its index entry                                                                                                                                                              | No tasks (planning artifacts) | Review the plan before code                                                                                                                                          | None                                     | `main`; `docs/structured-intake-logging-plan`; `docs(structured-intake-logging): plan structured intake logging`     | `openspec validate --strict`, Markdown/link checks, independent plan review                                                                               |
| PR-A   | The layer, the renderer and the web API: silent 500s fixed, request records; syncs the `operations-backup-restore` delta into the main spec, since PR-A is the first to emit startup detail | Tasks 1, 2, 3                 | The layer needs a real consumer to prove its API; the renderer must read the new shape before any service writes it; the web process gives the highest-value outcome | PR-P merged                              | `main`; `feat/structured-intake-logging-core`; `feat(structured-intake-logging): log requests and unexpected errors` | Fast suite, intake typecheck and lint, relevant PG/process files locally; full tiers in CI; exact-head review                                             |
| PR-B   | Workers, media, review, execution and operations on the layer, with causes kept                                                                                                             | Task 4                        | One migration pattern across non-agent processes; it touches only the session worker's three call sites in PR-C's area                                               | PR-A merged                              | `main`; `feat/structured-intake-logging-workers`; `feat(structured-intake-logging): keep causes in worker logs`      | As PR-A, plus the catch-audit record in `notes.md`                                                                                                        |
| PR-C   | Agents, VM and the session tool server on the layer; #507 fixed                                                                                                                             | Task 5                        | Touches files active agent-area plans change; rebased last to limit conflicts                                                                                        | PR-A merged; after PR-B if both are open | `main`; `feat/structured-intake-logging-agents`; `feat(structured-intake-logging): keep causes in agent and VM logs` | As PR-B, plus `node --test tooling/tests/relay-turns.test.cjs`, the bundled-guest check, and deployed-runner qualification or an explicit unverified note |
| PR-D   | Redacted saved dev logs with retention                                                                                                                                                      | Task 6                        | Tooling-only and small                                                                                                                                               | PR-A merged (the shared redactor)        | `main`; `feat/structured-intake-logging-dev-logs`; `feat(structured-intake-logging): keep recent dev logs`           | `tooling/tests` for the launcher; a manual `pnpm dev` run recorded on the PR                                                                              |
| PR-Z   | Sync the delta specs and archive                                                                                                                                                            | Task 7                        | Closes the change once delivery has merged                                                                                                                           | PR-A–PR-D merged                         | `main`; `docs/structured-intake-logging-archive`; `docs(structured-intake-logging): sync specs and archive`          | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green                                                           |

## 1. Logging layer

- PR delivery: PR-A.

- Outcome: `src/events/` provides:

  - `processLog`, `EventLog` and `recordingLog` (`log.ts`);
  - the event catalogue (`catalogue.ts`);
  - `errorRecord` (`error-record.ts`), with the `UnexpectedError` presentation and a five-deep cause chain;
  - `IntakeError` (`src/errors/intake-error.ts`), which every error class in `src` now extends;
  - the shared redactor, moved from `agents/raw-output-redaction.ts` to `src/redaction/` with a re-export at the old path, and its new credential forms;
  - `failureRun`;
  - `writeMarker` and `writeResult` (`interface-lines.ts`);
  - `INTAKE_LOG_LEVEL` parsing.

  No dependency is added, and no process uses the layer yet.

- Scope and approach: see the design's Rule 1 and its first three decisions, plus the failure-run decision. `log.ts` redacts every string value in the record, then clips and serializes it, then writes the line with `fs.writeSync`.

- Prerequisites: None.

- Acceptance: spec requirements "One record envelope", "A configured minimum level", "Fields are declared", "Error records carry full detail", "Logged failures lead with the server's own error" (its type rules; the boundary wrapping is done per area in tasks 3–5) and "Auth tokens and keys are redacted".

- TDD approach: unit tests against a temporary file descriptor fail first, because the modules don't exist. Proof-of-fit tests (`pg` errors, sync flush at exit) are written before relying on them.

- Verification: `pnpm --filter @invimport/intake-server exec tsx --test <new test files>`, `pnpm typecheck:intake`, `pnpm lint:readability`, and the new PG-tier and process-tier files run individually.

- Risks and decisions: moving the redactor touches `bi-029-capture-agent-raw-output`'s code. Keep the re-export and run its tests unchanged. #534 was fixed by #601 before delivery started; PR-A keeps its tests passing and does not close it again.

- [x] 1.1 Confirm the design's file layout under `src/events/` against the current `events/settled.ts`, and that no dependency is needed.

- [x] 1.2 RED: write the failing tests.
  - [x] 1.2.1 Envelope fields and order-independent shape; level filter; `invalid_log_level`; `role` binding; write-error containment (closed stream).
  - [x] 1.2.2 Catalogue: undeclared field dropped and counted; string clipping at 4096 and stacks at 16384 with a marker; a `@ts-expect-error` type test for an undeclared field and a wrong kind.
  - [x] 1.2.3 `errorRecord`: a `pg` `DatabaseError` stand-in keeps message, `detail`, `constraint` and `table`; a system error keeps `syscall`, `errno`, `address` and `port`; a cause chain beyond depth 3; a self-cycle; an `AggregateError`; a thrown string; an error whose getters throw.
  - [x] 1.2.4 The logging policy keeps non-credential detail: "Bearer authentication failed because the header was empty", a long base64-like run, and an error message holding escaped JSON (`\u00e9`, `\/`) all survive byte for byte; the raw-output capture policy's existing tests pass unchanged.
  - [x] 1.2.5 Whole-line writing: a multibyte record near `MAX_RECORD_BYTES`, written by a real child into a pipe whose reader is paused past several seconds and then released, arrives as one complete JSON line with no fragment before or after it; a record that fits once causes are reduced keeps every cause's identity; a record forced to the final fallback is exactly the fixed small record, under `MAX_RECORD_BYTES` in UTF-8. A listed sample of `IntakeError` subclasses, including `ProjectionAborted`, is logged once each and its emitted `code` checked; TypeScript's abstract `code` is what guarantees every subclass has one. A record holding an `AggregateError` of five children with 4,096-character multibyte names, nested causes and JSON escapes serializes within `MAX_RECORD_BYTES` (measured in UTF-8), falling back to the fixed small record when it must. The secrets guard test fails on `PASSWORD '` or `/run/secrets` outside `secrets.ts` and its SQL helper, with today's four sites (`dev/setup.ts`, `dev/readonly-setup.ts`, `dev/agent-writer.ts`, `operations/deployment-provision.service.ts`) on an allowlist that task 4 empties.
  - [x] 1.2.6 The Rule 1 redaction checks. A seeded generator registers synthetic secrets directly (including values shorter than eight characters, and one equal to `ready` that is registered but never planted). It plants registered values raw, JSON-escaped, double-escaped (#534), Unicode-escaped or URL-encoded, and each credential form (`Bearer`, `Token`, `sk-`, InvenTree token, JWT, URL userinfo and `password` query parameter) raw, JSON-escaped or double-escaped, in random fields, messages, `detail`, stacks and nested causes, including around the 4,096-character string cap and the 16,384-character stack cap. Every line must parse as JSON, and no decoded string may contain a plant; the seed and inputs print on failure. Separate focused tests cover each registration source this PR wires, the exact `web_ready` stdout line in a process test whose API key, `local`, occurs in that line's text, and the record cap's reduction steps.
  - [x] 1.2.7 The Fastify adapter: the seven methods exist; `child({}, { serializers })` ignores the serializers; a Fastify-style `log.error({ err, req }, 'msg')` writes `framework_error` with the message and the error's record, and no `req` headers; `child({ reqId })` keeps only a UUID.
  - [x] 1.2.8 `always` lifecycle events are written at `INTAKE_LOG_LEVEL=error`.
  - [x] 1.2.9 `failureRun`: one `failed` per run, one `recovered` after it, nothing on repeated success.
  - [x] 1.2.10 `IntakeError`: a guard test that fails on any direct `class … extends Error` declaration in `intake-server/src` other than `IntakeError` itself; `errorRecord` presents a foreign error as `UnexpectedError` naming the event, with the original as its cause, and an `IntakeError`'s `context` fields appear.

- [x] 1.3 GREEN: add `IntakeError` and switch every existing error class (34 at delivery) to extend it, keeping each constructor; move the redactor and add the logging policy beside it (#534 was already fixed by #601); implement `log.ts` (with the secret registry, which at start registers named credential variables whatever their length, the heuristic scan's others and every `*_URL` password; redaction runs on values before clipping and serialization), `catalogue.ts` (events and `always` lifecycle events), `error-record.ts`, `fastify-logger.ts`, `failure-run.ts` and `interface-lines.ts` until 1.2 passes.

- [x] 1.4 Proof of fit:
  - [x] 1.4.1 A process-tier test: a tsx child logs then calls `process.exit(1)`, and another throws uncaught after logging. Both records arrive.
  - [x] 1.4.2 A PG-tier test: a real duplicate key through the database layer, wrapped in a test `IntakeError`, logs a record that leads with the wrapper and whose cause holds `code: "23505"`, `detail` and `constraint`.
  - [x] 1.4.3 Fastify 5.12.7 accepts the adapter as `loggerInstance` and never calls its serializers (a real `Fastify()` instance in a fast test).

- [x] 1.5 Refactor and run typecheck, `pnpm lint:readability` and `pnpm format`. Record results and any limits (for example a bundle without source maps) in `notes.md`.

## 2. Renderer reads the envelope

- PR delivery: PR-A.

- Outcome: `tooling/dev/log-format.cjs` uses a record's `time`, hides `role` and renders an `error` record (type and message on the line, then indented context, detail, aggregate children, causes, omission counts and the deepest stack on the main `cause` chain), while today's shapes render exactly as before.

- Scope and approach: see the design's dev launcher decision. Extend `jsonRecord` and `renderFields`, line framing (`createLineWriter`) and output assembly.

- Prerequisites: None.

- Acceptance: spec scenario "Reading a crashed run" (terminal half), and the existing `dev-log-format` tests unchanged.

- TDD approach: new cases in `tooling/tests/dev-log-format.test.cjs` fail first: time used, role hidden, error record rendered.

- Verification: `node --test tooling/tests/dev-log-format.test.cjs`, then `pnpm test:dev`.

- Risks and decisions: None.

- [x] 2.1 Run the existing renderer tests as the baseline.

- [x] 2.2 RED: add cases for an envelope record, an error record with `detail` and a cause, and a record with no `time`.

- [x] 2.3 GREEN: implement, and confirm every existing case still passes unchanged.

- [x] 2.4 Verify a sample of each old line shape (JSON event, ready token, prose, logfmt) renders identically.

## 3. Web API requests and the web process

- PR delivery: PR-A.

- Outcome: the web process logs through the layer.
  - Requests get UUID IDs.
  - Every request that reaches `onRequest` gets one terminal classification, `request_completed` or `request_aborted`, written subject to the configured level (health, readiness and static assets log at `debug`).
  - Every attempted `internal_error` answer writes `request_failed` under the `correlation_id` the response would carry, even when the client has gone.
  - Fastify's own lines are reduced to framework events.
  - `main.ts`'s lines move onto the layer: `match_scan_failed` and `match_settle_failed` with cause and recovery (replacing `match_sweep_failed`), `target_health`, `web_draining` and `web_startup_refused`. `web_ready` stays a marker.

- Scope and approach: see the design's Rule 2, its Fastify decision, the catch audit and the launcher configuration. Files: `api/server.ts`, a new `api/log-controller.ts`, `live/routes.ts` (accepted-upgrade record and socket-fault record), `main.ts`, `processing/match/sweep.ts`, `header/binding.ts` (health record and the swallowed scope read), `operator-review/routes.ts` (delivery catch), every catch site in this task's directories (design table), and `tooling/dev/environment.cjs` and `tooling/dev/stack.cjs` (forwarding `INTAKE_LOG_LEVEL`). `createServer` gains a `log` parameter.

- Prerequisites: tasks 1 and 2.

- Acceptance: spec requirements "Web API request IDs and request records" (including upgrades, abandoned requests and the drain exclusion) and "Unexpected request errors are recorded under the client's ID"; the retry and live-socket scenarios; "Drain at the highest minimum"; "Launcher readiness" for `web_ready`.

- TDD approach: HTTP tests with `recordingLog` fail first. A forced 500 has no record today, and IDs are `req-N`.

- Verification:
  - Fast HTTP tests.
  - `tests/app/startup.functional.test.ts`, `tests/operations/operations-recovery.functional.test.ts` and `tooling/tests/dev-ui-no-database.test.cjs`, run individually.
  - The token-absence process test.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: if `logController` doesn't behave as its source reads, use the `onResponse` fallback and record it.

- [x] 3.1 Baseline: run the web API's HTTP tests and `tests/functional/local/app/startup.test.ts` (from `intake-server/`).

- [x] 3.2 RED:
  - [x] 3.2.1 A route throwing a database error answers 500, and exactly one `request_failed` shares its `correlation_id`.
  - [x] 3.2.2 A 409 refusal writes only `request_completed`.
  - [x] 3.2.3 IDs are UUIDs, and a client `x-request-id` is ignored.
  - [x] 3.2.4 Health requests log at `debug`, and route patterns replace paths.
  - [x] 3.2.5 Fastify's own emissions: `listen` writes one `framework_info` whose message is `listening`, with no address; Fastify's default client-error line becomes `framework_debug`; a malformed JSON body gives `request_completed` with status 400 and no framework record; the adapter maps `trace` to `debug` and `fatal` to `error`.
  - [x] 3.2.6 The Rule 2 seeded sequence test over real sockets: random endings (finish, handler throw, client close before, during and after the handler, partial upload, an app-level 403 upgrade refusal, a handshake refusal for a malformed key (which must read `upgrade_refused`, not `request_aborted`), a valid upgrade sent to an ordinary route (its ordinary HTTP answer and status), an early 403 from a root guard and one from the live route before handoff (status 403), a client leaving before handoff (`request_aborted`), an accepted upgrade, drain), checking exactly one record per request that reached `onRequest`, none for the drain 503, and `request_failed` exactly when the error handler attempted a 500. Print the seed and sequence on failure.
  - [x] 3.2.7 A live-update socket closed on a projection fault writes its `warn` record with the error record.
  - [x] 3.2.8 A client disconnects while the handler works, then the handler throws: one `request_failed` (an attempted 500) and one `request_aborted`.
  - [x] 3.2.9 The web process at `INTAKE_LOG_LEVEL=error` writes `web_draining` on SIGTERM and exits 0.
  - [x] 3.2.10 The Match sweep: request A fails; idle passes and a pass where request B settles do not recover; A's failed retry writes no second warning; A settling (or being superseded) writes one `match_settle_recovered`. Separately, a failed drift scan recovers on the next pass that scans an empty queue. `settlePendingSearches` reports each request's outcome to `onOutcome` on a mixed pass, keeps its array return, and a failing `deferRequest` throws `MatchDeferFailed`, whose cause is an `AggregateError` of the original failure and the defer failure. A settlement failure followed by a failing `deferRequest` still adds the key; a generation another sweep settled between passes clears it.
  - [x] 3.2.11 Tooling tests: `INTAKE_LOG_LEVEL` is loaded from the selected env file and is in the launcher's service environment, and an unrelated variable is not; `pnpm dev:intake`'s allowlist forwards it too. The real web child started with `INTAKE_LOG_LEVEL=loud` exits non-zero having written exactly one record, `web_startup_refused` with code `invalid_log_level`.

- [x] 3.3 GREEN: register the web process's credentials where they enter (the saved read token on load, the Settings candidate once its validated replacement is admitted, before the probe), add a test that a rejected candidate quoted by its probe error is redacted, then log the Settings probe failure at its catch as a converted refusal (keeping the public 503) and assert the record holds a redaction marker and a non-secret part of the probe's message, then wire the adapter, `genReqId`, the silent log controller (every method, including `serviceUnavailable`), the Rule 2 recorder (`src/events/request-recorder.ts`) from `onRequest`, the accepted-upgrade signal, the error-handler record and `listenTextResolver`. Forward `INTAKE_LOG_LEVEL` through the launcher allowlist only. Migrate `main.ts` and the sweep to `EventLog` and `failureRun`.

- [x] 3.4 Catch audit for this task's directories: record the search and every match's class in `notes.md`, then give each absorbed-work site its record and each cleanup site its comment. Where a foreign error leaves one of this task's route modules (Capture, Review, Operator Review, the records and attention read models, the header and the Settings credential routes), wrap it at the module's scoped route error handler in its own `IntakeError` with `{ cause }` and the route's named `:id` context, after any raw-code decision. The inventory transport and the live projection deliberately pass raw errors to callers that decide on them, and record each where it is converted or absorbed (see `notes.md`). Add a test at the real capture boundary: a duplicate-key write logs a record that leads with an internal capture-failure error the scoped handler rethrows (not the public refusal `CaptureError`, which `capture/routes.ts:76–91` consumes), with its context, and with the `pg` error in its cause reading `type: "DatabaseError"`, `name: "error"`, `code` and `detail`. Keep the startup catch's original error as the cause of its code error (`main.ts:305–316`), and test a real connection refusal and an injected error quoting the database URL.

- [x] 3.5 Extend the operations process test: saved replacement token, target read failure and forced 500, then the restarted web child's captured stderr (`startWeb` resets it) is scanned for the raw and JSON-escaped token, API key, DB URL and the database password alone.

- [x] 3.6 Update `intake-server/ARCHITECTURE.md` ("Never echoed": request records exist and carry only the request ID, method, route pattern, status when there is one, and duration) and any test that read the moved lines from stdout.

- [x] 3.7 Run `pnpm openspec:overlap --change bi-056-structured-intake-logging`, then sync the `operations-backup-restore` delta into `openspec/specs/operations-backup-restore/spec.md` in this PR, since it is the first to write startup detail that the current main spec forbids (`spec.md:161–163`).

- [x] 3.8 Run the verification above and record results on the PR.

## 4. Workers, media, review, execution and operations

- PR delivery: PR-B.

- Outcome: every non-agent process logs through the layer, and every absorbed failure in those areas logs its cause or is marked as cleanup. Command results and ready markers are unchanged.

- Scope and approach:
  - Entrypoints:
    - `execution/worker-main.ts`, where `console.error(error)` becomes an error record;
    - `review/runner-main.ts` (its migration and catch audit belong to this task, not task 3);
    - `media/*-main.ts`, `media/drain.ts` and `media/local-launcher.ts`, where the stop report keeps its fields;
    - `operations/*`;
    - `dev/*-main.ts` and `dev/setup.ts`.
  - Also `processing/lot-claim.ts`, `processing/examine-trigger.ts` and `processing/grants.ts`.
  - Every catch site in this task's directories (design table), including language `catch` blocks and `'error'` listeners.

- Prerequisites: tasks 1 and 2 (PR-A merged).

- Acceptance: "Retried and absorbed failures keep their cause"; "Interface lines keep their text and stream" for runner, media, processing and fake markers and for operations, designation, retained-apply and GC results; envelope.

- TDD approach: per site group, switch the existing tests that replace `process.stderr.write` to `recordingLog` and add a failing case asserting the cause's error record (for example `lot_claim_retrying` with the `pg` message and `code`). Readiness and result tests are the characterization guard and must pass unchanged, apart from the stream.

- Verification:
  - Fast suite.
  - Individually: `tests/media/figure-renders.functional.test.ts`, `designation` (PG), `media-startup`, `dbos.functional.test.ts`, `tests/support/processing-process.ts` users, and `grants.test.ts`.
  - `pnpm typecheck:intake` and `pnpm lint:readability`.

- Risks and decisions: an exact-string test (for example `grants.test.ts:40`, designation JSON) may encode a record that is really a result. Classify it per the design and say which in the PR.

- [x] 4.1 Record the catch search over this task's directories and every match's class (absorbed work, propagated, deliberate refusal or cleanup), and the credential-source search with each source's registration point, in `notes.md`.

- [x] 4.2 RED: add failing cause assertions for each absorbed-work site group (lot claim, examine trigger, media drain and render, execution worker exit).

- [x] 4.3 GREEN: move first-run fake and read-only setup (`dev/setup.ts`, `dev/readonly-setup.ts`) onto `generatePassword()` and `rolePasswordSql`, with a test where provisioning fails quoting the password. Register the state file's `channelSecret` when loaded. For media, keep the decoder owner's bounded IPC failure report and the operator summary (`media/local-dispatcher-main.ts:74–83`, `media/local-launcher.ts:53–80`, `dev/media-main.ts:46–50`), redact before their clipping, keep SQLite `errcode`, and verify through `src/media/stop-report.functional.test.ts`'s real fork plus a new test through the real launcher's election path (`media/local-launcher.ts:53–80`): a synthetic credential across the old clip boundary is absent from the stderr record, which keeps `errcode` and the non-secret detail. Register the dev state file's media, processing and scheduler URLs and their passwords when it is loaded (`dev/state.ts:123–139`), with a test where a worker's startup error quotes the password alone and the password itself is absent from the output. Give `triggerExamine` the `EventLog` in its options, and have `claimLotGroups` and `applyPendingIdentityWork` take the keyed runs the session worker keeps (`lotClaimRuns(log)`, `identityWorkRuns(log)`), passed from `agents/session/session-worker-main.ts` with that process's root logger (the rest of that file stays for task 5). Pass the apply child's validated level in a typed IPC field and test it through the real fork. Register the apply runner's credentials when its config is parsed (`review/runner-config.ts`) and when the apply child receives its IPC input (`execution/worker-main.ts:28–36`), with tests using synthetic credentials. Pipe the apply worker's stderr through the supervisor (`execution/supervisor.ts:24–31`), keeping its `PATH`-only environment and IPC results, and verify an exit-cause record through the real fork. Register the agent-writer password when generated or loaded (`dev/agent-writer.ts:70–93`), move the local writer's role SQL onto `rolePasswordSql` and register its password when generated (`dev/local-writer.ts:77–86`), and the deployment API password when read (`operations/deployment-provision.service.ts:12`), before the statements that use them, with a test where a failing statement repeats a synthetic password. Move each entrypoint to a root `processLog` with its role, pass `EventLog` down, and convert absorbed-work sites to records with error records and retry loops to `failureRun`. Wrap foreign errors where they leave these modules, after the `ENOENT` decisions in `media/` and `dev/pg-identity.ts`, whose tests must pass unchanged. Write a cleanup comment on each silent cleanup catch.

- [x] 4.4 Move ready markers and command results to `writeMarker` and `writeResult` with identical bytes, and confirm by running their consumers' tests.

- [x] 4.5 Update `tooling/deployment/README.md` where a named line moved stream, and run the verification above.

## 5. Agents, VM and the session tool server

- PR delivery: PR-C.

- Outcome:
  - Agent supervisors, the session worker, the model catalogue, credential channels, the coordinator, the VM guest and the session tool server log through the layer.
  - The tool server gets the adapter, random request IDs, the PR-A request recorder, and its pre-transport failure boundary: `tool_request_failed` and a 500 instead of a hung connection.
  - The #507 release-write failure is logged with its cause.
  - The guest logs its error's record before `guest_turn_refused`.
  - `bench-turn-claimed` is unchanged.

- Scope and approach:
  - `agents/worker-main.ts` and `agents/session/*`, `agents/model-catalog/*`, `agents/raw-output*.ts`, `agents/held-capacity.ts`, `agents/failures.ts`, `agents/tools/server.ts` and `agents/shared-vm/*`.
  - `turn-timing.ts`'s `vm_*` events keep their names and `at_ms` field.
  - Every catch site under `agents/`, including language `catch` blocks and `'error'` listeners.
  - Coordinate with `bi-032-name-agent-failure-causes` per the design: if it has merged, its events are declared in the catalogue here; otherwise it adopts the layer.

- Prerequisites: tasks 1–3 (PR-A merged), so the tool server reuses the log controller.

- Acceptance:
  - "A release write fails during a VM turn";
  - "Guest protocol line";
  - "Session tool server requests are recorded";
  - supervisor ready markers;
  - kept causes for the eight retry lines in `session-worker-main.ts` and the model-catalogue worker.

- TDD approach: the #507 rejection-path test fails first (no record today). The supervisor-fence, held-capacity, raw-output and turn-capacity tests move to `recordingLog` with unchanged event names.

- Verification:
  - Fast suite.
  - Individually: `pg/held-capacity`, `pg/supervisor-fence`, `pg/raw-output-storage`, `shared-vm-turn-capacity`, `shared-vm-raw-output`, `shared-vm-turn-end*`, and `process/{agents,session-worker,stale-slots}`.
  - `node --test tooling/tests/relay-turns.test.cjs`.

- Risks and decisions: conflicts with active agent-area changes. Rebase last and resolve by keeping their event names.

- [x] 5.1 Record the catch search over `agents/` and every match's class, and the credential-source search with each source's registration point, in `notes.md`, and check `bi-032-name-agent-failure-causes`'s merge state.

- [x] 5.2 RED:
  - [x] 5.2.1 The coordinator logs a failed release write with its error record, and the view stays uncitable (#507).
  - [x] 5.2.2 The guest writes the error's record before `guest_turn_refused`, and stderr still carries the exact claimed line.
  - [x] 5.2.3 Session-worker retry lines carry causes and recover once.
  - [x] 5.2.4 Two MCP requests on one still-open keep-alive connection, one ending in a transport-generated 500, each get their own `tool_request_completed` with the right status before the connection closes.
  - [x] 5.2.5 The relay: a guest error record longer than 4,096 characters, split across chunks, arrives as one valid JSON line, in a two-lane test that also checks `bench-turn-claimed` is consumed exactly once.
  - [x] 5.2.6 Over a real connection, a rejected capability lookup writes `tool_request_failed` with the request ID and error record, and the client receives 500 `tool_request_failed`, not a hang.
  - [x] 5.2.7 A fault injected inside the MCP transport after a successful lookup gives exactly one `tool_request_completed` with status 500. The test names the fault it injects, and the record carries the status the client observed, not one inferred from the fault.

- [x] 5.3 GREEN: register each session capability when it is minted and when the tool server parses its `Bearer` header, and provider keys when they are read. Make `requireTurnOwned` (`agents/session/slots.ts:274–287`) throw a typed `SlotLockBusy` with the `55P03` error as its cause, and have `session-runner.ts:1476–1486` check that type; a held slot must still take the existing capacity path. Migrate the files above, keeping every event name. Wrap foreign errors where they leave these modules, after the `ESRCH` (`agents/child.ts`) decision, whose tests must pass unchanged. Before wrapping in any function, search its callers for raw-code or foreign-type checks and record them in `notes.md`. Where an existing wrapper drops its cause, as in #441's `ResearchReapPendingError`, add the cause only if `bi-032-name-agent-failure-causes` has not already taken it. Give the tool server the PR-A adapter, `genReqId` and recorder, wrap everything before `transport.handleRequest` in the failure boundary, and give `session_tool_failed` the error record.

- [x] 5.4 Guest bundle: build with `intake-server/scripts/build-guest.cjs`, run the bundled guest against the relay test, and check the exact `bench-turn-claimed` line and envelope records. Run the deployed-runner qualification in `tooling/deployment/README.md` when a VM is available (each VM run needs Mitch's OK), otherwise record it as unverified on the PR.

- [x] 5.5 Remove the TODO comment for #507 and add `Fixes #507` to the PR body. Write `Related: #443` with a note that its coordinator half remains.

- [x] 5.6 Extend the relay's whole-line holding (`tooling/deployment/bridge/relay.mjs:314–350`) to every line starting with `{`, up to `MAX_RECORD_CHARS`, keeping the 4,096 rule for prose.

- [x] 5.7 Update `tooling/deployment/README.md` for the timing and capacity events' stream, and run the verification above.

## 6. Saved dev logs

- PR delivery: PR-D.

- Outcome: `pnpm dev` keeps each service's raw lines, owner-only, under `<state>/dev-logs/<run>/<service>.log` outside the checkout. It keeps the ten newest finished runs and never removes a run whose launcher is alive. Each file is capped at `MAX_SERVICE_LOG_BYTES` (20 MiB) with one truncation line. An in-repository or unwritable directory never stops startup.

- Scope and approach: `tooling/dev/process.cjs` (`launch` redacts each line under the fixed-versus-dynamic policy, then prints and writes it) and `tooling/dev.cjs` (the launcher's redactor with every credential it reads or passes to a child, canonical root verification, run directory, `owner` record, retention), under the design's Rules 1 and 3.

- Prerequisites: task 1 (PR-A), for the shared redactor and its credential registry.

- Acceptance: "The development launcher keeps recent logs" (all its scenarios, including the raw library print).

- TDD approach: `tooling/tests` cases with a temporary state directory fail first:
  - lines saved per service under the real names (`agents.log`), with `0600` files in a `0700` root;
  - eleven clean exits within the hour prune to ten, and the directory holds ten straight after the eleventh clean stop, before any new launch; an older run with a live owner is kept, an ownerless run is kept with a warning, and a symlinked run entry is never touched;
  - truncation at a small injected cap;
  - a state directory reached through a symlinked ancestor into the repository is refused with one warning;
  - an unstructured child line holding the env file's API key, a `Bearer` header and an InvenTree-shaped token is saved and printed with all three redacted;
  - a 20,000-character line with a credential across the old 8,192-character cut is saved and printed with the credential redacted, and a line over `MAX_CHILD_LINE_BYTES` is replaced by the fixed marker;
  - a JSON line holding an escaped control character and a token stays valid JSON after redaction;
  - with a registered key equal to `ready`, `web_ready` and the runner's ready prose are unchanged in the terminal and the saved file, while the same value in a dynamic field is redacted;
  - a run directory whose `owner` is a symlink to a finished record is treated as ownerless and kept;
  - an unwritable directory warns once and starts.

- Verification: `pnpm test:dev`, plus one manual `pnpm dev` start and stop, with the resulting directory listing on the PR.

- Risks and decisions: setup and migration output (inherited stdio) is not saved. Record it as a limit in `notes.md`.

- [x] 6.1 Baseline: run the launcher's existing `tooling/tests`.

- [x] 6.2 RED: add the cases above.

- [x] 6.3 GREEN: implement the launcher's redaction of every child line, canonical root verification, the writer, the `owner` record (`ended_at` set on clean exit, kept), retention and truncation, with the cap and clock injectable for tests.

- [x] 6.4 Run a manual `pnpm dev` start and stop, and attach the directory listing to the PR.

## 7. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the `server-logging` delta is merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: tasks 1–6 complete, with PR-A–PR-D merged.

- Verification: `pnpm openspec:overlap --change bi-056-structured-intake-logging`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`.

- [x] 7.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask Mitch how to handle it.

- [x] 7.2 Run `pnpm openspec:overlap --change bi-056-structured-intake-logging`, then sync both deltas (`server-logging` and the `operations-backup-restore` web drain modification), and confirm neither is left pending. The `operations-backup-restore` delta was already synced by PR-A (task 3.7); confirm it is not applied twice.

- [x] 7.3 Record the final open items in `notes.md`, archive the change and update the index links to the archived path.

## Delivery evidence and lifecycle follow-up

For each bundle, record the reviewed commit, check results and published/merged state once they exist.

Before publishing each PR:

- update affected docs and `notes.md`;
- attach evidence to the PR description, collapsed when there are three or more items;
- get an independent read-only review of the exact candidate and fix findings until clear;
- merge only with authorization and selected green CI.

Update the BI entry's status as evidence changes. Done requires PR-A–PR-D merged and accepted.
