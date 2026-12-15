# Implementation and delivery tasks

## Plan context

The plan builds on the proposal and design assessment in this change. The proposal's reuse recommendation was custom capture on top of the existing `AgentChild`, VM frames, Postgres and the sweep pattern, with no new package.

- **Spec deltas:** `processing-agent-sessions` (added requirements, and the modified "Categorized failures with diagnostic disclosure"), plus modified requirements in `provider-runtime`, `debug-mode`, `ui-design-system`, `agents-overview` and `operations-backup-restore`.
- **Change name:** `capture-agent-raw-output`.
- **Linked BI item:** BI-029.

## Completion and commit ordering

Check off a completed action in the same commit as the work it describes. Review, publication, CI and merge stay unchecked until they actually happen.

## Task map and dependencies

| Task                                                            | Type                         | Prerequisites | Acceptance                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Recorder, redaction and credentials                          | Behavior, pure module        | None          | "Raw provider output is captured per turn", "Raw output is redacted where the CLI runs", "Provider credentials never enter raw output"     |
| 2. Capture in `AgentChild` and both session adapters            | Behavior                     | 1             | Capture and refusal scenarios; "Raw output stays out of logs"                                                                              |
| 3. Storage at settlement, retention, archive exclusion and docs | Behavior, migration, docs    | 2             | "Raw output is stored at settlement and kept 14 days"; "Provider bounded supervision and reap"; "Operations coherent archive"              |
| 4. VM hand-off                                                  | Behavior, wire compatibility | 2 and 3       | "VM turns carry their raw output"; the VM credential scenarios                                                                             |
| 5. Scoped reads                                                 | Behavior, API contract       | 3             | "Raw output reads are scoped"                                                                                                              |
| 6. Raw output button and dialog                                 | Behavior, UI                 | 5             | "Raw output button", "Raw output dialog", modified failure-disclosure, `debug-mode`, `ui-design-system` and `agents-overview` requirements |

Task 5 needs only Task 3, but its PR also waits for Task 4 so the dialog can be shown working with real VM output.

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                                                             | Task/checklist coverage | Why this boundary is sensible                                                                                                                     | Prerequisites and merge order                               | Base, branch and subject                                                                                                                                | Verification and merge gates                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Host session turns capture a bounded record with credentials redacted and return it with their outcome. Nothing is stored yet.                                                                                                                                                        | Tasks 1 and 2           | The capture, redaction and credential handling are the security-sensitive core. They can be reviewed alone, before anything is kept.              | None. First to merge.                                       | Base `main`. Branch `feat/capture-agent-raw-output-capture`. Subject `feat(capture-agent-raw-output): capture redacted raw output per turn`             | Contracts and intake unit tests, typecheck, readability lint and format. Independent exact-head review. Green CI.                                     |
| PR-B   | Records are stored just after host turns settle, in a transaction of their own, swept after 14 days, and left out of archives, behind `RAW_OUTPUT_RETENTION`, which stays off until PR-E. Architecture and docs describe the dormant storage; the main specs are synced only in PR-E. | Task 3                  | The migration, grants, settlement, retention and archive form one storage decision.                                                               | PR-A merged                                                 | Base `main`. Branch `feat/capture-agent-raw-output-storage`. Subject `feat(capture-agent-raw-output): keep raw output for 14 days`                      | As PR-A, plus `pnpm test:intake:pg`. The migration is applied by the documented procedure to a fresh and to an existing dev database.                 |
| PR-C   | VM turns hand their record through every boundary to storage on both routes, and work with older guests and coordinators. Retention stays off, so its manual evidence comes from a labelled test build.                                                                               | Task 4                  | A wire change that must work with mixed versions and needs a runner image rebuild. Kept apart so the compatibility review is focused.             | PR-B merged                                                 | Base `main`. Branch `feat/capture-agent-raw-output-vm`. Subject `feat(capture-agent-raw-output): carry raw output from VM turns`                        | As PR-A, plus `pnpm test:intake:process`. Rebuilt runner image. Stored rows from real Claude and Codex VM turns, searched for credentials, on the PR. |
| PR-D   | Operators can open raw output from any failed session, and from any session page in debug mode. Retention stays off, so a deployed build shows every turn as unavailable until PR-E.                                                                                                  | Tasks 5 and 6           | The reads have one consumer, and reviewing them with the dialog shows the contract in use.                                                        | PR-C merged, so the dialog can be shown with real VM output | Base `main`. Branch `feat/capture-agent-raw-output-dialog`. Subject `feat(capture-agent-raw-output): show raw output from sessions`                     | Intake route and PG tests. Frontend typecheck, lint, tests and build. Demo recording with real VM turns. Independent review. Green CI.                |
| PR-E | #533 and the four retention-on limits are fixed, with retention still off. | Tasks 7.1–7.5 | Split from PR-D on 2026-12-11 (Mitch's decision): the fixes are about as large as the reads and UI, and they are what makes keeping records safe. | PR-D merged | Base `main`. Branch `feat/capture-agent-raw-output-retention`. Subject `fix(capture-agent-raw-output): bound raw output work so it can't delay or crowd out a turn` | Unit, PG and process files for the changed code; independent review; green CI. |
| PR-F | Retention is switched on, after #532 and #534 merge from their own PRs, and the main specs are synced in this PR. | Tasks 7.6–7.7 | Split from PR-E on 2026-12-11 (Mitch's decision), so the reviewed fixes reach `main` first. | PR-E merged; #532 and #534 merged | Base `main`. Subject `feat(capture-agent-raw-output): keep raw output for 14 days` | As PR-B, plus finished and failed Claude and Codex VM turns on the shipped build, with their rows shown in the dialog. Independent review. Green CI. |

