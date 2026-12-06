# Implementation and delivery tasks

## Plan context

The plan builds on the proposal and design assessment in this change. The proposal's reuse recommendation was custom capture on top of the existing `AgentChild`, VM frames, Postgres and the sweep pattern, with no new package.

- **Spec deltas:** `processing-agent-sessions` (added requirements), plus modified requirements in `provider-runtime`, `debug-mode` and `ui-design-system`.
- **Change name:** `capture-agent-raw-output`.
- **Linked BI item:** BI-029.

## Completion and commit ordering

Check off a completed action in the same commit as the work it describes. Review, publication, CI and merge stay unchecked until they actually happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Recorder and redaction | Behavior, pure module | None | "Raw provider output is captured per turn", "Raw output is redacted where the CLI runs" |
| 2. Capture in `AgentChild` and both session adapters | Behavior | 1 | Capture scenarios; "Raw output stays out of logs" |
| 3. Storage at settlement, retention sweep, architecture and docs | Behavior, migration, docs | 2 | "Raw output is retained for 14 days"; "Provider bounded supervision and reap" |
| 4. VM transport | Behavior, wire compatibility | 2 and 3 | "VM turns carry their raw output" |
| 5. Scoped reads | Behavior, API contract | 3 | "Raw output reads are scoped" |
| 6. Raw output dialog and buttons | Behavior, UI | 5 | "Raw output button", "Raw output dialog", modified `debug-mode` and `ui-design-system` requirements |

Tasks 4 and 5 are independent of each other once Task 3 has merged.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Host session turns capture a redacted, bounded record of the CLI's output and return it with their outcome. Nothing is stored yet. | Tasks 1 and 2 | The capture and its redaction are the security-sensitive core. They can be reviewed alone, before any of it is kept. | None. First to merge. | Base `interactive-app`. Branch `feat/capture-agent-raw-output-capture`. Subject `feat(capture-agent-raw-output): capture redacted raw output per turn` | Contracts and intake unit tests, typecheck, readability lint and format. Independent exact-head review. Green CI. |
| PR-B | Records are stored when a turn settles and swept after 14 days. The specs' "no retained raw output" rule and the agents architecture document change with the code. | Task 3 | The migration, grants, settlement and retention are one storage decision, and the documents change exactly when output starts being kept. | PR-A merged | Base `interactive-app`. Branch `feat/capture-agent-raw-output-storage`. Subject `feat(capture-agent-raw-output): keep raw output for 14 days` | As PR-A, plus `pnpm test:intake:pg` and the migration applied to a fresh and an existing dev database. |
| PR-C | VM turns carry their record through the worker, guest and coordinator, and are re-checked at each hop. | Task 4 | A wire change that must work with mixed versions and needs a runner image rebuild. Kept apart so the compatibility review is focused. | PR-B merged | Base `interactive-app`. Branch `feat/capture-agent-raw-output-vm`. Subject `feat(capture-agent-raw-output): carry raw output from VM turns` | As PR-A, plus `pnpm test:intake:process`. Rebuilt runner image on the dev VM, with a recorded VM turn on the PR. |
| PR-D | Operators can open raw output from a failed session, and from any session in debug mode. | Tasks 5 and 6 | The reads have one consumer, and reviewing them with the dialog shows the contract in use. | PR-B merged. Can merge before or after PR-C. | Base `interactive-app`. Branch `feat/capture-agent-raw-output-dialog`. Subject `feat(capture-agent-raw-output): show raw output from sessions` | Intake route tests, frontend typecheck, lint, tests and build. Demo recording on the PR. Independent review. Green CI. |

## 1. Recorder and redaction