## 1. Recorder, redaction and credentials

- PR delivery: PR-A.
- Outcome: a pure `RawOutputRecorder` and the `RawOutputCapture` contract type. The recorder bounds stdout and stderr, and keeps text only for frames it can classify within the walk limits. It decides from the route table whether text may be kept, and withholds the record (collecting no text and reading no files) on any other route.
- Scope and approach:
  - new `intake-server/src/agents/raw-output.ts`, with file reads injected, and its tests;
  - `RawOutputCapture` in contracts, in a sibling `raw-output.ts`, with UTF-8 byte limits and no extra properties allowed.
- Prerequisites: None.
- Acceptance: the capture scenarios (long turn, capture fails); every redaction scenario; "Provider credentials never enter raw output" (refreshed token, unestablished credentials). The canary route scenario is finished in Tasks 3 to 5.
- TDD approach: tests first against an empty recorder. They fail on missing text, totals, placeholders and the `withheld` marker.
- Verification:
  - `pnpm --filter @invimport/contracts test`;
  - the intake unit test for `raw-output.test.ts`;
  - `pnpm typecheck:intake` and `pnpm lint:readability`.
- Risks and decisions: re-serializing JSON lines changes escaping only. The tests pin that key order is kept.

- [x] 1.1 Read the shared and intake-server code guidelines. Collect fixture lines from a real Claude stream-json turn and a Codex app-server turn, with synthetic values in place of every secret. Include every reasoning shape each CLI emits and the stderr each writes on failure. Done with synthetic fixtures checked against local session shapes; see `notes.md`.
- [x] 1.2 RED: add tests for:
  - [x] 1.2.1 head and tail limits, the gap marker and totals, at exact budget edges and with one line over budget;
  - [x] 1.2.2 the stderr tail cut on a UTF-8 boundary; the first half of an opaque canary written to stderr just before a stdout refusal, and just before cancellation, masked by a `[cut]` marker although the stderr cap is never reached; a pattern-only canary (an `sk-ant-oat01-` token seen by neither credential-store read, and a `Bearer` value) split across stderr chunks, redacted whole; an opaque canary that crosses the tail cut, and one that crosses the stderr refusal boundary, leaving only a `[cut]` marker and no part of the canary;
  - [x] 1.2.3 exact-value redaction in plain and JSON-escaped form, including a value split across stderr chunks and a capability used as a nested property name (and two names that would collide, once through exact-value and once through pattern redaction, each giving a size marker); secret-named environment values; API key, `Bearer` and JWT patterns;
  - [x] 1.2.4 base64 placeholders, with a shorter base64 string left alone;
  - [x] 1.2.5 Claude and Codex reasoning placeholders that keep type and ID;
  - [x] 1.2.6 the walk limits (depth 64, 100,000 nodes), and frames that hit them or never parsed kept only as size markers; reasoning shapes with whitespace and escaping variants;
  - [x] 1.2.7 the credential route table: text kept on the Claude VM subscription and host API-key routes; withheld, with no text collected, on Codex VM subscription, host subscription and unknown routes; on the Claude VM route, tokens from the store at start and at finalization redacted, and an `sk-ant-oat01-` token seen by neither read caught by the pattern; a store reader that throws, and one that stalls, at finalization, on a finished and a failed turn (the stalled worker is terminated without being awaited and unref'd again afterwards; the process exits with termination still pending; a late worker error after abandonment is discarded, not unhandled), leaving the outcome unchanged and a record that is fully redacted and marked incomplete;
  - [x] 1.2.8 the home directory prefix;
  - [x] 1.2.9 an exception partway through leaves the record `incomplete` with what was already kept;
  - [x] 1.2.10 reasoning blocks inside tool-result text: transcript lines from a real Claude session and an ordinary file with reasoning-shaped JSON both get placeholders, and plain tool output is kept.
- [x] 1.3 GREEN: implement the recorder and the contract schema.
- [x] 1.4 Refactor so budgets, patterns and limits are named constants in one place. Run the checks.

## 2. Capture in `AgentChild` and the session adapters

- PR delivery: PR-A.
- Outcome: both session adapters return a record with every outcome, including output `AgentChild` refused. Probes and logins capture nothing. Outcomes, limits and timing don't change.
- Scope and approach:
  - `agents/child.ts`: the recorder taps from the design: each accepted line with its parsed frame, each refusal branch with the rest of its chunk, unterminated lines at close, and output after a failure. All guarded;
  - a per-turn `RawOutputSink` that the caller creates and reads after the turn, whatever was thrown. It holds a pending capture: finalization starts only after the adapter's result is latched, and the caller awaits it for at most 500 ms after classifying that result, discarding it on shutdown;
  - `session/session-adapters.ts`: build the recorder from the turn's capability, environment and route, giving the Claude VM route a reader for `claude-store` (withheld routes collect no text and read no files); write the snapshot to the sink once the provider has started;
  - the host runner's `builtInDriver` path, which hands the snapshot to the runner, though it isn't stored until Task 3.
- Prerequisites: Task 1.
- Acceptance: the refusal scenario; capture leaves outcomes unchanged; the adapter-level half of "Raw output stays out of logs" (no line in the server log, diagnostic or error response). Its stored-record half belongs to Task 3.
- TDD approach: a scripted fake CLI covering each refusal branch, a mid-stream failure and stderr, plus adapter tests for a record on success and on each failure path. Both fail until the wiring exists.
- Verification:
  - the intake unit tests for `child`, `session-adapters` and `failure-model`;
  - the existing child tests run with a recorder attached and pass unchanged;
  - typecheck and lint.
- Risks and decisions: the recorder must not keep a reference to the buffers `AgentChild` releases on failure.

- [x] 2.1 Baseline: run the existing `child`, `session-adapters` and `failure-model` tests and record the counts.
- [x] 2.2 RED: add tests for:
  - [x] 2.2.1 success with a record;
  - [x] 2.2.2 the output-limit, frame-limit (inside and after the loop) and 128 KiB stderr refusals under the default limits, and the queued-byte refusal under the tool-session limits with a consumer that leaves frames queued, each with its marker and the rest of its chunk counted as refused; a buffered partial line counted before the buffer is cleared, including on cancellation; a refusal that spans chunks; an unterminated last line marked, with the outcome unchanged; output after a failure counted and not kept; a long turn under the tool-session limits;
  - [x] 2.2.3 a line that is not valid JSON kept only as a size marker; an adapter refusal of a well-formed frame with that frame kept; memory exhaustion;
  - [x] 2.2.4 a recorder that throws, while the outcome stays the same;
  - [x] 2.2.5 a probe `AgentChild` built without a recorder;
  - [x] 2.2.6 a missing executable: Codex gives `agent_process_unavailable` and Claude gives `agent_version_unavailable` from its version probe; neither returns a snapshot;
  - [x] 2.2.6.1 a Claude tool turn sending 512 MiB in valid frames, some with multi-megabyte strings, with capture on: the turn drains within its existing deadline, answers cancellation, and frames past the capture budget are size markers, and a small error frame at the end is still kept with its text; a 1.7 MB image echo near the end becomes a size marker, and a 200 KiB image echo near the end is kept with its other fields and its base64 replaced; a dense-frame stress turn (4 MiB frames of small objects) measuring peak extra heap during capture and close, which stays within a fixed bound because over-budget lines are never parsed and ring entries are owned copies;
  - [x] 2.2.7 an unrecognized frame layout kept only as a fixed size marker, with a canary in its `type` or `method` absent from the snapshot;
  - [x] 2.2.8 Claude `control_response` replies to `initialize` and `mcp_status` kept with their reviewed fields;
  - [x] 2.2.9 the Codex VM `flock` wrapper: a held account lock, a missing Codex executable, and a Codex that exits after writing only stderr each keep their existing outcome and return no snapshot;
  - [x] 2.2.10 a host callback rejection after the CLI has written output, where the original error still wins and the sink holds the snapshot;
  - [x] 2.2.11 a deliberately slow finalizer: past its 500 ms budget the remaining lines become size markers and the record is `incomplete`; a host turn that completes past its capture cutoff sends its unchanged outcome with no record;
  - [x] 2.2.12 a 200 KiB tool-result string packed with candidate JSON fragments: at most 1,000 attempts are made, the byte budget holds, and finalization ends within 500 ms; a 4 MiB string becomes a size marker with no attempt;
  - [x] 2.2.13 ring entries of 1 byte use an allocation of their own length, checked against Node's pool, not just their logical length;
  - [x] 2.2.14 a plain-text transcript excerpt in tool output kept, pinning the documented limit;
  - [x] 2.2.15 worker shutdown during a stalled finalization (a blocked final credential read) on a host turn that failed: the turn settles `failed`, not `interrupted`, with no record.
- [x] 2.3 GREEN: wire the recorder through `AgentChild`, both adapters, the `RawOutputSink` and the host driver result.
- [x] 2.4 Run the full intake unit suite. Confirm no log line or error text changed.

## 3. Storage at settlement, retention, archive exclusion and docs

- PR delivery: PR-B.
- Outcome: settled host turns store one record each, following the design's path table, without ever affecting settlement. Records are swept by the agent worker after 14 days and left out of archives. The specs and architecture describe the kept record.
- Scope and approach:
  - migration `NNNN_agent_session_raw_output.sql`, numbered with the next free number when this PR is written, with the `captured_at` index, and the drizzle schema;
  - grants in `processing/grants.ts`: runner INSERT, `SELECT (attempt_id, turn_count, captured_at)` and DELETE; API SELECT;
  - `retainRawOutput`, called by the runner after settlement commits on a path that stores a record: size checked in the app, then one transaction of its own with an aggregate 2-second deadline, each statement's `statement_timeout` and `lock_timeout` (capped at 1 second) set to the time remaining, holding the parameter-logging `current_setting` check and the insert guarded by the 5,000-row cap and by the session having reached the turn, with `ON CONFLICT DO NOTHING`;
  - retention is switched on by one constant, `RAW_OUTPUT_RETENTION`, which is `false` in PR-B to PR-E (tests switch it on). PR-F sets it to `true` in the same delivery that syncs the main specs, so no deployed build keeps output while the main spec still forbids it;
  - the runner takes the snapshot before any error is replaced, and stores it on the normal settlement path and on the startup-timeout requeue;
  - `startRawOutputSweep` in the agent worker process: no overlapping runs, 20 batches of 500 per run, and an early stop at shutdown;
  - `--exclude-table-data` in `operations/pg-tools.ts`;
  - `agents/ARCHITECTURE.md`, the `AgentChild` comment, and `docs/agent-sessions.md` where it says nothing is kept, describing only what PR-B delivers. The main specs are synced in PR-D, together with switching retention on.
- Prerequisites: Task 2.
- Acceptance: every scenario of "Raw output is stored at settlement and kept 14 days"; "Provider bounded supervision and reap", including the stored-record half of "Raw output stays out of logs", with retention switched on in the test. The read-time expiry belongs to Task 5.
- TDD approach: PG-tier tests for each row of the path table, a refused insert while settlement still commits, grants, sweep cutoff and passes, and the archive leaving out the rows. They fail until the table, the inserts and the sweep exist.
- Verification:
  - `pnpm test:intake:pg`;
  - the migration applied by the documented procedure to fresh and existing dev databases;
  - `pnpm typecheck:intake`, `pnpm lint:readability` and `pnpm lint:markdown`.
- Risks and decisions: confirm that the agent worker process uses the runner role. If it doesn't, choose the least-privileged owner, and record the choice in `notes.md` and the design.

- [x] 3.1 Confirm the agent worker's role, `turn_count` at each settlement path, and the archive dump's arguments.
- [x] 3.2 RED: add PG tests for:
  - [x] 3.2.1 a stored row for each settled state: `finished`, `waiting_input`, `queued` for pending input, `failed`, `interrupted`, `waiting_for_login`, `resume_unavailable` and `cancelled`;
  - [x] 3.2.2 a stored row on a startup-timeout requeue with a snapshot;
  - [x] 3.2.3 no row for a missing executable, a requeue without starting, a retired profile, a pending reap, `interruptSessionState`, a stale settlement whose turn count moved on or whose slot was released; a turn a later claim moved past keeps its record;
  - [x] 3.2.4 one row after a settlement replayed following a fence refusal;
  - [x] 3.2.5 an insert refused for size or content while the outcome, capability revocation and slot release still commit; a forced duplicate-key refusal, under the runner role, of a row holding an inert canary, after which the PostgreSQL server log and the app log hold no part of the canary; a successful insert with `log_statement = all` and `log_min_duration_statement = 0`, logging no canary; capture skipped when either parameter limit is not `0`; the migration has no `CHECK` constraint on the table; a capture table locked by another session, with settlement already committed, the store giving up within its aggregate 2-second deadline and no row, and a slow parameter check leaving the insert only the remaining time; the parameter-logging check cancelled, with the outcome, capability revocation and slot release still committing;
  - [x] 3.2.6 grants, including the runner role unable to read `capture`;
  - [x] 3.2.7 the sweep, run as the real runner role, deleting by age within its budget, clearing a seeded backlog over several runs with a reduced test batch budget, and stopping at shutdown (tested separately from the cap); the 5,000-row cap skipping a row while settlement commits, and a row stored again once the sweep has freed the budget;
  - [x] 3.2.8 a dump and restore leaving the table empty.
- [x] 3.3 GREEN: add the migration, grants, `retainRawOutput`, the runner wiring, the sweep and the dump exclusion.
- [x] 3.4 Update `agents/ARCHITECTURE.md`, the `AgentChild` comment and `docs/agent-sessions.md`. Run the markdown and link checks.
- [x] 3.5 Apply the migration by the documented drain, stop, back up, migrate, regrant and start procedure to a fresh and to an existing dev database. Record the result in the PR description.

## 4. VM hand-off

- PR delivery: PR-C.
- Outcome: VM turns on the tool-worker and direct routes store their record. Each hop re-checks it and drops an invalid one. Mixed versions settle as before. Journal-recovered and disconnected-cancelled turns have no record. The canary credential test proves nothing leaks on the subscription routes.
- Scope and approach: each row of the design's boundary table. If BI-032 (`name-agent-failure-causes`) has already landed its shared VM turn-end codec (`shared-vm/turn-end.ts`), the trailing `{ raw_output }` frame is added to that codec as its own optional frame type instead of at each hop; otherwise BI-032 moves these hops into its codec later. The checks and drops below apply either way:
  - `native-turn.ts` reads its sink in `finally`, after `proxy.close()`, whichever error wins;
  - the tool worker's turn and frames: `worker-turn.ts` (`runToolWorker`, `serveWorkerTurn`) and the codec in `turn-end.ts`, which since BI-032 PR-C replaces `worker-outcome.ts` (`tool-worker.ts` is only the entrypoint);
  - `tool-client.ts` (`isolatedToolTurnAt`);
  - `native-outcome.ts`, with the new `onRawOutput` step;
  - `guest-turn.ts` (`finalFrame`);
  - `coordinator.ts`, which checks the record, emits `raw_output_dropped`, and returns or throws the terminal result at once with a promise of the checked record, which the runner awaits for at most 500 ms after classifying the result;
  - trailer ownership: `isolatedToolTurnAt` and the coordinator hand the socket and its listeners to a bounded trailer reader before returning or throwing, and their `finally` blocks no longer destroy a socket the reader owns; the runner's `turnControl.abort()` doesn't cancel the reader, and worker shutdown cancels only the capture;
  - an end-to-end test where `proxy.close()` rejects after the CLI has written output: the turn keeps its existing outcome and its snapshot reaches settlement;
  - the `io.bench-intake.raw-output-handshake` image label: `1` in the `runner` stage, `0` in `controlled-lifecycle`, and read by `tool-turn.sh`, which treats a missing label as off;
  - a check before sending at the tool worker and the guest: the terminal frame is sent unchanged, and the trailing `{ raw_output }` frame is checked and serialized once, and not sent when it fails or would pass 4 MiB;
  - at each hop, a 500 ms post-terminal wait for the trailing frame: a stall immediately after the terminal frame, with most of the turn's time remaining, settles within 500 ms per hop with the outcome unchanged and no record;
  - an invalid record injected into the trailing frame, dropped by each receiver with the outcome unchanged;
  - at both hops, an oversized length prefix, malformed JSON and a truncated payload in the trailer after a valid terminal frame: the capture is dropped and the stream closed, with no recovery, no `ResearchReapPendingError` and no reap pending;
  - a worker shutdown during each post-terminal wait (guest and coordinator), preserving the original `failed` result rather than `interrupted`;
  - a valid trailer that arrives after the terminal result has reached the runner and after `turnControl.abort()`, still stored;
  - worker shutdown during guest-side finalization, before any trailer wait: the terminal frame is still sent, the dispatch settles with its original result, and there is no record.
- Prerequisites: Tasks 2 and 3.
- Acceptance: every scenario of "VM turns carry their raw output"; "Supported routes, checked with canaries" for the Claude VM subscription route (worker frame and stored row) and the host API-key routes (stored row); "Claude token saved during a turn"; "Routes without fixed credentials" for Codex VM subscription.
- TDD approach: unit tests per boundary, including the capture cutoff carried through the coordinator, guest and tool worker with elapsed time subtracted at each hop, the terminal frame sent and settled before the trailing `raw_output` frame, with a relay that stalls the trailing frame near the deadline leaving the outcome unchanged and the turn without a record; envelope negotiation through `capabilities.raw_output` (or the flat `raw_output` alias if BI-034 has not landed; an old guest gets the exact legacy packet, and both its disconnect recovery and its cancellation reap proof still work), launcher tests through `tool-turn.sh`: both endpoints launched by the inspected image ID even when the tag is moved after inspection; an image labelled `1`, one with no label, and `controlled-lifecycle` (the last two must run the legacy sequence, and a label forced to `1` on `controlled-lifecycle` must fail qualification rather than hang), the tool-worker handshake only under `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=1` with both mismatch directions (new supervisor with old worker, old supervisor with new worker) completing the turn on the legacy sequence with no record, and `vm-lifecycle-worker.mjs` kept on the legacy path, the cutoff stamped after a deliberately delayed `recordChild` and outside the hashed command, a delay longer than the 2-second reserve on each hop dropping capture without changing settlement, a direct-route guest with a stalled final credential read that still exits and leaves its relay lane reusable, a journal-recovered turn (no cutoff, no record), a VM turn whose cutoff passes during finalization and one from an older coordinator with no cutoff (each sending its unchanged outcome with no record), a well-formed text-bearing record from a Codex subscription worker dropped at both receivers with the outcome unchanged, a proxy error after the CLI, a `proxy.close()` rejection in `finally` after the CLI has written output (its error still wins and the sink keeps the snapshot), and `resume_unavailable`, mixed-version frames in both directions, the drop cases inside a valid frame, and the check before sending (an invalid record or an oversized frame is sent without the record, with the outcome unchanged). Process-tier tests for each route ending in a stored row, plus the canary test: a fake CLI prints inert canary credentials, and on VM routes the actual guest-local capability it was given, in recognized stdout frames and on stderr, on the Claude VM subscription and host API-key routes, and the worker frames and stored rows are searched for them, with the other text kept. A Claude VM tool turn during which two new canary tokens are saved to `claude-store` keeps none of the three tokens. A Codex VM subscription turn with an opaque canary in its account file stores a withheld record. All fail until the snapshot is handed through.
- Verification:
  - the intake unit tests for the files above;
  - `pnpm test:intake:process`, after building the decoder and probe images;
  - typecheck and lint;
  - a rebuilt runner image.
- Risks and decisions: none beyond the design's stated exclusions.

- [x] 4.1 Baseline: run the current tests for the files above.
- [x] 4.2 RED: add the boundary, mixed-version, process-tier and canary tests.
- [x] 4.3 GREEN: hand the snapshot through every boundary and check it at each receiver.
- [x] 4.4 Rebuild the runner image. On an isolated dev build with `RAW_OUTPUT_RETENTION` overridden on, run ordinary finished and failed Claude and Codex VM turns that print no credentials. Search the stored rows for the guest-local capability those turns used, expecting no match; this is a smoke test, the canary test is the proof. Put the outcome on the PR, labelled as a test build with the override.

## 5. Scoped reads

- PR delivery: PR-D.
- Outcome: the list and turn reads return known turns within the failure read's scope, with one unavailable state, a read-time expiry and 404 for unknown turns.
- Scope and approach:
  - `RawOutputTurnList` (with `failure_turn`) and `RawOutputTurn` in contracts;
  - read functions beside `readSessionFailure`, covering turns `1..turn_count`;
  - routes in `agents/routes.ts` with argument pattern checks.
- Prerequisites: Task 3.
- Acceptance: every scenario of "Raw output reads are scoped", including "Expired before the sweep"; the read side of "Supported routes, checked with canaries".
- TDD approach: route and PG tests first:
  - a list without text, newest first, at most 50, whose query selects `meta` but never `capture` (asserted on the SQL) and which still lists a turn whose `capture` is malformed;
  - turn text;
  - an unavailable turn, a legacy attempt, and a 15-day-old row the sweep hasn't reached;
  - turn 0 and turns past `turn_count` returning 404;
  - another actor's or target's attempt returning 404;
  - malformed arguments returning 400.
- Verification: the intake route tests, `pnpm test:intake:pg`, contracts tests, typecheck.
- Risks and decisions: None.

- [x] 5.1 RED: add the contract, route and PG read tests.
- [x] 5.2 GREEN: add the contract types, read functions and routes.
- [x] 5.3 Check that the API role's grants are enough and that no write path is reachable from the routes.

## 6. Raw output button and dialog

- PR delivery: PR-D.
- Outcome: every failed attempt offers Raw output on its rows, drawer, page header and earlier-attempt divider, whatever the debug mode and without expanding Failure details. Every session page offers it in debug mode. The dialog picks a sensible default turn, loads text per turn and keeps nothing after it closes.
- Scope and approach:
  - new `RawOutputButton.tsx` and `RawOutputDialog.tsx` in `frontend/src/components/agents/`, on the shared `Dialog`;
  - client methods and queries following the `client.failure` pattern, with no persistence or cache after the dialog closes;
  - buttons placed in `AgentSessionCell`, `SessionRowItem`, `SessionPanel`, `SessionPageHeader` and `AttemptDivider`, each bound to its attempt's ID.
- Prerequisites: Task 5.
- Acceptance:
  - every scenario of "Raw output button" and "Raw output dialog";
  - the modified "Failed session with debug mode off" scenarios in `processing-agent-sessions` and `debug-mode`;
  - "Raw output opened from a failed session";
  - "Failed row recovery".
- TDD approach: component tests first, for:
  - the button on collapsed rows, on an earlier failed attempt after Start fresh, and when the details read fails;
  - the default turn: while the failed turn is current, `failure_turn` selects it even without a record; after a further turn, `failure_turn` is absent and the newest turn is selected; a route test that `failure_turn` comes only from a diagnostic for the current turn; a session with no turns, and an attempt with 51 turns;
  - the download canary: a stored record built from the canary fixture downloads with its other text kept and no canary;
  - "Provider message text in raw output": a controlled Claude VM turn emitting the `rate_limit` assistant frame and then a failing `result`, with Show details showing `rate_limit` and never the message, and Raw output showing the message with the canary replaced;
  - visibility across failed, finished and running sessions with debug mode on and off;
  - turning debug mode off with the dialog open;
  - no request until a turn is shown;
  - Copy and Download;
  - the notes for omitted, redacted and withheld output, and the unavailable state;
  - closing with no effect on the session.
- Verification: `pnpm --filter @invimport/frontend typecheck`, `pnpm lint:frontend`, scoped `pnpm test:frontend` runs while working and a full one before review, and `pnpm build`. A demo recording made with `demo-record` using real VM turns, attached to the PR.
- Risks and decisions: 256 KiB in one `<pre>` should render without virtualization. Check it with the largest fixture and record the result.

- [x] 6.1 Read the frontend code guidelines, and check the dialog and button patterns in `components/ui`.
- [x] 6.2 RED: add the component tests above.
- [x] 6.3 GREEN: build the button, dialog and client methods, and place the button.
- [x] 6.4 Check light and dark themes, keyboard focus and escape, and how long the largest fixture takes to render.
- [x] 6.5 Record the demo and attach it to the PR with screenshots of the row, drawer, page header and earlier-attempt entry points.

## 7. Retention on

- PR delivery: PR-E, tasks 7.1–7.5 (split from PR-D on 2026-12-11, Mitch's decision, so PR-D shipped the reads and UI with retention still off), and PR-F, tasks 7.6–7.7 (split from PR-E on 2026-12-11, Mitch's decision).
- Outcome: retention is switched on only once capture work, raw output's connection and its events meet the stated bounds in `design.md` ("Turning retention on safely (PR-E)"), with the remaining windows named under its accepted limits. PR-F switches it on and syncs the main specs.
- Scope and approach: `design.md`, "Turning retention on safely (PR-E)".
- Prerequisites: PR-D merged (#572). #532 and #534 merged, from their own PRs.
- Acceptance: the change's delta specs, all synced into the main specs.
- TDD approach: each subtask's tests come first, as listed.
- Verification: intake unit, PG and process files for the changed code; `pnpm test:intake:pg` and the process tier in CI; real finished and failed Claude and Codex VM turns on the merged build, checked in the dialog.
- Risks and decisions: none open; Mitch decided both design choices on 2026-12-11.

- [x] 7.1 #533 and the units. RED:
  - the adapter's real result-and-drain path with a success frame just before the deadline, with capture active at that moment (asserted) and with capture off: both settle the success;
  - the recorder parses no frame before settlement (a counting stub);
  - no bytes are kept after the cutoff;
  - every capture unit is within its kind's cap, and units from two recorders finalizing at once run one per event-loop turn (the queue's order is observed);
  - a token split across stderr lines after `Bearer`, and across input chunks, is still replaced;
  - a head budget edge case: a large frame that becomes a short marker, followed by small lines;
  - the existing fixtures' record text is unchanged, or each change is explained.

  GREEN: the raw head, the cutoff stop, the worker-wide capture queue, and removing `liveWalkBytes` and the head rescan. Measure each unit kind's largest time on the dev machine and record it.

- [x] 7.2 The startup budget. First list every pool and client the worker opens, with its maximum (turn pool, writer pool, DBOS, scheduler client, raw output), and where DBOS recovery runs. RED, against real PostgreSQL with non-superuser logins:
  - with the role, database or server one short of raw output's connection, raw output stays off and is logged, and turns, including DBOS recovery and a writer-backed tool call, run;
  - with room, every other connection is open and held before raw output's opens, and raw output's opens before the claim loop starts.

  GREEN: the startup order, the pools kept open, and the check.

- [x] 7.3 Losing the raw output connection ends raw output for the process. RED: for a store cut, a sweep error and an idle disconnect, a sweep already queued fails without dialing, nothing later attempts a connection (attempts counted, refused ones included, while the old backend is still present), and `raw_output_disabled` is logged once. GREEN: the single client and its queue, replacing the raw output pool.
- [x] 7.4 The coordinator waits for settlement. RED: with the settlement commit held, a trailer that has arrived is not parsed until the commit; after a refused or failed settlement, or at shutdown, the socket is closed and the record dropped. GREEN: the hand-off waits on the runner's settlement, within the cutoff. Also, the guest and tool worker take their record only after their terminal send.
- [x] 7.5 The event sink. RED: unit tests for the order, the 64-event bound, the dropped count and dropping on shutdown, with an `fs.write` stand-in held in flight; and a process test with stderr blocked, where a turn's own file I/O still completes. GREEN: the sink, used by every raw output event.
- Round-4 requirements (Mitch, 2026-12-11: folded in, then built; code review checks them against the code):
  - **Guest trailer timing (7.4):** the guest's source for the tool worker's trailer stays lazy until the guest's own terminal send has completed. A test holds the guest's journal write or terminal send while the worker's trailer is already readable.
  - **SDK pools (7.2):** DBOS's system database and the scheduler client get pools the worker owns, prewarmed and with no idle eviction, like the app pools. Dispatch is checked after a quiet launch and after the old idle-eviction interval.
  - **A cut backend (7.3):** a cut sends at most one protocol cancel, which opens a socket but no session; the test tells it apart from a replacement login. Raw output's backend can keep its slot after a cut until PostgreSQL ends it; this window goes under accepted limits, together with the store's own `statement_timeout`, which bounds it. Tested with the cancel not delivered and the old backend still present.
  - **Stderr's redaction input (7.1):** the unit is the accepted stderr, up to its 128 KiB input cap, measured. A fixture puts a match across the retained-tail boundary.
  - **Live copy bound (7.1):** stated per completed line: at most one copy of the line, up to the line cap, plus constant work per ring eviction. Tested with a fragmented maximum-size line closed by a one-byte newline, with a full ring.
  - **Serialization (7.1):** the record's serialized size is bounded before the bytes are produced (worst-case escaping counted), and node-postgres's own encode of the bound text is listed as a unit. Tested at the boundaries with worst-case escaping.
  - **Per-turn admission (7.2, 7.3):** one decision before driver entry says whether the turn captures. Turns already past it at startup (DBOS recovery) have no record. After raw output stops, later turns install no tap and ask no VM peer for a trailer.
  - **The #533 regression (7.1):** a test-only cutoff and deadline relationship, on a controlled clock, so capture is active at the near-deadline success. A separate test checks that production timing stops capture at its configured cutoff.

- [x] 7.6 (PR-F) Switch `RAW_OUTPUT_RETENTION` to `true`, check the delta specs against this plan's bounds and accepted limits (amended for round 3), sync this change's deltas into the main specs (`openspec-sync-specs`), and run `pnpm openspec:overlap --change capture-agent-raw-output`. Update `agents/ARCHITECTURE.md` and `docs/agent-sessions.md` where they say retention is off.
- [ ] 7.7 (PR-F) After merge, on the merged build: finished and failed Claude and Codex VM turns, each row checked in the dialog. A row that keeps text (Claude VM subscription, or an API key) is searched for the guest-local capability; a Codex subscription row is checked to be withheld, with totals and no text. Also run the "Provider message text in raw output" scenario end to end, moved here from PR-D.

## Delivery evidence and lifecycle follow-up

For each bundle, record the reviewed commit, check results and merge state only once they exist.

- [ ] PR-A reviewed independently at its exact head, CI green, merged.
- [x] PR-B reviewed independently at its exact head, CI green, migration evidence attached, merged.
- [x] PR-C reviewed independently at its exact head, CI green, VM and credential evidence attached, merged (#547).
- [x] PR-D reviewed independently at its exact head, CI green, demo attached, merged (#572).
- [x] PR-E reviewed independently at its exact head, CI green, merged with tasks 7.1–7.5 and retention still off (#629).
- [ ] PR-F reviewed independently at its exact head, CI green, merged with task 7.6, which turns retention on; task 7.7's real VM turns follow on the merged build.
- [ ] BI-029 moved to Done in `docs/PLANNED_FUNCTIONALITY.md` once all six have merged with their acceptance evidence and task 7.7 is done.
- [x] `pnpm openspec:overlap --change capture-agent-raw-output` passes before the specs are synced or the change is archived.
- [ ] Once the delivered work has merged, archive the change and push that commit.

Keep the following removal rules in every change. Do not drop them when rewriting the plan. Do not make this removal a checkbox. An unchecked box blocks the archive, and the removal happens only after the archive pull request has merged.

Do this only after the sync-and-archive pull request has merged into `main`. Do not remove these checkouts before that merge. Leave remote branches in place; the archive pull request keeps its remote branch. The change is fully archived only once these removals are done.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it.

Keep `notes.md` current with departures, surprises and open items as they happen. Evidence goes on the PRs, not in this directory.