- PR delivery: PR-A.
- Outcome: a pure `RawOutputRecorder`, plus the `RawOutputCapture` contract type, that bounds stdout and stderr and redacts each line as the design describes.
- Scope and approach: new `intake-server/src/agents/raw-output.ts` and its tests; `RawOutputCapture` in `contracts/src/session-failures.ts`, or a sibling `raw-output.ts` if that keeps the file readable. No I/O and no `AgentChild` changes.
- Prerequisites: None.
- Acceptance: "Raw provider output is captured per turn" (long turn and capture-fails scenarios); "Raw output is redacted where the CLI runs" (all scenarios).
- TDD approach: write the tests first against an empty recorder. They fail on missing text, totals and placeholders.
- Verification: `pnpm --filter @invimport/contracts test`, the intake unit test for `raw-output.test.ts`, `pnpm typecheck:intake`, `pnpm lint:readability`.
- Risks and decisions: re-serializing JSON lines changes escaping only. The tests pin that the key order is kept.

- [ ] 1.1 Read the shared code guidelines and the intake-server guidelines. Collect fixture lines from a real Claude stream-json turn (init, assistant text, `thinking`, tool use, image tool result, result) and a Codex app-server turn (reasoning item, agent message, turn completed). Strip any real secrets before committing them.
- [ ] 1.2 RED: add tests for:
  - [ ] 1.2.1 head and tail limits, the gap marker and totals, at exact budget edges and with a single line over the budget;
  - [ ] 1.2.2 a 64 KiB stderr tail cut on a UTF-8 boundary;
  - [ ] 1.2.3 capability, secret-named environment values (8+ characters), API key, `Bearer` and JWT redaction, including a value split across two stderr chunks;
  - [ ] 1.2.4 base64 strings of 2 KiB or more, with their sizes, and a shorter base64 string left as it is;
  - [ ] 1.2.5 Claude `thinking`/`redacted_thinking` and Codex reasoning placeholders that keep type and ID;
  - [ ] 1.2.6 the home directory prefix replaced with `~`;
  - [ ] 1.2.7 an exception partway through leaves the record `incomplete` with what was already kept.
- [ ] 1.3 GREEN: implement the recorder and the contract schema, with text length limits and no extra properties allowed.
- [ ] 1.4 Refactor to keep budgets and patterns as named constants in one place. Run the checks.

## 2. Capture in `AgentChild` and the session adapters

- PR delivery: PR-A.
- Outcome: both session adapters return a record with every turn outcome. Probes and logins capture nothing. Outcomes, limits and timing don't change.
- Scope and approach:
  - `agents/child.ts`: an optional recorder. Lines go to it before the limit checks. Markers cover over-limit lines and output after a failure. Stderr chunks go to it. Every call is guarded.
  - `session/session-adapters.ts` (Claude at ~:189, Codex at ~:420): build the recorder with the turn's capability and environment, return its snapshot on success, and attach it as `rawOutput` on `NativeSessionError`.
  - `failure-model.ts`: the error option.
- Prerequisites: Task 1.
- Acceptance: capture scenarios; "Raw output stays out of logs" (no log or error text changes).
- TDD approach: `AgentChild` tests with a scripted fake CLI that prints over-limit lines, fails partway through and writes stderr. Adapter tests asserting a record on success and on each failure path. Both fail until the wiring exists.
- Verification: the intake unit tests for `child`, `session-adapters` and `failure-model`. The existing child tests also run with a recorder attached and pass unchanged. Typecheck, lint.
- Risks and decisions: the recorder must not hold the large buffers `AgentChild` releases on failure. It keeps only its own bounded text.

- [ ] 2.1 Baseline: run the existing `child`, `session-adapters` and `failure-model` tests and record the counts.
- [ ] 2.2 RED: add fake-CLI and adapter tests for:
  - [ ] 2.2.1 success with a record;
  - [ ] 2.2.2 `agent_protocol_invalid`, `agent_frame_capacity`, `agent_output_capacity` and memory exhaustion, each with its record and its markers;
  - [ ] 2.2.3 a recorder that throws, while the outcome stays the same;
  - [ ] 2.2.4 a probe `AgentChild` built with no recorder, which captures nothing.
- [ ] 2.3 GREEN: wire the recorder through `AgentChild`, both adapters and `NativeSessionError`.
- [ ] 2.4 Run the full intake unit suite and the existing child tests with a recorder attached, to show capture changes no outcome.

## 3. Storage at settlement, retention sweep, architecture and docs

- PR delivery: PR-B.
- Outcome: every settled host turn stores one record, records older than 14 days are deleted, and the specs and architecture describe the retained record.
- Scope and approach:
  - migration `0065_agent_session_raw_output.sql` and the drizzle schema;
  - grants in `processing/grants.ts` (runner INSERT and DELETE, API SELECT);
  - an insert helper beside `retainSessionFailure`, called in the same transaction at each settlement site in `session-runner.ts` (the four failure sites and the success path) with `ON CONFLICT DO NOTHING`;
  - `startRawOutputSweep`, started beside the match sweep in `main.ts`;
  - `agents/ARCHITECTURE.md` (the retained-output paragraph and the failure-diagnostics section) and the `AgentChild` class comment.
- Prerequisites: Task 2.
- Acceptance: "Raw output is retained for 14 days" (both scenarios); "Provider bounded supervision and reap" (outcome mapping, raw output kept out of logs).
- TDD approach: PG-tier tests for one row per settlement path, a retried settlement keeping one row, and the sweep deleting only old rows. They fail until the table and inserts exist.
- Verification: `pnpm test:intake:pg`, migration on fresh and existing dev databases, `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:markdown`.
- Risks and decisions: confirm where a turn's settlement time and `turn_count` come from, because the list read needs them for `expired` versus `not_captured`. If the existing columns can't answer that, record the choice in `notes.md` and the design.

- [ ] 3.1 Confirm the `turn_count` meaning at each settlement site, and where a turn's settlement time comes from.
- [ ] 3.2 RED: add the PG tests for:
  - [ ] 3.2.1 each settlement path (done, failed, interrupted, waiting for login) storing one row;
  - [ ] 3.2.2 a retried settlement keeping one row;
  - [ ] 3.2.3 the runner role able to insert and delete, and the API role only able to select;
  - [ ] 3.2.4 the sweep deleting a 15-day-old row and keeping a 2-day-old one.
- [ ] 3.3 GREEN: add the migration, grants, insert helper, settlement calls and sweep.
- [ ] 3.4 Update `agents/ARCHITECTURE.md`, the `AgentChild` comment and `docs/agent-sessions.md`, if it states that nothing is kept. Run the markdown and link checks.
- [ ] 3.5 Apply the migration to a fresh dev database and to an existing one. Record the result in the PR description.

## 4. VM transport

- PR delivery: PR-C.
- Outcome: VM tool turns store their record. Each hop re-checks it and drops an invalid one without changing the outcome. Mixed versions settle as before.
- Scope and approach:
  - `shared-vm/tool-worker.ts` done frame and `worker-outcome.ts` (`workerFailure`, `workerOutcomeError`);
  - the supervisor's relay;
  - `guest-turn.ts` (`finalFrame`, done frame);
  - `coordinator.ts`: re-check with the contract schema, attach to the result or error, and emit a `raw_output_dropped` fixed event on rejection.
- Prerequisites: Tasks 2 and 3.
- Acceptance: "VM turns carry their raw output" (failed VM turn, oversized or malformed record, older guest).
- TDD approach: frame unit tests for a valid record kept at each hop, an oversized one and one with an unknown field dropped, and a frame without the field. A process-tier test for a fake guest turn ending with a stored row. All fail until the field is carried.
- Verification: the intake unit tests for `worker-outcome`, `guest-turn` and `coordinator`; `pnpm test:intake:process`; typecheck; lint. Build the decoder and probe images before the process tier. Rebuild the runner image, and record one real Claude VM turn on the PR.
- Risks and decisions: the journal replay path keeps no record, by design.

- [ ] 4.1 Baseline: run the current `worker-outcome`, `guest-turn` and `coordinator` tests.
- [ ] 4.2 RED: add the hop tests and the process-tier test.
- [ ] 4.3 GREEN: carry and re-check `raw_output` at each hop.
- [ ] 4.4 Rebuild the runner image. Run one finished and one failed Claude VM turn and one Codex VM turn on the dev VM. Search the stored rows for each turn's capability value and expect no match. Put the outcome on the PR.

## 5. Scoped reads

- PR delivery: PR-D.
- Outcome: the list and turn reads return records within the failure read's scope, and 404 outside it.
- Scope and approach:
  - `RawOutputTurnList` and `RawOutputTurn` in contracts;
  - read functions beside `readSessionFailure`;
  - routes in `agents/routes.ts` with ID and turn pattern checks.
- Prerequisites: Task 3.
- Acceptance: "Raw output reads are scoped" (both scenarios); the `expired` versus `not_captured` availability from the retention requirement.
- TDD approach: route tests first: list without text, newest first; turn text; another actor's or target's attempt returns 404; malformed IDs return 400; a missing row reads as `expired` or `not_captured` by age.
- Verification: the intake route tests, `pnpm test:intake:pg` for the read queries, contracts tests, typecheck.
- Risks and decisions: None.

- [ ] 5.1 RED: add the contract and route tests.
- [ ] 5.2 GREEN: add the contract types, read functions and routes.
- [ ] 5.3 Check that the API role's grants are enough and that no write path is reachable from the routes.

## 6. Raw output dialog and buttons

- PR delivery: PR-D.
- Outcome: a failed session offers Raw output whatever the debug mode, and the session page's debug block offers it for any session with turns. The dialog loads each turn's text when that turn is selected, and has Copy, Download, notes and empty states.
- Scope and approach:
  - new `frontend/src/components/agents/RawOutputDialog.tsx` on the shared `Dialog`;
  - API client methods and query hooks following the `client.failure` pattern;
  - a button in `SessionFailureDetails.tsx`, which covers the Agents page rows, the session drawer and the Processing rows;
  - a button in `SessionPageHeader.tsx`'s debug block.
- Prerequisites: Task 5.
- Acceptance: "Raw output button" (failed with debug off, running with debug off); "Raw output dialog" (finished session in debug mode, output no longer kept); modified `debug-mode` "Failed session with debug mode off"; modified `ui-design-system` "Raw output opened from a failed session".
- TDD approach: component tests first, for:
  - button visibility across failed, finished and running sessions with debug mode off and on;
  - no request until a turn is shown;
  - copy and download;
  - notes for omitted and redacted values;
  - `expired` and `not_captured` states;
  - closing without side effects.
- Verification: `pnpm --filter @invimport/frontend typecheck`, `pnpm lint:frontend`, `pnpm test:frontend` (scoped runs while working), `pnpm build`. A demo recording made with `demo-record`, attached to the PR.
- Risks and decisions: 256 KiB in one `<pre>` should render without virtualization. Check it on the largest fixture and record the result.

- [ ] 6.1 Read the frontend code guidelines, and check the dialog and button patterns in `components/ui`.
- [ ] 6.2 RED: add the component tests listed above.
- [ ] 6.3 GREEN: build the dialog, client methods and both buttons.
- [ ] 6.4 Check light and dark themes, keyboard focus and escape handling, and the largest fixture's rendering time.
- [ ] 6.5 Record the demo and attach it to the PR with screenshots of both entry points.

## Delivery evidence and lifecycle follow-up

For each bundle, record the reviewed commit, check results and merge state only once they exist.

- [ ] PR-A reviewed independently at its exact head, CI green, merged.
- [ ] PR-B reviewed independently at its exact head, CI green, merged.
- [ ] PR-C reviewed independently at its exact head, CI green, runner image evidence attached, merged.
- [ ] PR-D reviewed independently at its exact head, CI green, demo attached, merged.
- [ ] BI-029 moved to Done in `docs/PLANNED_FUNCTIONALITY.md` once all four have merged with their acceptance evidence.
- [ ] `pnpm openspec:overlap --change capture-agent-raw-output` passes before the specs are synced or the change is archived.

Keep `notes.md` current with departures, surprises and open items as they happen. Evidence goes on the PRs, not in this directory.
