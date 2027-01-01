# Implementation notes

The plan merged on `main` (#1087). All nine delivery bundles (PR-A through PR-I) have merged; archived in PR-Z.

## Changes to the plan

- **2026-12-19T19:08+11:00, task 1 (PR-A):** Both measured per-case costs turned out to live in production code rather than test support (`startSessionToolServer` and `readContinuations`/`startFreshEligibility`). Per design D8, the two small behavior-preserving production fixes (`startSessionToolServer`'s `preClose` socket cleanup and `readGates` skipping unread wake/idle checks plus reusing group delivery lookups) land in PR-A with regressions, and the remaining `startFreshEligibility` brief-sealing and per-view `readGates` SQL cost is filed as #1097.
- **2026-12-24T01:21+11:00, task 3 (PR-C):** Switching `pairedCertificates` to committed fixtures also removed the last process from additional functional files not named in `tasks.md`'s initial sweep (`shared-vm-terminal`, `shared-vm-deliveries`, `shared-vm-claude-catalog`, `shared-vm-tool-images`, `shared-vm-raw-output`, `turns/guest-turn.claim`, and 5 of 6 cases in `credential-process`; `shared-vm-synthetic-failure.functional.test.ts` was deleted on `origin/main` in `2eedee814`). All moved so `intake-guard.mjs` stays green. Non-DB, non-app files moved to `unit` (`.test.ts`) as required by `test-placement` (`pg-without-db`), with the 10 real-wait files added to `tooling/test-budgets/allow.json` under #643 until task 7 (PR-G) shortens their waits. Two small macOS `intake-guard.mjs` incompatibilities were resolved: `mcp-proxy.ts` and `model-catalog.test.ts` now pass `join(tmpdir(), ...)` instead of hardcoded `'/tmp/...'` (unchanged on Linux/containers where `tmpdir() === '/tmp'`), and `shared-vm-turn-end.test.ts` asserts `assert.isFalse(worker.proxy.listening)` after proxy close (matching `decoder-dispatcher.test.ts:196`) because `intake-guard.mjs` forbids unit tests from connecting to a closed port.
- **2026-12-30, BI-011 PR-K:** `effects-cutover.functional` and `effects-activation.functional` are deleted with the code they tested, so their cases need no move. `manual-runner.functional` and `executor-dbos.functional` remain the proof of the physical child.

## Unexpected challenges

- **2026-12-19T17:15+11:00, task 1:** The suspected cause of the \~4.5 s per turn-running case was `DROP DATABASE` waiting up to 5 s for a lingering session. Timing the drop in `operator-retirement.integration` showed 5–40 ms, so that cause is ruled out. The measured costs are instead the session tool server's `close()` (0.6–2.6 s per case) and `GET /batches/:id/processing` (0.7–1.2 s on every call for a one-lot batch). Template formation (6.8–7.1 s) is paid once per process and option key, as designed.
- **2026-12-19T17:15+11:00, task 1:** Calling `scripts/run-test-files.cjs` directly on an integration file fails at Vitest startup with `code.charCodeAt is not a function`, which hides the real error (missing test database settings). Run single PG files through `pnpm db:intake test:files <file>`, which supplies them.

## Decisions made during implementation

- **2026-12-19T19:08+11:00, task 1 (PR-A):** Chose destroying zero-request, zero-byte sockets in `startSessionToolServer`'s Fastify `preClose` hook over wiring custom undici dispatchers into every `StreamableHTTPClientTransport` caller. Closing at the server needs no new dependency, protects every test and production caller (including worker shutdown), and preserves graceful drain for sockets with received bytes or in-flight requests.
- **2026-12-19T19:08+11:00, task 1 (PR-A):** Fixed the redundant `readGates` SQL in `continuation.service.ts` and `lot-delivery.service.ts` (skipping unread `resumeOwed` on queued actions and unread `resumeWithdrawn` on idle/blocked actions, and reusing `memberWork`/`deliveryLineages` within the read transaction) because the fix is small, behavior-preserving, and covered by `read.query-counts.integration` and `session-continuation*.integration`. Left `startFreshEligibility`'s per-job `prepareSessionAttempt`/`assembleBrief` sealing and remaining per-view `readGates` batching to #1097 because changing them is larger production optimization work.

## Plan review

### Round 1 (GPT-6.2 Sol via Codex, plan commit `8c8cf678`)

Bar: a claim the code or rules contradict; a task that would remove the last seam test, leave a process flow without a functional test, break the guard or obligations check; an inconsistency that would mislead implementation; a planning-guide violation.

Six blocking findings, all accepted and fixed:

1. Send-gate's event pairs left CI with no Deep run. Send-gate joins the Deep matrix (D7, task 8.2).
2. D7 let a Deep count drop below the approved floor on timeout. A slow job is now split or given a longer timeout; a lower count needs a new decision.
3. Task 4 moved the child cases the flow table said stayed. The table now names the one child case `stage-preparation.functional` and `record-effects.functional` each keep, and `manual.functional`'s two dispatch cases are no longer moved.
4. The design said Deep failures open issues; `deep.yml:5` says they open nothing. Task 8 adds a step that records failures on a tracking issue, triaged into known issues by the usual rules (a workflow can't set a known issue's type and Priority).
5. `stop-report` has three process cases, not two. All three are kept.
6. "Every case runs once" conflicted with removing duplicates. The rule now accepts a documented removal naming the kept case that proves the same assertion.

Impact check before round 2: searched the change for `manual.functional`, `dispatch cases`, `known-issue`, `opens nothing`, `nightly`, `two process`, `stop-report` and `runs once`. Every match now agrees with the fixes; task 2's test approach was the one sibling that still said "runs once" and was aligned. The tracking-issue step is new scope, recorded as an assumption in the proposal.

### Round 2 (GPT-6.2 Sol via Codex, plan commit `d7874123`)

Four blocking findings, all accepted and fixed:

1. `stop-report` has five process cases, not three: the two owner-election cases start a stale listener through `staleLauncher()`. All five are kept. Round 1's count came from reading test names, not their bodies.
2. Design's verification strategy still said every case runs once. It now has the same documented-removal exception as tasks.md.
3. The core-flow table missed `live-updates`, `agents-overview`, `processing-match` and `processing-stages`. Rows added.
4. The Deep failure step could not report a timed-out job, and the workflow has only `contents: read`. It is now a downstream `report` job that `needs` every Deep job, runs `if: always()` on schedule and dispatch only, holds the only `issues: write`, and comments on the open `deep-nightly` issue.

Impact check before round 3:

- The core-flow table was rebuilt by script rather than memory. For every flow in `tooling/test-obligations/register.json`, each `server` test was matched against the test files tasks.md names. Every flow with a match now has a row.
- `stop-report`'s process cases were found by reading each case body for `spawn`, `fork`, `exec` and launcher helpers, not by test names.
- Searched the change for `Nightly Deep failures`, `tracking issue` and `runs once`. Every match agrees with the fixes.

Rounds 1 and 2 both found an undercount of a file's process cases or flows. The shared cause is listing cases from names instead of bodies or the register. Both lists now come from the register or the code, and each delivering task still confirms its file's process cases before moving anything (shared rules).

### Round 3 (GPT-6.2 Sol via Codex, plan commit `57c83c3c`)

Five blocking findings, all accepted:

1. A matrix job's `needs` result does not say which entry failed. The `report` job now lists the run's jobs through the jobs API, with `actions: read`.
2. `Tier baseline` leaves out the fast suite unless `fast: true`, so unit moves were not counted.
3. Lowering seed counts removes named cases (`vm-agent-drain-sequence` registers one test per seed). The shared rule had no class for that.
4. D9 asked for a re-record after every move, but only PR-I re-records. Now one re-record, in PR-I, after PR-A to PR-H.
5. The `processing-match` row missed task 8's fresh-batch-start cut in `match.integration`.

**The loop was not converging on two classes, so both are now fixed as rules:**

- **Case accounting** (round 1 #6, round 2 #2, round 3 #2 and #3). The fix is one case-ledger rule in design's verification strategy. It counts all three suites, and each base case is kept, removed with its replacement named, or sent to Deep with its Deep entry named. Tasks point at it instead of restating it.
- **Deep failure reporting** (round 2 #4, round 3 #1). The job's needs, permissions and its source for failed entries are now all specified.

Impact check before round 4:

- Every seeded harness file D7 lowers was matched by script against the register's flow `server` lists. Only `match.integration` (`processing-match`) is in one, and its row now covers it.
- Searched for `documented removal`, `runs once`, `re-record`, `PR-B to PR-F` and `issues: write`. Each match now follows the new rules.

### Round 4 (GPT-6.2 Sol via Codex, plan commit `7767421b`)

Four findings: three accepted and fixed, one rejected.

1. Rejected. The finding said `deep.yml` names `src/agents/session/session-continuation-groups…`, a file that doesn't exist. `deep.yml:127` names `src/agents/session-continuation-groups.integration.test.ts`, which exists, and the plan names no path for it.
2. Moving `raw-output/storage.service.functional`'s seeded harness to integration needed the Deep matrix entry's file path changed too, not only its kind. Task 2 now changes both, and the PR's own Deep run must report `intake/raw-output-storage`.
3. `pnpm tier:reports` can't fetch the fast suite. The case ledger now names the direct dispatch with `fast=true` and downloads every shard artifact.
4. `stop-report` was owned by both task 2 and task 5. All of it now belongs to task 5 (PR-E).

Impact check before round 5: searched the change for `stop-report`, `deep.yml`, `kind` and `tier:reports`. Every match now agrees.

### Round 5 (GPT-6.2 Sol via Codex, plan commit `580fba68`)

One blocking finding, accepted: D2 let a caller needing a second CA keep `openssl`, which contradicted task 3's acceptance criterion that no test calls it. Two impostor cases need an identity from another pairing. The fixture is now two independent pairings, and the second call in a case uses pairing `b`.

Impact check before round 6: searched the change for `openssl`, `fresh CA` and `pairedCertificates`. Every match now agrees; the proposal's reuse table still describes a committed fixture, which holds.

### Round 6 (GPT-6.2 Sol via Codex, plan commit `6988f1ea`)

One blocking finding, accepted. Task 2 moved `inbox`'s process-free cases and task 6 removed the preview case's decoder. Whichever landed second would have left `inbox.functional` starting no process, which the placement guard rejects. All of `inbox` now belongs to task 6, including the file move and the register update.

Impact check before round 7: searched the change for `inbox` and for every other file named in more than one task. `inbox` and `stop-report` (fixed in round 4) were split by ownership. `executor-dbos`, `manual-runner` and `operations` are named in two tasks, but each keeps a process case: the first two keep the physical apply child, and `operations` keeps its `pg_dump` dump/restore case.

### Round 7 (GPT-6.2 Sol via Codex, plan commit `ab8e0989`)

One blocking finding, accepted. `record-effects`' supplier-logo case starts the apply child and also the decoder (`decodeQueuedMedia`). Task 4 replaces only the first.

This is the same class as round 6: a case whose processes are replaced by more than one task. The fix is now one shared rule rather than per-case fixes:

- each PR lists every process a moved case starts;
- a case needing two tasks' stand-ins moves in whichever PR merges second.

Task 4 names the logo case as an example.

Impact check before round 8: searched the moved apply files for `decodeQueuedMedia`, `pairedCertificates` and worker starts. `record-effects`, `supported-effects` and `media-executor` also decode media. Task 4 names them, and the per-case process list each PR must now make catches the rest; `stale-slots` starts workers, which task 5 owns.

### Round 8 (GPT-6.2 Sol via Codex, plan commit `aa08647c`)

One blocking finding, accepted: task 8.6 asked for post-merge evidence inside PR-H. That check is now task 9.4. PR-I already requires PR-H merged.

Impact check before round 9: searched the change for `after merge` and `post-merge`. The only other match is PR-Z's checkout cleanup, which the planning guide places there.

### Round 9 (GPT-6.2 Sol via Codex, plan commit `8c2d058f`)

One blocking finding, accepted: design's verification strategy sent unit files through `pnpm db:intake test:files`, which runs only integration and functional files. Unit files now run with `pnpm exec vitest run <file>`, in design and in the shared rules. One non-blocking finding, also taken: `coordinator.deadlines.functional` joins task 3's candidates.

Impact check before round 10: searched the change for `test:files` and `vitest run`. Every match is scoped to the right kinds.

### Round 10 (GPT-6.2 Sol via Codex, plan commit `6dd1c41b`)

One blocking finding, accepted: design gave `record-effects`' non-child cases to task 2, but task 2 did not list them. Task 2 now does.

Two non-blocking findings, both taken:

- The proposal's claim that the VM helpers start nothing else now notes that `guestTurn` can start a native agent child.
- Task 8 now updates `TESTING.md` and `test-kit/README.md` for the per-harness `deep` overrides.

Impact check before round 11: compared every file named in design's core-flow table against the task that moves it. Each is now listed by the task the table names.

### Round 11 (GPT-6.2 Sol via Codex, plan commit `f6811384`)

One blocking finding, accepted: D1 put a split file beside the original, which can break the placement rules when a split changes a file's subjects. For example, `stage-preparation`'s preparation-only cases may assert on Review alone. D1 now places each resulting file by its own subjects, and the shared rules require `tests/placement.json` updates in the same commit.

One non-blocking finding, taken: task 8 now requires each harness's reach checks to pass at its new CI count. A harness that can't reach every case keeps the lowest count that does.

Impact check before round 12: searched the change for `beside`, `sibling` and `placement`. Every match now follows subject-based placement. The core-flow table names files by stem, which stays correct wherever the file lands.

### Round 12 (GPT-6.2 Sol via Codex, plan commit `daedefce`)

One blocking finding, accepted: D6 asked for a unit test of every new option's default. An option on `src/api/server.ts` can't have one, because importing it assembles the app, which makes the test integration. Default-unchanged tests are now at the lowest tier their subject allows, in D6, task 7 and the PR-D and PR-G gates.

Impact check before round 13: searched the change for `unit test` next to a production seam (`executeManualDispatch`, `server.ts`, options). Every such match now names the tier by subject. Task 4's `executeManualDispatch` test was the one sibling: settling a dispatch needs PostgreSQL, so it is an integration test.

### Round 13 (GPT-6.2 Sol via Codex, plan commit `6bff50e4`)

Clean: no blocking findings. One non-blocking finding was left to task 3. `shared-vm-deliveries.functional` also calls `pairedCertificates`, and task 3's rule that every caller is checked and placed by its remaining processes already covers it, so it gets no named entry.

The plan content reviewed in round 13 is unchanged. Later commits on the branch touch only this file.

## Investigation (task 1, first pass)

Measured on `db12f668` with `pnpm db:intake test:files src/processing/operator-retirement.integration.test.ts`, using temporary timers that were removed afterwards.

- **Processing read**, per call:
  - `readContinuations` takes about 550 ms, almost all in `readGates`. Over 24 views: `resumeOwed` on grouped views 86 ms each (16 calls), `deliveryLineages` 38 ms (19), `queuedScanTakes` 8 ms, the rest under 10 ms.
  - Start fresh eligibility takes about 270 ms, of which `jobEligibility` is about 64 ms per stopped job.
  - Media scopes take 43 ms, and every other snapshot step is under 20 ms.
  - All of this is production SQL, not test plumbing; the file's three cases read Processing five times in all.
- **Tool server close.**
  - Two of four closes took 2.3–3.0 s; the others took 0–21 ms.
  - In the slow ones, one connection stayed open the whole time, with no request in flight on the server.
  - Calling `closeIdleConnections()` first left it open, so Node does not count it as idle.
  - The socket left open had carried no request: the client opened it about 2 s before close and never used it. Node counts a socket waiting for its first request as active, not idle, so `app.close()` waits until the client drops it at about 4 s old, which matches undici's default keep-alive timeout. The likely fixes are closing the client's dispatcher before the server, or closing such sockets at shutdown; task 1 chooses.

### Breakdown and ownership (2026-12-19T19:08+11:00, task 1, PR-A)

Confirmed against `main` CI run `50456136024` (`be2221dbe`) and local profiles on `operator-retirement.integration.test.ts` (CI 22.8 s: 11.34 s / 5.53 s / 5.92 s; local 22.2 s: 10.02 s / 5.88 s / 6.32 s) and `stage-outputs-publication.integration.test.ts` (CI 24.1 s, with case 5's single Processing + history read at 1.74 s vs 0.30–0.47 s for read-free cloned cases; local 33.5 s):

- **Processing read (`GET /api/v1/batches/:id/processing`, 836–1721 ms locally for 5 jobs on a 2-lot `/7` batch):**
  - Fastify route serialization (`installContracts` serializer compiler): 0.2–0.8 ms (ruled out).
  - First call vs later calls on one app: `validate('ProcessingSnapshot', snapshot)` pays 48–68 ms once per process for Ajv compile, then 0.2–2.9 ms; repeated calls on one app stay 868–1735 ms (no per-app warm-up).
  - `readContinuations` (`readGates`): 394–1303 ms (47–75% of total). For every grouped view, `readGates` ran `resumeOwed` (56–146 ms, unused when `action === 'queued'`), `resumeWithdrawn` (49–81 ms when `turnCount > 0`, unused when `action === 'message'`), and repeated `memberWork` + `deliveryLineages` 3–5× per view in the same transaction. Owner: small behavior-preserving production fix in PR-A (`continuation.service.ts`, `lot-delivery.service.ts`) for the redundant wake/idle and delivery queries; remaining per-view SQL batching tracked in #1097.
  - `startFreshEligibility`: 293–564 ms (25–41% of total). `replaceableSession` treats every active grouped lot job as replaceable, so `jobEligibility` calls `prepareSessionAttempt` → `sealStageInput` → `assembleBrief` (89–176 ms per job, 80–90% of `jobEligibility`) on every Processing read. Together with `readContinuations`, these two account for 81–96% of snapshot time. Owner: production optimization tracked in #1097.
- **Tool server `close()` (0.6–3.9 s whenever `< 4 s` elapsed after an MCP turn):**
  - Exact client: `StreamableHTTPClientTransport` (`syntheticSessionDriver` and other `fetch`-based MCP clients). After `POST /mcp` (`notifications/initialized`) returns `202`, it opens a background `GET /mcp` SSE stream via global undici `fetch`. When `client.close()` aborts that stream, undici destroys the SSE socket and immediately opens a replacement TCP socket (`reqCount = 0`, `bytesRead = 0`) held for its 4000 ms `keepAliveTimeout`. `closeMs + socketAgeMs === 4000 ms` on every slow close (e.g. `2833 + 1169`, `2921 + 1079`, `3905 + 96`).
  - Owner: small behavior-preserving production fix in PR-A (`startSessionToolServer` `preClose` hook destroys zero-request, zero-byte sockets).
- **Post-fix local re-measurement (solo runs):**
  - `operator-retirement.integration.test.ts`: 22.2 s → 12.5 s (-44%; cases 10.02 / 5.88 / 6.32 s → 5.16 / 4.12 / 3.22 s).
  - `stage-outputs-publication.integration.test.ts`: 33.5 s → 22.1 s (-34%; case 1: 9.80 → 6.26 s, case 3: 6.13 → 4.15 s, case 4: 11.67 → 6.75 s, case 5: 2.89 → 1.89 s).

## Open items

See [Final open items](#final-open-items) at the bottom of this file for the reconciled archive list (covering `#1472`, `#1101`, `#1314`, `#956`, `#996`, and `#1001`; `#1097` was closed by `#1470` and `#1313` was closed).

## PR-A review

### Pre-review impact check and self-pass (2026-12-19T19:28+11:00)

- **Readers & siblings:** Checked all 8 direct importers of `continuation.service.ts`, all 4 direct importers of `lot-delivery.service.ts`, all 26 importers of `startSessionToolServer`, and searched `intake-server/src` for `Fastify(` (only `src/agents/tools/server.ts` and `src/api/server.ts`; `api/server.ts` does not serve `/mcp` or hold open MCP SSE streams). All existing callers of `lot-delivery.service.ts` omit the new optional `prepared` parameter and keep fresh reads. `start-fresh-eligibility.service.ts` gained only a to-do comment for #1097.
- **Order & state:** `unusedSockets` in `server.ts` is populated on `connection`, cleared on `request` and `close`, and inspected in Fastify's `preClose` hook right before `server.close()`. `readGates` passes `work` and `deliveredLineages` (both read with `started = true` in the same read transaction) to `resumeOwed` / `resumeWithdrawn`, matching the exact arguments those helpers pass internally.
- **Inputs and edge cases checked:**
  - Zero-request, zero-byte socket left open when `close()` runs: destroyed in `preClose`; verified in `server.test.ts`.
  - Socket with an in-flight request: left intact until the request finishes; verified in `server.test.ts` (and `server.refusal.integration.test.ts` kept-alive reuse). (Partial HTTP bytes before the `request` event were not yet exercised directly on `e25129356`; covered in Round 1 below.)
  - Every `SessionStateDto` and claim-wait combination in `decideContinuation`: confirmed `wakes` is unread when `action === 'queued'` and `idles` is unread when `action === 'message'` or `claim` is non-empty (`continuation.service.decisions.test.ts`, `session-continuation.integration.test.ts`, `session-continuation-groups.integration.test.ts`).
  - Partial `PreparedGroupDelivery` (`{ work }`, `{ lineages }`, `{ work, lineages }`, empty `work: []`, omitted): each helper falls back cleanly only for missing fields.
  - Caught and removed a leftover `async` on the new sync unit test in `continuation.service.decisions.test.ts`.

### Round 1 — Codex (`gpt-6.2-sol`) on `e25129356` (2026-12-19T19:43+11:00)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 0`. No findings in continuation gates, delivery lookup reuse, test obligations, or deferred production work.
- **Finding 1 (blocking) — Partial HTTP requests were untested (`server.test.ts:124`, `notes.md:195`):** The in-flight test waited until the HTTP `request` event had already removed the socket from `unusedSockets`, so removing `socket.bytesRead === 0` left all tests passing.
  - **Fix:** Extracted `trackUnusedSockets(server)` in `intake-server/src/agents/tools/server.ts` (wired via `app.addHook('preClose', trackUnusedSockets(app.server))`), added a unit test in `server.test.ts` that waits for server-side `connection` and partial `data` (`bytesRead > 0`, `requestsSeen === 0`), runs shutdown, verifies the socket stays open and completes the `200 OK` response once the remaining headers arrive, and corrected the note above. Mutation check: removing `if (socket.bytesRead === 0)` fails this test deterministically.
- **Finding 2 (blocking) — Unused-socket test relied on 25 ms/500 ms timers and missed server cleanup on early failure (`server.test.ts:89`):**
  - **Fix:** Registered `testCleanup` immediately after `startSessionToolServer` (destroying `socket` before closing `server`, matching FIFO `testCleanup` order), synchronized `startSessionToolServer`'s unused-socket test via a subsequent HTTP probe instead of `setTimeout(25)` (mutation check: removing the `preClose` hook fails the test), added a direct `trackUnusedSockets` zero-byte test synchronized on `httpServer.once('connection')`, replaced the 500 ms uncancelled timeout with a 2500 ms `raceWithDeadline` helper that clears its timer in `finally`, and replaced the 50 ms sleep in the in-flight test with `setImmediate`.
- **Pre-round-2 impact check:**
  - Readers & siblings: `trackUnusedSockets` is a new named export on `server.ts` used only by `startSessionToolServer` and `server.test.ts`; no other callers affected. Checked `testCleanup` execution order in `test-kit/src/cleanup.ts` (FIFO) so `socket?.destroy()` runs before `server.close()`.
  - Self-check inputs/orders: verified mutation RED for removing `socket.bytesRead === 0` and removing `app.addHook('preClose', ...)`, verified zero open handles/dangling timers, verified `server.test.ts` passes cleanly (7/7 in \~90 ms).

### Round 2 — Codex (`gpt-6.2-sol`) on `f9fbadc23` (2026-12-19T19:50+11:00)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 0`. Both Round 1 findings verified fixed; no new findings within scope and bar.

## The allow-list stopgap for #1101

From 2026-12-20, the required Intake Tests / Unit job failed on `main` and on every intake PR, with every test passing. Each run, one of `session-input.lead-manifest`, `session-input.lot-manifest` and `qualification-trace` (2.6–2.8 s on CI) went over the 2.6 s file budget. All three go on `tooling/test-budgets/allow.json` under #1101 until the budget scales with the run's speed.

Impact check: `report.cjs` is the list's only reader. On the two failed CI speed reports it exits 0 with the list; other files' budgets, the per-test budgets and the elapsed gate still apply. `tooling/tests/test-budgets.test.mjs` and `coverage.test.cjs`: 84 passed.

Review round 1 (GPT-6.2 Sol on `32d00b25e`): 2 blocking, both fixed. #1101 was missing from the open items, and its priority was Low where a CI-only defect is Medium; the issue is now Medium.

Review round 2 (GPT-6.2 Sol on `74164b121`): 1 blocking, fixed: this section records the rounds. The loop stops here; nothing left touches the code.

## PR-B implementation notes (Task 2 — moves with no new stand-in, 2026-12-23T21:45+11:00)

### Departures and confirmations

- **`raw-output/storage.service.functional.test.ts`:** `tasks.md` estimated 35 of 38 cases moving; actual count is **36 of 38** (32 `test()` declarations, including the 5-state `SETTLED` loop and the `intake/raw-output-storage` seeded harness), leaving the 2 process cases (`docker logs` and `pg_dump`/`pg_restore`). Updated `.github/workflows/deep.yml` (`file: src/agents/raw-output/storage.service.integration.test.ts`, `kind: integration`).
- **`tests/agents/agent-effort.functional.test.ts`:** Split rather than renamed: 4 cases move to `tests/agents/agent-effort.integration.test.ts` (`cross-area: ["agents", "processing"]`), while 4 cases spawn the fake CLI child (`provider.cjs`) through `runSealedTurn` and stay functional.
- **`tests/media/host-decoder-launcher.functional.test.ts`:** Moved the 3 pure cases (`process-group.test.ts` 1 case, `decoder-samples.test.ts` 2 cases, both registered `outside-src` in `placement.json`). The 4 other non-spawning cases (`hostLaunch` image refusal, 2 `TMPDIR` listen failures, `restores only once`) import `tests/support/host-decoder.ts`, which transitively imports `node:child_process` via `decoder-child.ts` and is rejected by `unit-imports-effectful-support`; they stay in the functional file without refactoring `host-decoder.ts`. The 10 s rendezvous case stays for Task 7.
- **`src/agents/shared-vm/shared-vm-policy.functional.test.ts`:** Moved 7 scheduler-DB URL vectors to `src/agents/session/database-urls.test.ts` (1 unit case per vector), keeping 2 worker URL boundary cases (`agent_database_required` and `local_agent_database_required`) plus `schedulerReachable` wrong-password rejection. Two other zero-process cases in this file (`malformed opening` and `retained session input`) stay for Task 3, which owns the remaining non-worker splits of `shared-vm-policy`.
- **Owed pure-function unit tests (`validationFindings`, `briefPages`, `openingBrief`, `projectBrief`):** Added `validation.service.test.ts` (4 cases), `brief-pages.service.test.ts` (3 cases), and `brief.service.test.ts` (3 cases), each written RED-first against a deliberate wrong expectation then corrected, removing their 3 `unit-test` gap entries in `gaps.txt`. Audited `match-validation.integration.test.ts`, `stage-briefs.integration.test.ts`, and `stage-briefs-more.integration.test.ts`: every existing integration case exercises PostgreSQL, HTTP, MCP, or fake-inventory wiring, so 0 integration cases were deleted as redundant.
- **Additional gap entries cleared:** Creating `src/operations/effects-activation.service.integration.test.ts` and `src/review/approve-preparation.service.integration.test.ts` (Rule 1 single-subject placement) also cleared their 2 stale `integration-test` entries in `gaps.txt` (`pnpm test:obligations --update`: 0 added, 5 removed).

### Pre-review impact check and self-pass (2026-12-23T21:45+11:00)

- **Readers & siblings:** `tests/support/stage-preparation.ts` is a new shared test helper used by `stage-preparation.integration.test.ts` and `stage-preparation.functional.test.ts` (relative imports internally per `intake-server/TESTING.md`). No production files were modified. All 11 split functional files retain their paths, so `scripts/run-media-pg.cjs`, `tooling/tests/test-scripts.test.mjs`, and `register.json` entry-point references remain valid.
- **Order & state:** `.github/workflows/deep.yml` points `intake-pg` at `src/agents/raw-output/storage.service.integration.test.ts` (`kind: integration`); `register.json` adds the new integration files to `approval-prepare`, `operations-maintenance`, and `target-protection`; `placement.json` registers `decoder-samples.test.ts`, `process-group.test.ts`, and `agent-effort.integration.test.ts` and narrows the `why` descriptions of the split files.
- **Inputs and edge cases checked:** Verified all 6 new/moved unit files pass (23/23), all 9 new integration files pass under the placement guard (79/79, zero processes started), `pnpm test:obligations`, `pnpm lint:tests`, `node tooling/test-placement/node-collection.cjs`, `pnpm typecheck:intake`, and `pnpm lint:readability` all pass cleanly.

### Round 1 — Codex (`gpt-6.2-sol`) on `959c262ea` (2026-12-23T22:01+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 0`. No findings in the 11 file splits, placement, obligations, or `deep.yml`.
- **Finding 1 (blocking) — `openingBrief` tight-budget assertions were too loose (`brief-pages.service.test.ts:80`):**
  - **Fix:** Asserted exact `tight.entries` (`[entries[0]]`), exact `tight.rest` (`{ page: 1, shown: 1, total: 6 }`), and verified adding `entries[1]` would exceed the 15,000-byte budget.
- **Finding 2 (blocking) — Research brief projection lacked a positive unit test (`brief.service.test.ts:256`):**
  - **Fix:** Added a Research projection unit test with populated `identities`, `facts`, and target-context vs other-context `observations`, asserting exact section order/counts, `identity`/`facts` entries, and filtered `vocabulary` entries.
- **Finding 3 (blocking) — Task 2.5 checked off before CI/Deep/case-ledger evidence (`tasks.md:134`):**
  - **Fix:** Unchecked `2.5` in `tasks.md` so CI/Deep/speed comparison outcomes are not pre-checked.
- **Pre-round-2 impact check:** Only the two new unit test files, `tasks.md`, and `notes.md` changed; no production or split test files touched. Verified `brief-pages.service.test.ts`, `brief.service.test.ts`, `typecheck:intake`, `lint:readability`, and `remark`.

### Round 2 — Codex (`gpt-6.2-sol`) on `1be040d9a` (2026-12-23T22:10+11:00)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 0`.
- **Finding 1 (blocking) — Tight-budget test used 12,000-char instruction text exceeding the 8,192-char contract limit (`brief-pages.service.test.ts:60`):**
  - **Fix:** Switched to `'€'.repeat(4_000)` (4,000 three-byte UTF-8 code points = 12,000 bytes, within the 8,192-char contract limit).
- **Finding 2 (blocking) — Research projection assertions omitted full proposal payloads and vocabulary citation references (`brief.service.test.ts:339`):**
  - **Fix:** Switched `brief.service.test.ts` to `@invimport/contracts/testing`'s checked `captureSnapshot`, `examineIdentity`, and `examineFacts` builders and asserted the complete projected `identity`/`facts` entries (including full `proposal` payloads) and `vocabulary` entries (including full `reference: { observation_id, target_context_id, model, pk }` and `label`).
- **Pre-round-3 impact check:** Only `brief-pages.service.test.ts`, `brief.service.test.ts`, and `notes.md` changed; verified unit tests, `typecheck:intake`, `lint:readability`, and `remark`.

### Round 3 — Codex (`gpt-6.2-sol`) on `d598e66a0` (2026-12-23T22:15+11:00)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 0`.
- **Finding 1 (blocking) — Proposal builders left default evidence/observation/observation-set references pointing outside the test lot (`brief.service.test.ts:283`):**
  - **Fix:** Set `observation_set_version: '1'` on `lotA` and overrode `sources`, `relies_on`, `markings`, `candidates[0].sources`, and `quantity.sources` on `examineIdentity` and `examineFacts` to reference `IDS.ev1`, `IDS.ver1`, `IDS.obsA`, and `IDS.lotA`.
- **Finding 2 (blocking) — Pagination test still used > 8,192-char instructions for the valid oversized-entry and page-overflow cases (`brief-pages.service.test.ts:38`):**
  - **Fix:** Replaced `bigEntry` with a contract-valid `evidence` entry with 200 regions (\~44 KB > 32 KiB) and `many` with `BRIEF_MAX_PAGES + 1` contract-valid `'€'.repeat(6_000)` (\~18 KB) entries; kept only the explicit `BRIEF_ENTRY_MAX_BYTES` rejection input deliberately oversized. Also dropped the now-unused `BRIEF_PAGE_MAX_BYTES` import if unneeded.
- **Pre-round-4 impact check:** Verified both test fixtures conform to `SessionBrief` (`conforms('SessionBrief', ...)`), verified all unit tests, `typecheck:intake`, `lint:readability`, and `remark`.

### Round 4 — Codex (`gpt-6.2-sol`) on `5aa02485b` (2026-12-23T22:20+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 0`. Pagination fixtures verified clean.
- **Finding 1 (blocking) — Examine proposals cited `obsSource` in value-level `sources` without declaring `{ ...obsSource, revision: '1' }` in `relies_on.sources` (`brief.service.test.ts:295,302`):**
  - **Fix:** Added `{ ...obsSource, revision: '1' }` to both `relies_on.sources` arrays.
- **Pre-round-5 impact check:** Verified `brief.service.test.ts` (4/4), `typecheck:intake`, and `remark`.

### Round 5 — Codex (`gpt-6.2-sol`) on `599327ca0` (2026-12-23T22:23+11:00)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 0`. Round 4 finding verified fixed; no new findings within scope and bar.

### Merge with `origin/main` (`5e66d861c`) and Round 6 — Codex (`gpt-6.2-sol`) on `0a9557172` (2026-12-23T23:06+11:00)

- **Merge:** Merged `origin/main` (`5e66d861c`), keeping `#1263`'s `storage.service.connection.integration.test.ts` Deep entry alongside `storage.service.integration.test.ts`, carrying `#1138`'s `low_confidence`/`important_fields` into `agent-effort.integration.test.ts` and `#1155`'s `reviewFacts`/`manual-lot-review/3` into `stage-preparation.integration.test.ts`, preserving `#1101` notes, and regenerating `gaps.txt` (`pnpm test:obligations --update` removed the 2 newly-satisfied `integration-test` entries).
- **Round 6 verdict:** `BLOCKING: 3 | NON-BLOCKING: 0`.
- **Finding 1 (blocking) — Merge discarded the 4 reviewed `brief.service.test.ts` cases in favour of `main`'s note-only test (`brief.service.test.ts:13`):**
  - **Fix:** Combined `main`'s note-projection test with all 4 reviewed cases from `599327ca0` (Examine, Images, Research, and missing-lot rejection).
- **Finding 2 (blocking) — Merge dropped the `BRIEF_ENTRY_MAX_BYTES` oversized-entry rejection test (`brief-pages.service.test.ts:151`):**
  - **Fix:** Added the explicit `BRIEF_ENTRY_MAX_BYTES` rejection regression alongside `main`'s pagination tests.
- **Finding 3 (blocking) — Merge condensed the detailed Round 1–5 review records (`notes.md:243`):**
  - **Fix:** Restored the full Round 1–5 records from `743899849` above and appended this merge + Round 6 record.
- **Pre-round-7 impact check:** Verified `brief.service.test.ts` (5/5), `brief-pages.service.test.ts` (11/11), `typecheck:intake`, `lint:readability`, and `remark`.

### Round 7 — Codex (`gpt-6.2-sol`) on `c81929892` (2026-12-23T23:12+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 0`. All Round 6 fixes verified; 3 smaller coverage assertions from `599327ca0` remained to restore in `brief-pages.service.test.ts`.
- **Finding 1 (blocking) — Direct `briefViewKeepable` assertion dropped (`brief-pages.service.test.ts:219`):**
  - **Fix:** Added direct `briefViewKeepable(whole)` (`true`) and `briefViewKeepable(large)` (`false`) assertions.
- **Finding 2 (blocking) — Short-digest malformed token vector dropped (`brief-pages.service.test.ts:256`):**
  - **Fix:** Restored `digest: 'deadbeef'` in `readPageToken`'s malformed token list.
- **Finding 3 (blocking) — Multi-inline-page `openingBrief` traversal dropped (`brief-pages.service.test.ts:284`):**
  - **Fix:** Added a 3-page brief with 2 inline pages and 1 stored page, asserting exact leading entries across both inline pages and `rest: { page: 3, shown, total }`.
- **Pre-round-8 impact check:** Verified `brief-pages.service.test.ts` (11/11), `typecheck:intake`, Prettier, and `remark`.

### Round 8 — Codex (`gpt-6.2-sol`) on `d766e1ee9` (2026-12-23T23:25+11:00)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 0`. All Round 7 fixes verified; two remaining assertions from pre-merge `599327ca0` remained to restore in `brief-pages.service.test.ts`.
- **Finding 1 (blocking) — Empty-brief test did not assert `page.index === 1` (`brief-pages.service.test.ts:149`):**
  - **Fix:** Added `assert.strictEqual(only!.page.index, 1)`.
- **Finding 2 (blocking) — Multi-page `openingBrief` test covered generous-budget traversal but dropped tight-budget truncation and fully-inlined multi-page assertions (`brief-pages.service.test.ts:304`):**
  - **Fix:** Added both assertions to the multi-page `openingBrief` test: tight-budget truncation (exact prefix, exact `rest`, `<= tightBudget`, and adding one more entry exceeds `tightBudget`) and fully-inlined multi-page brief (`sealBrief(multi, multiPages, multiPages.length)` returns all `multi.entries` with `rest === null`).
- **Pre-round-9 impact check:** Compared pre-merge `599327ca0:intake-server/src/processing/brief/brief-pages.service.test.ts` against the updated file for empty-brief and multi-page `openingBrief` assertions (missed the multibyte UTF-8 `'€'` and 200-region evidence page-index fixtures, caught in Round 9). Verified `brief-pages.service.test.ts` (11/11), `typecheck:intake`, `lint:readability`, Prettier, and `remark`.

### Round 9 — Codex (`gpt-6.2-sol`) on `a69d4bd07` (2026-12-24T00:23+11:00)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 1`. Both Round 8 fixes confirmed; 2 pre-merge fixture details in `brief-pages.service.test.ts` and 1 non-blocking `describe()` consolidation in `brief.service.test.ts` remained.
- **Finding 1 (blocking) — Multibyte UTF-8 (`€`) pagination and opening-budget coverage lost (`brief-pages.service.test.ts:154`):**
  - **Fix:** Restored `'€'.repeat(6_000)` (`BRIEF_MAX_PAGES + 1`) capacity check and `'€'.repeat(4_000)` multi-page `openingBrief` fixture with `tightBudget = 15_000` so UTF-8 byte length is distinguished from JS string length in both tests.
- **Finding 2 (blocking) — Oversized 200-region evidence entry and explicit page indices `[1, 2, 3]` dropped (`brief-pages.service.test.ts:138`):**
  - **Fix:** Restored the 200-region `evidence` entry surrounded by small notes, asserting `packed.length === 3`, page indices `[1, 2, 3]`, and middle page entry count `1`.
- **Finding 3 (non-blocking) — Second outer `describe()` in `brief.service.test.ts` (`brief.service.test.ts:59`):**
  - **Fix:** Consolidated all 5 cases under a single outer `describe('brief.service', ...)` per `intake-server/TESTING.md`.
- **Pre-round-10 impact check:** Verified `brief-pages.service.test.ts` (11/11), `brief.service.test.ts` (5/5), `typecheck:intake`, `lint:readability`, Prettier, and `remark`.

### Round 10 — Codex (`gpt-6.2-sol`) on `feca2105e` (2026-12-24T00:31+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 0`. All Round 9 fixes confirmed.
- **Finding 1 (blocking) — Multi-page brief keepability and sealed-digest assertions omitted on `multi`/`sealedTwo` (`brief-pages.service.test.ts:354`):**
  - **Fix:** Added `assert.strictEqual(sealedTwo.sha256, briefDigest(multi))` and `assert.isTrue(briefViewKeepable(multi))`.
- **Finding 2 (blocking) — Nonempty malformed token `'not-json'` omitted (`brief-pages.service.test.ts:297`):**
  - **Fix:** Restored `'not-json'` in `readPageToken`'s malformed token list.
- **Finding 3 (blocking) — Migration `0004_manual_review.sql` test placed in `src/review/manual.integration.test.ts` instead of `tests/review/` (`manual.integration.test.ts:475`):**
  - **Fix:** Extracted the `0004_manual_review.sql` test into `intake-server/tests/review/manual-review-migration.integration.test.ts` and registered its `outside-src` subject (`intake-server/migrations/0004_manual_review.sql`) in `intake-server/tests/placement.json`.
- **Pre-round-11 impact check:** Verified `brief-pages.service.test.ts` (11/11), `src/review/manual.integration.test.ts` (7/7), `tests/review/manual-review-migration.integration.test.ts` (1/1), `pnpm lint:tests`, `pnpm test:obligations`, `pnpm typecheck:intake`, `pnpm lint:readability`, Prettier, and `remark`.

### Round 11 — Codex (`gpt-6.2-sol`) on `1b1600b2c` (2026-12-24T00:41+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 0`. All three Round 10 fixes verified.
- **Finding 1 (blocking) — Match validation unit-test scenarios from pre-merge `599327ca0` dropped during merge (`validation.service.test.ts:45`):**
  - **Fix:** Restored all four distinct scenarios from `599327ca0` alongside `main`'s 7 tests: readable contribution hit alongside a resolved chosen Part; combined validation producing changed-stock, uncovered-stock, uncovered-Part (both IPN and name fallback), and missing-target findings together; and disagreement between two different existing Parts.
- **Pre-round-12 impact check:** Verified `validation.service.test.ts` (7/7), `pnpm typecheck:intake`, `pnpm lint:readability`, Prettier, and `remark` (missed the standalone `clear` + `unavailable` without contribution assertion, caught in Round 12).

### Round 12 — Codex (`gpt-6.2-sol`) on `b20887715` (2026-12-24T00:49+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 0`. All Round 11 fixes verified.
- **Finding 1 (blocking) — Standalone `clear` + `candidates: 'unavailable'` without contribution omitted (`validation.service.test.ts:94`):**
  - **Fix:** Added `assert.deepEqual(kinds(standing('clear'), { candidates: 'unavailable' }), [{ kind: 'unavailable' }])`.
- **Pre-round-13 impact check:** Verified `validation.service.test.ts` (7/7), `pnpm typecheck:intake`, `pnpm lint:readability`, Prettier, and `remark`.

### Round 13 — Claude Opus 5.6 (`claude-opus-5-6`) on `9e4026122` (2026-12-24T00:58+11:00)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 0`. Confirmed Round 12 fix, verified all 203 base test declarations preserved (192 identical, 11 with added assertions) plus all 7 scheduler URL vectors moved to `database-urls.test.ts`, re-ran all 6 changed unit files (36/36), `pnpm lint:tests`, and `pnpm test:obligations`. Ready to mark PR `#1280` ready for CI, Deep, and Tier baseline verification.

## PR-C review

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `2e3b01e9e` (2026-12-24T01:32+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 2`.
- **Finding 1 (blocking) — Moving 1 case overwrote 8 existing cases in `provider-status.service.integration.test.ts`:**
  - **Fix:** Restored all 8 base cases from `ccbf863d5` and appended the moved case (9/9 passing via `pnpm db:intake test:files`).
- **Finding 2 (blocking) — Moving 1 case overwrote 2 existing `guestCatalogAnswer` cases in `model-catalog.test.ts`:**
  - **Fix:** Restored both base cases beside the moved case (3/3 passing in `unit`).
- **Finding 3 (blocking) — `shared-vm-raw-output.functional.test.ts` and `shared-vm-synthetic-failure.functional.test.ts` started no process after removing `openssl`:**
  - **Fix:** Moved `shared-vm-raw-output.functional.test.ts` to `shared-vm-raw-output.test.ts` (31/31 passing in `unit`, added to `allow.json` under #643), merged `origin/main` (`9f15aa14f`) which deleted `shared-vm-synthetic-failure.functional.test.ts` in `2eedee814`, and updated the Changes-to-the-plan note.
- **Finding 4 (non-blocking) — Stale comment in `turns/turn-end.codec.test.ts:4`:**
  - **Fix:** Updated the comment to `shared-vm-turn-end.test.ts`.
- **Finding 5 (non-blocking) — Duplicated test helpers across 3 split pairs:** Deferred as non-blocking and tracked in #1314.

### Round 2 — Claude Opus 5.6 (`claude-opus-5-6`) on `57b40853c` (2026-12-24T01:44+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 3`. All Round 1 fixes and the merge with `origin/main` (`9f15aa14f`) confirmed.
- **Finding 1 (blocking) — `tests/support/vm-pairing.test.ts` was unregistered under `tests/support/` where `check.cjs:512` skips it:**
  - **Fix:** Moved to `intake-server/tests/agents/vm-pairing.test.ts` importing `#test/support/vm-pairing.ts`, added its `outside-src` entry (`subject: "intake-server/tests/support/vm-pairing.ts"`) to `intake-server/tests/placement.json`, and filed the checker gap + `fake-tables.test.ts` as #1313.
- **Finding 2 (non-blocking) — Copied helpers deferred without an issue:**
  - **Fix:** Filed #1314 and linked it in Open items and PR #1309.
- **Finding 3 (non-blocking) — `docs/test-runners.md:88` and `test-kit/README.md` said unit tests cannot import `@invimport/test-kit/io`:**
  - **Fix:** Clarified both to "outside the intake server" to match `tooling/test-placement/check.cjs:742`.
- **Finding 4 (non-blocking) — PR #1309 body needed updating for `57b40853c`:**
  - **Fix:** Updated PR #1309 body with `shared-vm-raw-output.test.ts`, 10 allow-listed files, 22 turn-capacity cases, `coordinator.ts` gap only, and links to #1313 and #1314.
- **Pre-round-3 impact check:** Verified `tests/agents/vm-pairing.test.ts` (1/1), `pnpm lint:tests` (`test placement: ok`), `pnpm test:obligations`, `pnpm typecheck:intake`, Prettier, and `remark`.

### Round 3 — Claude Opus 5.6 (`claude-opus-5-6`) on `0b0b5c126` (2026-12-24T01:52+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 2`. Confirmed all 229 base test calls preserved with exact titles and loops plus the new `vm-pairing.test.ts`, both impostor sites using `'b'`, zero `openssl` in intake tests, and all Round 2 code/doc fixes.
- **Finding 1 (blocking) — #1313 and #1314 lacked Type, Priority, Effort, module labels, and required headings, failing CI's live known-issue check:**
  - **Fix:** Updated #1313 (Testing, Medium, S, `tooling`) and #1314 (Tech Debt, Low, S, `intake-server`) with the required GraphQL fields, labels, and headings.
- **Finding 2 (non-blocking) — Missing TODO marker for #1313 at `tooling/test-placement/check.cjs:512`:**
  - **Fix:** Added the marker above the `tests/support` check in `isSupportModule`.
- **Finding 3 (non-blocking) — `TOOL_GUEST_GREETING` in `stale-slots.integration.test.ts` drifted from `stale-slots.functional.test.ts`:**
  - **Fix:** Restored the exact `TOOL_GUEST_GREETING` constant from `stale-slots.functional.test.ts`.
- **Pre-round-4 impact check:** Ran `node tooling/known-issues/check.cjs` (0 findings for #1313 and #1314; exited 1 on `9f15aa14f` due to 28 unrelated pre-existing closed-issue TODOs resolved on newer `main`), `stale-slots.integration.test.ts` (1/1), `pnpm lint:tests`, Prettier, and `remark`.

### Round 4 — Claude Opus 5.6 (`claude-opus-5-6`) on `0ac928896` (2026-12-24T07:52+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 3`. All Round 3 code/issue fixes confirmed.
- **Finding 1 (blocking) — `notes.md:266` named non-existent `pnpm check:known-issues` and `notes.md:3` still said Task 1 was in progress:**
  - **Fix:** Named `node tooling/known-issues/check.cjs` with its exact result and updated line 3.
- **Finding 2 (non-blocking) — PR #1309 conflicted with `origin/main` in `tooling/test-budgets/allow.json`:**
  - **Fix:** Merged `origin/main`, kept both sets in `tooling/test-budgets/allow.json`, verified `shared-vm-turn-end.test.ts` carries `main`'s new cases (13/13 passing) and `shared-vm-turn-end.functional.test.ts` stays deleted.
- **Finding 3 (non-blocking) — #1314 title named the fix and missed the 4th pair (`shared-vm-lanes`):**
  - **Fix:** Updated #1314 title to name the drift cost and added `shared-vm-lanes.{functional,}.test.ts` (`settledWith`, `V1`).
- **Finding 4 (non-blocking) — PR #1309 title and description behind:**
  - **Fix:** Updated PR #1309 title to `test(speed-up-intake-test-tiers): pair VM tests from a committed fixture` and updated the PR body with Rounds 3–4.
- **Pre-round-5 impact check:** Verified `shared-vm-turn-end.test.ts` (13/13), `node tooling/known-issues/check.cjs` (0 findings for #1313 and #1314; exited 1 on `origin/main` due to 5 unrelated pre-existing TODOs for closed #630 and #1136), `pnpm lint:tests` (`test placement: ok`), `pnpm test:obligations`, `node --test tooling/tests/test-budgets.test.mjs` (39/39), `pnpm typecheck:intake`, and `remark`.

### Round 5 — Claude Opus 5.6 (`claude-opus-5-6`) on `886cfea94` (2026-12-24T08:02+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 3`. Confirmed merge with `3c3649c83`, all 233 base test definitions preserved, all 16 changed unit files passed (252/252), and all Round 4 fixes except one stale `#1314` title line in `notes.md`.
- **Finding 1 (blocking) — `notes.md:189` still carried #1314's old title:**
  - **Fix:** Updated line 189 to match #1314's live title (`Four split shared-VM test pairs repeat their helpers, so a change to one side can drift`).
- **Finding 3 (non-blocking) — PR #1309 body did not explicitly state which process each moved case previously started (`tasks.md:19`):**
  - **Fix:** Added a sentence in PR #1309 stating that `openssl` (called by `pairedCertificates`) was the only child process any moved case previously started.
- **Pre-round-6 impact check:** Docs-only change to `notes.md`; verified `remark` passes and no code or test files were altered after Round 5's 252/252 unit verification.

## PR-E implementation notes (Task 5 — check worker rules in process)

### Departures and confirmations

- **`vm-agent-drain-workers` (Task 5.2):** Already deleted on `main` in `#1063` (`be2221dbe`, `delete the cutover drain and the /2 and /3 profiles`); no remaining duplicates to remove.
- **`stop-report.test.ts` & `gaps.txt` (Task 5.3):** `src/media/stop-report.test.ts` already existed on `main` (5 cases) and `stop-report.ts` had already been removed from `tooling/test-obligations/gaps.txt`. Extracted `writeDevelopmentDecoderStop(error, write = (line) => writeWhole(2, line))` into `src/media/stop-report.ts` and wired `src/dev/media-main.ts` to call it (TDD RED against the missing export, then GREEN). Moved all 7 `STOP_OUTPUTS` error-shape cases and all 17 pure cases from `stop-report.functional.test.ts` into `stop-report.test.ts` (29 unit cases total, 48 ms), deleted the now-unused `intake-server/tests/fixtures/decoder-stop-realpath.ts` preload, and kept the 5 process cases in `stop-report.functional.test.ts` (2 development-decoder subprocess cases, 1 local-decoder-owner IPC case, and 2 owner-election `staleLauncher()` cases).
- **`session-worker-main.media-removal` (Task 5.1):** Moved the single case from `src/agents/session/session-worker-main.media-removal.functional.test.ts` to `src/agents/session/examine-lead.media-removal.integration.test.ts`, driving it in process via `triggerExamine` (on the default quiet period), `wakePendingSessions` (with `recordingScheduler()`), and `runSessionTurn` against `startSessionToolServer`. Updated `processing-examine` in `tooling/test-obligations/register.json` (`tests/processing/stage-briefs.functional.test.ts` keeps the flow's functional worker test).
- **`stale-slots` (Task 5.1, planned fix for part of #1001):** Kept `'a running worker releases a slot once the guest confirms a reap it already missed'` in `stale-slots.functional.test.ts` as the worker-timer functional test proving the running worker's periodic recheck timer fires and releases a missed reap without restart. Moved the other two recheck cases (`'a running worker keeps a slot when the guest has no removal receipt'` and `'a running worker does not ask a turn it is still driving for a removal receipt'`, previously spawning `session-worker-main.ts` and `openssl` via `pairedCertificates`) to `src/agents/held-capacity.service.integration.test.ts`, calling `recheckSettledCapacity` directly with a driving set and keeping all assertions (capability held, failure codes, recorded command, probe budget timeout). Removed the now-unused `INTAKE_TEST_REAP_CHECK_MS` hook (`reapCheckMsFromTestEnv`) from `session-worker-main.ts` and its doc sentences from `intake-server/TESTING.md` and `intake-server/src/agents/ARCHITECTURE.md`. Moving those two cases fixed #993 (removed the to-do marker for #993; the moved witness uses its own `lotSession` and command) and removed the no-receipt `TODO(#996)` site (kept #996 open via `Related: #996` since the cutoff case remains in `stale-slots.functional.test.ts`). Note: moving the driving-set case means no test currently proves `session-worker-main.ts` passes `turns.drivingAttemptIds()` rather than an empty set (the kept worker-timer case would still pass).

### Pre-review adversarial pass (PR-E)

- Checked `writeDevelopmentDecoderStop` default `write` argument still calls `writeWhole(2, ...)` identically to `src/dev/media-main.ts`, and confirmed the 2 kept development-decoder subprocess tests in `stop-report.functional.test.ts` still pass through the real `runEntrypoint` path.
- Checked `decoder-stop-realpath.ts` had no other references anywhere in `intake-server/`, `tooling/`, or `docs/`.
- Checked `processing-examine` and `agent-cancel-recover` in `tooling/test-obligations/register.json` both retain functional worker tests (`stage-briefs.functional.test.ts` and `stale-slots.functional.test.ts`), and `pnpm test:obligations` passes.
- Checked all 29 `stop-report.functional` cases (5 kept + 17 pure + 7 error shapes = 29 in unit with the 5 pre-existing cases), 1 `media-removal` case, and 8 `stale-slots` cases (6 kept + 2 moved to `held-capacity.service.integration.test.ts`) are preserved with unchanged case names and assertions.

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `ef3ad1b88` (2026-12-24T15:19+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 5`.
- **Finding 1 (blocking) — `Closing references` failed on residual to-do markers for #993 in `notes.md` and archived `bi-062` `notes.md`:**
  - **Fix:** Reworded both lines without the `#993` to-do marker syntax so `Fixes #993` passes `Closing references`.
- **Finding 2 (blocking) — Both moved `stale-slots` cases in `held-capacity.service.integration.test.ts` dropped assertions (capability held, `agent_reap_pending` failure codes, asked command equality, and probe timeout):**
  - **Fix:** Seeded `capability_sha256` and asserted it remains held in both cases; seeded `agent_reap_pending` and asserted failure codes unchanged, asked command equality, and real timeout expiry via `reapCheckMs: 50` in the no-receipt case.
- **Finding 3 (blocking) — `INTAKE_TEST_REAP_CHECK_MS` became unused in `session-worker-main.ts`, `intake-server/TESTING.md`, and `intake-server/src/agents/ARCHITECTURE.md`:**
  - **Fix:** Removed `reapCheckMsFromTestEnv`, its call in `session-worker-main.ts`, and both doc sentences.
- **Finding 4 (non-blocking) — No test now covers `session-worker-main.ts` passing `turns.drivingAttemptIds()` to `recheckSettledCapacity`:**
  - **Fix:** Recorded the wiring gap explicitly in `notes.md` above and PR `#1399`'s description.
- **Finding 5 (non-blocking) — Media-removal integration test bypassed `wakePendingSessions` and default quiet period:**
  - **Fix:** Dropped `quietMs: 0` from both `triggerExamine` calls and replaced `queueSessionResume` with `wakePendingSessions` + `recordingScheduler()`.
- **Finding 6 (non-blocking) — `session-worker-main.media-removal.integration.test.ts` named a module it no longer imports:**
  - **Fix:** Renamed to `examine-lead.media-removal.integration.test.ts` and updated `register.json`, `notes.md`, and PR `#1399`.
- **Finding 7 (non-blocking) — `runDevelopmentDecoder` kept an unused `preload` parameter:**
  - **Fix:** Removed `preload` parameter and `preloads` mapping from `stop-report.functional.test.ts`.
- **Finding 8 (non-blocking) — `notes.md` / PR body count and process list (`29` stop-report cases, `openssl` for `stale-slots`):**
  - **Fix:** Corrected both in `notes.md` and PR `#1399`.
- **Pre-round-2 impact check:** Checked every reference to `INTAKE_TEST_REAP_CHECK_MS` and `reapCheckMsFromTestEnv` (zero remaining in `intake-server/` and docs, while `HeldCapacityChecks.reapCheckMs` stays intact for integration tests), checked `register.json` for `examine-lead.media-removal.integration.test.ts`, checked zero `#993` to-do markers remain anywhere in the repo, and re-ran `held-capacity.service.integration.test.ts`, `examine-lead.media-removal.integration.test.ts`, `stop-report.functional.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, `pnpm lint:readability`, `pnpm test:obligations`, Prettier, and `remark`.

## PR-F implementation notes (Task 6 — decode in process, 2026-12-24T15:52+11:00)

### Changes and confirmations

- **6.1 (`@invimport/media-decoder/decode` & in-process stand-in dispatcher):**
  - Exported `./decode` (`./src/decode.ts`) from `media-decoder/package.json` and documented its test-only scope in `media-decoder/README.md`.
  - Added `inProcessDecodePacket`, `IN_PROCESS_DECODER_IMAGE`, `'in-process'` mode (with optional `inProcessImage` check returning 502 on unknown images), and `installInProcessDispatcher()` to `intake-server/tests/support/stand-in-dispatcher.ts`.
  - Added unit tests in `intake-server/tests/support/stand-in-dispatcher.test.ts` covering `media-decode/1`, `media-renditions/1`, malformed/unsupported replies, invalid headers, unknown-image refusal, and `fail` mode.
  - Added D4 boundary agreement assertions to the kept `media-renditions.functional.test.ts` case verifying `inProcessDecodePacket` matches the real decoder container's page and rendition dimensions on the same photo.
- **6.2 (`SessionImageOperations` fake):**
  - Added `fakeImageOperations(calls)` in `intake-server/tests/support/fake-image-operations.ts` validating inputs with `checkedGridInput`/`checkedPreviewInput`/`checkedLogoMatchInput`, clipping grid regions and choosing `NICE_STEPS` / strictly-interior labels like `media-decoder/src/grid.ts`, returning cached valid PNGs matching declared dimensions, and returning `malformed` on an empty clipped intersection or invalid recipe/view.
  - Added unit test `intake-server/tests/support/fake-image-operations.test.ts` validating outputs against `assertMediaGridOutputHeader`, `assertMediaPreviewOutputHeader`, and `assertMediaLogoMatchOutputHeader`.
  - Added D5 boundary agreement test in kept `image-tools.service.functional.test.ts` comparing `childImageOperations()` and `fakeImageOperations()` on grid, preview, and logo outcomes.
- **6.3 (Moved and split suites):**
  - `tests/processing/lot-groups.functional.test.ts` → `lot-groups.integration.test.ts` and `lot-groups-more.functional.test.ts` → `lot-groups-more.integration.test.ts` (switching `tests/support/lot-groups.ts` from `childImageOperations()` to `fakeImageOperations()`).
  - `src/agents/tools/image-tools.service.functional.test.ts` split: 15 expanded cases (14 declarations) → `image-tools.service.integration.test.ts` using `fakeImageOperations()`; kept `an image rendered while its photo was removed is not returned` (preserving `processing-rework` and `processing-images` functional proof) plus the D5 boundary agreement test in `image-tools.service.functional.test.ts`.
  - `src/media/media-backfill.functional.test.ts` → `src/media/media-backfill.integration.test.ts` (all 20 cases using `installInProcessDispatcher()`, no `{ skip }`). Note on `#956`: moving `media-backfill` to the in-process dispatcher eliminates container-startup interruptions on slow runners; will update `#956` once merged.
  - `src/media/media-renditions.functional.test.ts` split: 3 route/rollback/crop cases → `src/media/media-renditions.integration.test.ts` using `installInProcessDispatcher()`; kept the `gc-main.ts` immutability case (preserving `capture-media-pipeline`) in `media-renditions.functional.test.ts`.
  - `src/inbox/inbox.functional.test.ts` → `src/inbox/inbox.integration.test.ts` (all 4 cases; seeded the preview photo's `media_decode_result` + `media_preview` by SQL); updated `capture-archive-resume` in `tooling/test-obligations/register.json`, `docs/test-obligations.md`, and `intake-server/tests/qualification/host-decoder-contention.ts` (`inbox` → kept `batch-settings-journey`).
  - Updated `formerPg` and `SUITES.backfill` in `intake-server/scripts/run-media-pg.cjs`, `formerPg` in `tooling/tests/test-scripts.test.mjs`, `intake-server/tests/placement.json`, and the comment in `session-continuation.integration.test.ts`.
  - Kept `processing-suggestions.functional.test.ts` functional (`capture-proposed-values`' only server test).

### Pre-review impact check and self-pass (2026-12-24T15:52+11:00)

- **Readers & siblings:** Searched all references to `@invimport/media-decoder`, `standInDispatcher`, `installPrivateDispatcher`, `withPrivateDispatcher`, `childImageOperations`, and every moved/split functional file across the repo. Existing `standInDispatcher()` callers (`media-busy-decoder`, `media-image-selection`, `worker.claim-locks`, `worker.log-context`) keep default `'busy'` / `'free'` modes untouched. Production `intake-server/src/` still imports only `@invimport/media-decoder/protocol`.
- **Order & state:** `installInProcessDispatcher()` restores `INTAKE_MEDIA_DISPATCH_SOCKET` and closes all connections (`server.closeAllConnections()`) before removing the temp directory. `standInDispatcher.close()` now also calls `server.closeAllConnections()` so keep-alive sockets do not delay teardown.
- **Adversarial checks:**
  - Verified `stand-in-dispatcher.test.ts` (2/2) and `fake-image-operations.test.ts` (1/1) pass; checked unknown-image 502 refusal (`decoder_dispatch_refused`), `fail` mode, malformed dimension mismatch, unsupported bytes, and missing-newline header rejection.
  - Verified `inbox.integration.test.ts` (4/4), `media-renditions.integration.test.ts` (3/3), `image-tools.service.functional.test.ts` (2/2), `image-tools.service.integration.test.ts` (15/15), `media-backfill.integration.test.ts` (20/20), `lot-groups.integration.test.ts` (21/21), and `lot-groups-more.integration.test.ts` (23/23) pass locally.
  - Verified `pnpm typecheck:intake`, `pnpm --filter @invimport/media-decoder test` (150/150), `pnpm --filter @invimport/intake-server test:policy` (65/65), and 235/235 tooling tests (`intake-runners`, `test-scripts`, `test-placement`, `test-obligations`).
  - Note: `host-decoder-contention.ts` (`batch-settings-journey` replacing `inbox`) was verified by `intake-runners.test.mjs` selector checks and not run live against a second checkout locally.

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `d69ecde4b` (2026-12-27T14:43+11:00)

- **Verdict:** `BLOCKING: 3 | NON-BLOCKING: 2`. Confirmed no lost cases or assertions, no production imports of `@invimport/media-decoder/decode`, and valid register/placement/unused checks.
- **Finding 1 (blocking) — `fakeImageOperations.grid` diverged from `media-decoder/src/grid.ts` on overrunning-region clipping, `NICE_STEPS` default step, and strictly-interior labels:**
  - **Fix:** Ported `clippedRegion`, `niceStep` (`NICE_STEPS` / `LINES_ACROSS` / `OVERVIEW_SPAN_FACTOR`), and `multiples` to `fake-image-operations.ts`; updated `fake-image-operations.test.ts` to assert step `20`, strictly-interior `x_labels`, clipped width `68` (`ready`), and fully-outside `malformed`; added direct `childImageOperations().grid` vs `fakeImageOperations().grid` overrun comparison (`region`, `step`, image size) to `image-tools.service.functional.test.ts`; updated the 6.2 note above.
- **Finding 2 (blocking) — D4 agreement check in `media-renditions.functional.test.ts` did not call `renderIsolated` through the container or check page dimensions:**
  - **Fix:** Compared in-process page width/height against `media_preview`, added `renderIsolated(image!, ...)` vs `inProcessDecodePacket` comparison on the retained page for both ready and mismatched-width (`malformed`) inputs.
- **Finding 3 (blocking) — `intake-server/test-infrastructure.md` and `intake-server/TESTING.md` "Which decoder a test uses" guides were out of date:**
  - **Fix:** Updated both guides to document SQL seeding, `installInProcessDispatcher()` (`IN_PROCESS_DECODER_IMAGE`), and `fakeImageOperations()`, drop the inbox host-decoder example, and narrow the Docker decoder scope to container isolation, limits, admission, and dispatch.
- **Finding 4 (non-blocking) — `run-media-pg.cjs`'s `renditions` suite lost the 3 moved integration cases:**
  - **Fix:** Updated `SUITES.renditions` and `suiteFiles()` to list both `media-renditions.functional.test.ts` and `media-renditions.integration.test.ts`.
- **Finding 5 (non-blocking) — `host-decoder-contention.ts` live run not recorded:**
  - **Fix:** Recorded above that `host-decoder-contention.ts` was verified via `intake-runners.test.mjs` selector checks and not run live locally.
- **Pre-round-2 impact check:** Checked all callers of `fakeImageOperations` (`lot-groups.ts`, `image-tools.service.integration.test.ts`, `image-tools.service.functional.test.ts`, `fake-image-operations.test.ts`), `suiteFiles` in `run-media-pg.cjs` (`test-scripts.test.mjs`), and `test-infrastructure.md`/`TESTING.md` word-count/doc checks. Re-ran `fake-image-operations.test.ts`, `image-tools.service.functional.test.ts`, `test-scripts.test.mjs`, `typecheck:intake`, `lint:readability`, `lint:tests`, Prettier, and `remark`.

### Round 2 — Claude Opus 5.6 (`claude-opus-5-6`) on `b9a69b298` (2026-12-27T15:12+11:00)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 3`. All 5 Round 1 fixes verified. Clarified `test-infrastructure.md` SQL-seeding bullet (N3: `seedReadyVersion` vs direct `media_decode_result`/`media_preview` rows). Ready to mark PR `#1405` ready for CI, Deep, and `Tier baseline` verification (confirming `media-renditions.functional.test.ts` runs and passes in CI).

## PR-D implementation notes (Task 4 — apply in process where the child isn't the claim)

### Departures and confirmations

- **Optional `apply` seam (`executeManualDispatch`):** Added `ManualDispatchApply` and optional 6th parameter `apply?: ManualDispatchApply` on `executeManualDispatch` (`intake-server/src/review/runner/runner.service.ts`). Omitting `apply` uses `DISPATCH_WORK` (`superviseApply` for writes, `verifyInProcess` for `readOnly` dispatches); providing `apply` keeps `verifyInProcess` for `readOnly` dispatches and delegates non-read-only dispatches to `apply`. Verified RED (`tsc --noEmit` rejecting the 6th argument) then GREEN in `runner.service.integration.test.ts` plus default-unchanged test in `runner.service.functional.test.ts`.
- **In-process apply stand-in (`tests/support/in-process-apply.ts`):** Extended `applyInProcess` with optional `config?: ManualRunnerConfig` (defaulting to `fixture.runnerConfig`) and exported `inProcessDispatchApply(fixture)` forwarding `(config, runId, recoveryIds)` to match `superviseApply` (rejecting any differing `mediaBlobRoot` explicitly). Note: every moved cutover/activation case that overrides `config` sets `verifyOnly: true` (running `verifyInProcess` rather than the injected `apply`), so the differing-config and `ownPool` paths in `applyInProcess` are not exercised by current tests.
- **`tests/media/media-executor.functional.test.ts` (2 cases):** Seeded the ready `png` attachment in SQL (matching `stockAttachment` in `tests/support/effects-cutover.ts`) and switched `executeManualDispatch` to `inProcessDispatchApply(fixture)`. Moved both cases to `tests/media/media-executor.integration.test.ts`, deleted the functional file, updated `placement.json`, `run-media-pg.cjs` (`formerPg` and `SUITES.executor`), and `tooling/tests/test-scripts.test.mjs`.
- **`tests/execution/supported-effects.functional.test.ts` (16 cases):** Seeded the ready `png` Part attachment in `selectPartAttachment` via SQL (as permitted by `tasks.md` 4: "unless its attachment is seeded instead") and switched `dispatch` to `inProcessDispatchApply(fixture)`. Moved all 16 cases to `tests/execution/supported-effects.integration.test.ts`, deleted the functional file, and updated `placement.json`, `run-media-pg.cjs`, and `tooling/tests/test-scripts.test.mjs`.
- **`tests/execution/effects-cutover.functional.test.ts` (39 cases):** Kept the 3 `hold_response` concurrent-writer cases in `tests/execution/effects-cutover.functional.test.ts` (still launching the real apply child) and moved the remaining 36 sequential cases to `tests/execution/effects-cutover.integration.test.ts` using `dispatchInProcess` in `tests/support/effects-cutover.ts`. Moved shared `stageGate` helper to `tests/support/effects-cutover.ts`.
- **`src/operations/effects-activation.functional.test.ts` (27 cases):** The 2 shipped-command cases already live in `src/operations/effects-activation-main.functional.test.ts` (registered in `register.json`), and PR-B already moved 4 non-apply cases to `src/operations/effects-activation.service.integration.test.ts`. Merged all 27 remaining apply cases into `src/operations/effects-activation.service.integration.test.ts` (31 cases total) using `dispatchInProcess`, deleted `effects-activation.functional.test.ts`, and removed it from `formerPg` in `run-media-pg.cjs` and `tooling/tests/test-scripts.test.mjs`.
- **`tests/processing/stage-preparation.functional.test.ts` (15 cases post-PR-B):** Kept the 1 `apply-attachments` child case (`an entire /3 add-stock run sets the Part image, then adds the stock with both stock photos attached`) in `tests/processing/stage-preparation.functional.test.ts` and moved the other 14 apply cases to `tests/processing/stage-preparation.integration.test.ts` using `inProcessDispatchApply(fixture)`.
- **`tests/records/record-effects.functional.test.ts` (13 cases post-PR-B):** Kept the 2 cases requiring the real child/decoder in `tests/records/record-effects.functional.test.ts` (supplier-logo `decodeQueuedMedia` case for Task 6, and `a stock attachment completes on stock placed in a location created by the same run` for `apply-attachments`) and moved the other 11 apply-only cases to `tests/records/record-effects.integration.test.ts` using `inProcessDispatchApply(fixture)` (no `installHostDecoder` / `decodeQueuedMedia`).
- **Register (`tooling/test-obligations/register.json`):** Verified `apply-attachments` still points to the kept functional `stage-preparation.functional.test.ts` and `record-effects.functional.test.ts`, and `effects-activation-main.ts` still points to `effects-activation-main.functional.test.ts`; no register edit needed.

### Pre-review adversarial pass (PR-D)

- Checked `executeManualDispatch` when `apply` is provided vs omitted, and when `readOnly` is true (`verifyInProcess` still runs even when `apply` is injected).
- Checked `inProcessDispatchApply` forwards `config` to `applyInProcess`, rejects an unsupported `mediaBlobRoot` override, and opens/closes its own pool if `applyDatabaseUrl !== fixture.apply.url` (note: current moved tests pass differing `config` only with `verifyOnly: true`, so differing-config write dispatch and `ownPool` remain untested).
- Checked every deleted functional file (`media-executor.functional.test.ts`, `supported-effects.functional.test.ts`, `effects-activation.functional.test.ts`) against `formerPg` in both `intake-server/scripts/run-media-pg.cjs` and `tooling/tests/test-scripts.test.mjs`, `SUITES.executor` in `run-media-pg.cjs`, `placement.json`, and `register.json`.
- Checked all 109 test declarations (112 expanded cases) across the 6 split/moved suites are preserved with unchanged assertions, plus 2 new tests for `executeManualDispatch` (injected in-process + default child).

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `35d610fdd` (2026-12-24T14:45+11:00)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 5`. Confirmed all 109 test declarations (112 expanded cases) preserved with unchanged assertions, default `executeManualDispatch` behavior preserved, `readOnly` still runs `verifyInProcess`, and `formerPg`/`SUITES.executor`/`register.json` consistent.
- **Finding 1 (blocking) — `notes.md:360, :372` overclaimed `/3` differing-config coverage:**
  - **Fix:** Updated both lines in `notes.md` to state accurately that `config` is forwarded to match `superviseApply`, all current overrides are `verifyOnly: true`, and the differing-config/`ownPool` path is untested.
- **Finding 2 (non-blocking) — `in-process-apply.ts` ignored `config.mediaBlobRoot` and seam test did not assert `config`:**
  - **Fix:** Added an explicit guard in `applyInProcess` throwing `in_process_apply_media_blob_root_override_unsupported` on a differing `mediaBlobRoot`, and asserted `called.config === fixture.runnerConfig` in `runner.service.integration.test.ts`.
- **Finding 3 (non-blocking) — `media-executor.integration.test.ts` and `supported-effects.integration.test.ts` duplicated `seedReadyVersion`:**
  - **Fix:** Replaced both inline SQL blocks with `seedReadyVersion` from `#test/support/stage-effects.ts`.
- **Finding 4 (non-blocking) — `runner.service.ts` duplicated the `readOnly ? verifyInProcess : apply` rule:**
  - **Fix:** Extracted `dispatchWork(apply: ManualDispatchApply = superviseApply)` and defined `const DISPATCH_WORK = dispatchWork()`.
- **Finding 5 (non-blocking) — `placement.json` still listed `operations` for `effects-cutover.functional.test.ts`:**
  - **Fix:** Updated `areas` to `["execution", "review"]`.
- **Finding 6 (non-blocking) — Unused parameters `logoFor` (`record-effects.integration.test.ts`) and `afterApproval` (`stage-preparation.functional.test.ts`):**
  - **Fix:** Removed both unused parameters.
- **Pre-round-2 impact check:** Checked every caller of `applyInProcess` against the new `mediaBlobRoot` guard (only `effects-cutover.integration.test.ts:671` overrides it, and that dispatch is `verifyOnly: true` so it never enters `applyInProcess`), checked all readers of `DISPATCH_WORK` (`executeManualDispatch` and `attemptManualDispatch` default), and verified `logoFor` in `record-effects.functional.test.ts` and `afterApproval` in `stage-preparation.integration.test.ts` remain intact for their callers. Re-ran `runner.service.integration.test.ts`, `media-executor.integration.test.ts`, `supported-effects.integration.test.ts`, `record-effects.integration.test.ts`, `stage-preparation.functional.test.ts`, `pnpm typecheck:intake`, `pnpm lint:tests`, `pnpm lint:readability`, `pnpm test:obligations`, Prettier, and `remark`.

### Round 2 — Claude Opus 5.6 (`claude-opus-5-6`) on `9ac4a1616` (2026-12-24T14:58+11:00)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 2`. Confirmed all 6 Round 1 fixes, unchanged test declaration counts, and zero code/test regressions. Addressed both non-blocking wording notes (expanded the pre-round-2 impact check above and updated PR `#1391`'s description). Ready to mark PR `#1391` ready for CI, Deep, and `Tier baseline` verification.

## PR-G implementation notes (Task 7 — replace real waits, 2026-12-28)

### Departures and confirmations

- **`relay.mjs` peer-start override (`STATUS_START_MS` → `PEER_START_MS`):** `tasks.md` referred to `STATUS_START_MS`, which was renamed to `PEER_START_MS = 15000` on `main`. Added `DEFAULT_PEER_START_MS = 15000` and a test-only `INTAKE_TEST_RELAY_PEER_START_MS` positive-integer override (throwing `invalid_relay_peer_start_ms` on invalid values) in `tooling/deployment/bridge/relay.mjs`, with a default-unchanged + override + invalid-value test asserting `"reason":"timeout"` in `tooling/tests/relay-turns.test.cjs` (35/35 passed). `provider-status.service.functional.test.ts` sets `INTAKE_TEST_RELAY_PEER_START_MS: '3000'` and 100 ms polling in its 3 retry tests (5/5 passed, 1 docker-skipped, saving \~36 s).
- **`createServer` timeouts:** Added an optional 4th parameter `timeouts?: ServerTimeouts` (`requestTimeout?: number; connectionTimeout?: number`, both defaulting to `10000`) on `createServer` in `intake-server/src/api/server.ts`, with a default-unchanged + override test in `src/api/server.integration.test.ts` (9/9 passed). `credential-routes.integration.test.ts` passes `{ requestTimeout: 1_000, connectionTimeout: 1_000 }` (typed with exported `ServerTimeouts`) and shortens its slow-client wait from `11_500 ms` to `1_500 ms` (17/17 passed, saving \~10 s).
- **`supervisor-fence.service.integration.test.ts`:** Both barrier tests use a fixture pool with `statement_timeout: 500`, await `barrierQueued(fixture)` before starting the 800 ms hold, and shorten the held-lock wait from `6_500`/`7_000 ms` to `800 ms` (11/11 passed, saving \~12 s).
- **`live.integration.test.ts`:** Heartbeat test switched to `manualClock` stepping 8×`1_000 ms` while confirming each projection tick's query goes idle via `pg_stat_activity`, then locking `capture_batch`, confirming the next projection is blocked (`wait_event_type = 'Lock'`) via `pg_stat_activity`, and advancing `1_000 ms` to fire the 10 s heartbeat while blocked on PostgreSQL (13/13 passed).
- **`binding.service.connection-health.integration.test.ts`:** Switched both test 1 (recovery + saturated-pool snapshot cadence) and test 4 (scope-read failure + recovery) to `manualClock`, advancing `4_500 ms` so both still prove the 4–4.5 s failure retry cadence rather than the 30 s healthy cadence (4/4 passed; test 4 down from 4,230 ms to 202 ms).
- **`src/agents/tools/handlers.service.figure-previews.integration.test.ts` (split from `question-figures.integration.test.ts` in `#1453`):** Slow-read case holds `'checkout'` and `'query'` on a `deferred()` gate released only after `tools.ask` returns (asserting `stateReadsDone === false` alongside `elapsed < 1_000`) and awaits `stateReadsFinished` + 50 ms instead of a fixed `2_500 ms` sleep (31/31 passed).
- **`src/processing/match/sweep.service.integration.test.ts` (split from `match.integration.test.ts` in `#1453`):** Replaced both `2 * MATCH_SWEEP_GAP_MS` sleeps with `quietSweepClock` awaiting the catch-up pass (resolving when `scheduleSweep` schedules its suppressed 15 s fallback after `listening === 'up'` and the catch-up pass finish); test 1 runs at 4× (keeping `MATCH_LISTEN_TIMEOUT_MS` at 1,250 ms) and test 2 keeps 1× for its real-time 2 s retry assertion (60/60 passed).
- **`shared-vm-effort.functional.test.ts` and `concurrent-relay-turns.functional.test.ts`:** Passed `TurnTiming` via `startSessionBridge`'s 6th positional parameter (`guest-turn.ts` keeps `peerWaitMs: 15_000`, `startupHoldMs: 30_000`, `startupWaitMs: 60_000` with short `startedIdleMs`/`journalProbeMs`/`startedTeardownMs: 500`; `concurrent-relay-turns.functional.test.ts` keeps default 45 s/120 s/180 s limits for every normal turn — preserving the 15 s real-time floor under `fastClock(3)` — and temporarily sets `turnTiming.peerWaitMs = 3_000` only around the `turns: 1` `run(second)` call expected to time out on `peerWaitMs` and requeue (leaving the `memoryMib: 2048` slot-wait test on default `peerWaitMs`), while keeping the idle-relay pause at `1_500 ms` matching `relay-turns.test.cjs:257`). Verified `shared-vm-effort` (2/2 in 4.0 s, test 2 down from 31 s to 1.2 s), `shared-vm-raw-output.functional` (1/1 in 2.5 s), `step-instructions.functional` (3/3 in 7.4 s), and `concurrent-relay-turns` (5/5).
- **`host-decoder-launcher.functional.test.ts`:** Switched `rendezvousLauncher` in `tests/support/host-decoder.ts` to `clock.now()` and `sleep(RENDEZVOUS_POLL_MS, { signal })` from `#/time/clock.ts`, and ran the rendezvous test under `withClock(fastClock(20))` (26/26 passed; 500 ms rendezvous vs 2 s client abort).
- **`stage-briefs.functional.test.ts`:** Added the existing `fast-clock-preload.ts` (`INTAKE_TEST_FAST_CLOCK_SPEED: '3'`, matching existing preload users) and shortened `worker.until` poll from 250 ms to 50 ms (3/3 passed).
- **`vm-agent-drain-workers.functional.test.ts`:** Already deleted in `be2221dbe` ([#1063](https://github.com/MitchReyno/InvenTree-Importer/pull/1063), PR-I of `remove-retired-processing-paths`).
- **`credential-commands.service.integration.test.ts`:** Left its 5 s deadlines unchanged per `tasks.md` ("only if stable under CI load — any doubt keeps the longer value").

### Pre-review impact check and self-pass (2026-12-28)

- **Readers & siblings:** Production changes are strictly additive optional parameters/overrides (`createServer`'s 4th optional `timeouts` argument defaulting to `10000`/`10000`, and `relay.mjs`'s test-only `INTAKE_TEST_RELAY_PEER_START_MS` env var defaulting to `15000`). Existing callers of `createServer` and production `relay.mjs` invocations are unaffected. Checked all callers of `rendezvousLauncher` and `guestTurn` (`shared-vm-effort`, `shared-vm-raw-output`, `step-instructions`).
- **Order & state:** Verified `quietSweepClock` resolves `quiet` only after `listening === 'up'` and the catch-up pass completes (`scheduleSweep` returns early in `wakeAt` while the catch-up timer is still pending, so `clock.after(ms, ...)` with `ms > 5_000` is called only after the catch-up pass finishes).

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `311a1361e` (2026-12-28)

- **Verdict:** `BLOCKING: 7 | NON-BLOCKING: 9`. Confirmed production defaults intact and no test cases dropped.
- **B1 (`question-figures.integration.test.ts`):** Held `'checkout'` and `'query'` slow steps on a `deferred()` gate released after `tools.ask` returns, asserting `stateReadsDone === false`.
- **B2 (`binding.service.connection-health.integration.test.ts`):** Changed both `manual.advance(30_000)` calls to `manual.advance(4_500)` to preserve failure retry cadence proof.
- **B3 (`provider-status.service.functional.test.ts`):** Raised `INTAKE_TEST_RELAY_PEER_START_MS` from `'500'` to `'3000'` and checked liveness immediately once the second pump appears.
- **B4 + N5 (`concurrent-relay-turns.functional.test.ts`):** Kept default `peerWaitMs`/`startupHoldMs`/`startupWaitMs` in `twoSessions`, passing `peerWaitMs: 15_000` only on the two `fastClock(3)` timeout-requeue tests, and restored the idle-relay pause to `1_500 ms`.
- **B5 (`match.integration.test.ts`):** Lowered `quietSweepClock` scale from `20` to `4` (keeping `MATCH_LISTEN_TIMEOUT_MS` at 1,250 ms).
- **B6 (`live.integration.test.ts`):** Replaced fixed 25 ms sleeps with `pg_stat_activity` idle checks per step, and confirmed the next projection is `wait_event_type = 'Lock'` blocked on PostgreSQL before advancing to the heartbeat.
- **B7 (Task 7.3 rule mutations):** Ran temporary rule mutations (restored from backups) across both configurable limits and changed-case rules:
  1. `server.ts` (`requestTimeout` override ignored) → `server.integration.test.ts` failed.
  2. `relay.mjs` (`INTAKE_TEST_RELAY_PEER_START_MS` ignored) → `relay-turns.test.cjs` failed.
  3. `binding.service.ts` (failure retry cadence changed from `4000` to `30000`) → `binding.service.connection-health.integration.test.ts` failed.
  4. `supervisor-fence.service.ts` (barrier `statement_timeout` override removed) → `supervisor-fence.service.integration.test.ts` failed.
  5. `live/routes.ts` (heartbeat send removed) → `live.integration.test.ts` failed.
  6. `handlers.service.ts` (`beforeDeadline` extended by 1,500 ms) → `question-figures.integration.test.ts` failed.
- **N1 (`supervisor-fence.service.integration.test.ts`):** Awaited `barrierQueued(fixture)` before starting the 800 ms hold in test 1.
- **N2 (`credential-routes.integration.test.ts`):** Used exported `ServerTimeouts` instead of `Parameters<typeof createServer>[3]`.
- **N3 (`tests/support/host-decoder.ts`):** Replaced hand-written abortable sleep with `sleep(RENDEZVOUS_POLL_MS, { signal })` from `#/time/clock.ts`.
- **N4 (`host-decoder-launcher.functional.test.ts`):** Lowered `fastClock(200)` to `fastClock(20)`.
- **N6 (`stage-briefs.functional.test.ts`):** Lowered `WORKER_FAST_CLOCK_SPEED` from `'20'` to `'3'`.
- **N7 (`guest-turn.ts` callers):** Raised `peerWaitMs` to `15_000` (and `startupHoldMs`/`startupWaitMs` to `30_000`/`60_000`) and ran `shared-vm-raw-output.functional.test.ts` (1/1) and `step-instructions.functional.test.ts` (3/3).
- **N8 (`notes.md`):** Corrected `vm-agent-drain-workers.functional.test.ts` removal reference to `be2221dbe` (`#1063`).
- **N9 (`relay.mjs` + `relay-turns.test.cjs`):** Made invalid `INTAKE_TEST_RELAY_PEER_START_MS` throw `invalid_relay_peer_start_ms`, asserted `"reason":"timeout"`, and added an invalid-value test case.
- **Pre-round-2 impact check:** Re-ran every changed intake integration/functional file plus both other `guestTurn` callers (`shared-vm-raw-output`, `step-instructions`), `relay-turns.test.cjs`, `pnpm --filter @invimport/intake-server typecheck`, `pnpm lint:readability`, `pnpm lint:tests`, and `pnpm test:obligations`.

### Round 2 — Claude Opus 5.6 (`claude-opus-5-6`) on `31fafb249` (2026-12-29)

- **Verdict:** `BLOCKING: 1 | NON-BLOCKING: 5`. Confirmed 6 of 7 blocking and all 9 non-blocking Round 1 findings resolved, production defaults unchanged, and no cases dropped.
- **B4 (`concurrent-relay-turns.functional.test.ts`):** Kept `turnTiming.peerWaitMs` at `45_000` (15 s real time under `fastClock(3)`) for the first and final turns, lowering `turnTiming.peerWaitMs = 3_000` in a `try`/`finally` only around the `run(second)` call expected to time out and return `'queued'`.
- **N1 (Task 7.3 scope):** Noted that the 6 recorded mutations spot-check each changed category (configurable limits, failure retry cadence, barrier statement timeout, live heartbeat, and slow-preview deadline); remaining changed cases retain their original rule assertions unchanged.
- **N2 (PR `#1536` body):** Updated PR `#1536` description to match the final timings, `be2221dbe` (`#1063`) attribution, and 6 mutations.
- **N3 (`live.integration.test.ts`):** Changed `activeApiQueries` filter from `state = 'active'` to `state <> 'idle'` so `idle in transaction` projection steps are waited on too.
- **N4 (`relay-turns.test.cjs`):** Added `timeout: 10_000` to the invalid-env `spawnSync` call.
- **N5 (`credential-routes.integration.test.ts`):** Raised timeout override from `250 ms` / `400 ms` to `1_000 ms` / `1_500 ms` for extra startup headroom while still saving \~10 s.
- **Pre-round-3 impact check:** Re-ran `concurrent-relay-turns.functional.test.ts`, `live.integration.test.ts`, `credential-routes.integration.test.ts`, `relay-turns.test.cjs`, `pnpm --filter @invimport/intake-server typecheck`, `pnpm lint:readability`, and `pnpm lint:tests`.

### Round 3 — Claude Opus 5.6 (`claude-opus-5-6`) on `87735606f` (2026-12-29)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 3`. Confirmed B4 and all five Round 2 non-blocking findings resolved.
- **Post-Round-3 merge with `origin/main` & non-blocking fixes:**
  - Removed the unnecessary `peerWaitMs = 3_000` override from the `memoryMib: 2048` slot-wait test in `concurrent-relay-turns.functional.test.ts` (N1).
  - Merged latest `origin/main`, porting the `match` and `question-figures` wait replacements cleanly onto `src/processing/match/sweep.service.integration.test.ts` and `src/agents/tools/handlers.service.figure-previews.integration.test.ts` (N2).
  - Kept `credential-routes.integration.test.ts` test title unchanged so the case ledger has 0 lost cases (N3).
  - Re-ran `sweep.service.integration.test.ts`, `handlers.service.figure-previews.integration.test.ts`, and `concurrent-relay-turns.functional.test.ts` locally.

## PR-H implementation notes (Task 8 — size seeded tests by run profile, 2027-01-01)

### Departures and confirmations

- **`vm-agent-drain-sequence`:** Already deleted on `main` in `be2221dbe` ([#1063](https://github.com/MitchReyno/InvenTree-Importer/pull/1063), PR-I of `remove-retired-processing-paths`), leaving 3 env-counted harnesses (`fourth-effects-sequence`, `capture-stock-details`, `capture-catalogue-drafts`) to add to `CI_COUNTS` and `deep.yml`.
- **Reach-check CI floors (Acceptance rule):** Tested every lowered harness locally at `TEST_PROFILE=ci`:
  - `intake/continuation`: `30 → 10` (Deep `300`) — 16/16 passed at `ci`.
  - `intake/continuation-groups`: `4 → 2` (Deep `40`) — 14/14 passed at `ci`.
  - `intake/fresh-batch-start`: `16 → 5` (Deep `160`) — 4/4 passed at `ci`.
  - `intake/fourth-effects-sequence`: `12 → 4` (Deep `120`) — 1/1 passed at `ci`, `FOURTH_SEQUENCE_SEEDS` still overrides.
  - `intake/capture-catalogue-drafts`: `300 → 150` (Deep `3000`, 10 fresh batches of 300 steps) — at `100` steps `staleDraftUpdate > 1` failed; `150` is the lowest tried (in steps of 50) that passes all reach checks (`3@150`, 7/7 passed), `DRAFT_SEQUENCE_STEPS` still overrides.
  - `intake/capture-stock-details`: `300 → 250` (Deep `3000`, 10 fresh batches of 300 steps) — at `100`, `150`, and `200` steps `afterOthers > 1` failed (`afterOthers` was 1 at 200); `250` is the lowest tried (in steps of 50) that passes all reach checks (`20261211@250`, 11/11 passed), `STOCK_SEQUENCE_STEPS` still overrides.
- **`session-runner.service.send-gate`:** Runs singles (`beforeChild === 'none' || beforeSend === 'none'`) in `quick`/`ci`, and all event pairs (`16` VM + `4` lead) in `deep` (`TEST_PROFILE=deep` verified locally: 6/6 passed in 24.8 s). Added to `.github/workflows/deep.yml`.
- **Task 8.4 (nightly Deep `report` job):** Skipped for now per maintainer decision on 2027-01-01.
- **`test-kit/src/profile.ts`:** Added `DEEP_COUNTS` overrides (exported from `test-kit/src/index.ts`, tested in `profile.test.ts`, documented in `test-kit/README.md`) so `runs(harness)` returns the original `ci * 10` Deep floor for all 6 lowered harnesses while keeping `scaled(CI_COUNTS[harness], profile)` for `quick` and `ci`.

### Pre-review impact check and self-pass (2027-01-01)

- **Readers & siblings:** Checked every caller of `runs()`, `CI_COUNTS`, and `seedsFrom()` across `test-kit/` and `intake-server/`. None of the 6 lowered harnesses uses `seedsFrom()`. Env-variable overrides (`FOURTH_SEQUENCE_SEEDS`, `STOCK_SEQUENCE_STEPS`, `DRAFT_SEQUENCE_STEPS`, `CONTINUATION_CASES`, `CONTINUATION_GROUP_CASES`) remain intact, and reach checks in `capture-stock-details` and `capture-catalogue-drafts` are gated on `fullCorpus()` and absence of explicit seed/step overrides.
- **Executed tuples:** Added `executedTuples(...)` reporting in `finally` to `apply.service.fourth-effects-sequence.integration.test.ts`, `capture-stock-details.integration.test.ts`, and `capture-catalogue-drafts.integration.test.ts`.
- **Local verification:** `pnpm --filter @invimport/test-kit test`, `pnpm --filter @invimport/intake-server typecheck`, `pnpm lint:readability`, `pnpm lint:tests`, all 7 harnesses at `TEST_PROFILE=ci`, and `send-gate` at `TEST_PROFILE=deep` passed.

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `6c9112148` (2027-01-01)

- **Verdict:** `BLOCKING: 2 | NON-BLOCKING: 2`.
- **B1 (`capture-stock-details` and `capture-catalogue-drafts` overfilling batch capacity at 3000 steps in Deep):** Split runs over `MAX_BATCH_STEPS = 300` across fresh batches (`baseSeed + batchIndex`), totalling reach counters across batches and recording one `executed.add(seed, reached)` per batch while keeping `*_SEED`/`*_STEPS` overrides replaying a single sequence.
- **B2 (Run-profile docs):** Updated `docs/test-runners.md`, `.github/workflows/deep.yml`, `test-kit/src/profile.ts`, and `test-kit/README.md` to document `DEEP_COUNTS` floors and why the 6 CI counts were lowered.
- **N1 (Enforce Deep floor):** Updated `runs()` to return `Math.max(scaled(ci, 'deep'), DEEP_COUNTS[harness])` and asserted `deepCount >= ciCount * 10` in `profile.test.ts`.
- **N2 (Wording):** Clarified "lowest tried (in steps of 50)" in `notes.md` and PR `#1742` body.
- **Pre-round-2 impact check:** Verified `pnpm --filter @invimport/test-kit test`, `capture-stock-details` and `capture-catalogue-drafts` at `TEST_PROFILE=ci`, `pnpm --filter @invimport/intake-server typecheck`, `pnpm lint:readability`, and `pnpm lint:tests`.

### Round 2 — Claude Opus 5.6 (`claude-opus-5-6`) on `b598c85ee` (2027-01-01)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 4`. Confirmed B1, B2, and N1 resolved.
- **Addressed all 4 non-blocking findings:**
  1. Updated PR `#1742` body to document the 10 × 300 Deep batch split, "lowest tried in steps of 50" wording, `DEEP_COUNTS` floor enforcement, and review status.
  2. Defaulted `STOCK_SEQUENCE_SEED` / `DRAFT_SEQUENCE_SEED` single-seed replays (without `*_STEPS`) to `MAX_BATCH_STEPS` (300) and printed `seed@steps` in failure logs.
  3. Updated `.github/workflows/deep.yml:145` comment from "at ten times the ci counts" to "at the deep counts".
  4. Moved `stock sequence` and `draft sequence` summary `process.stdout.write` lines out of `runBatch` so totals print once after the batch loop.

### Round 3 — Claude Opus 5.6 (`claude-opus-5-6`) on `c08a63eec` (2027-01-01)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 0`. Confirmed all 4 Round 2 polish fixes resolved with no regressions. Merged `origin/main` (resolving 3 doc/comment conflicts in `deep.yml`, `docs/test-runners.md`, and `notes.md`) before CI and Deep runs.

### Post-merge CI and Deep fixes & Round 4 (`4aaef3ab3`, 2027-01-01)

- **`capture-stock-details.integration.test.ts` (Deep seed `20261213`, step 0):** `stockDetailsFrom` always returns `{ defaults, lots }` (never `undefined`); fixed pre-existing `expectedDetails(model)` model bug that returned `undefined` when empty (only hit when step 0 sends no write). Verified `STOCK_SEQUENCE_SEED=20261213` (11/11 passed, 300/300 steps).
- **`capture-catalogue-drafts.integration.test.ts` (Deep seed `10`, step 193):** `requireBase` in `contracts/src/records.ts` allows a no-op write setting a field to its already-saved value. Fixed the choice assertion to skip `before === spec` only when `canon(specOf(before, partId)[field]) === canon(sentChoice)` (restoring the original unguarded parameter assertion per Round 4 N1). Verified `DRAFT_SEQUENCE_SEED=10` (7/7 passed, 300/300 steps).
- **Round 4 — Claude Opus 5.6 (`claude-opus-5-6`) on `4aaef3ab3` (`BLOCKING: 1 | NON-BLOCKING: 2`):**
  - **B1 (`#1739` replaced `.github/workflows/deep.yml` with `intake-server/tests/deep-files.json` + `.github/workflows/intake-tests.yml`):** Merged `origin/main`, accepted the deletion of `.github/workflows/deep.yml`, registered all 4 files (`fourth-effects-sequence`, `capture-stock-details`, `capture-catalogue-drafts`, `send-gate`) in both `intake-server/tests/deep-files.json` and `.github/workflows/intake-tests.yml`'s `integration-deep` matrix, took `main`'s `tooling/tests/intake-runners.test.mjs`, and kept `DEEP_COUNTS` wording in `docs/test-runners.md`.
  - **N1:** Narrowed the choice no-op guard in `capture-catalogue-drafts.integration.test.ts` to compare `before` against `sentChoice`, and restored the unguarded parameter assertion.
  - **N2:** Corrected the Round 3 merge wording above and updated PR `#1742`'s description with the CI speed comparison (`Tier baseline` `53087593512` vs `5baeca85a` `52298039632`: **-290.82 s** across the 6 common files) and Round 4 status.

## PR-I implementation notes (Task 9 — shrink arranges and rebalance shards, 2027-01-01)

### Departures and confirmations

- **`match-drift.integration.test.ts`:** Unified all cases onto one shared 4-lot `formedBatch` template (`FOUR_LOTS`), slicing `lotIds` per case so 1/2/3/4-lot cases reuse a single PostgreSQL template (13/13 passed locally).
- **`lot-claim.service.pacing.integration.test.ts`:** Unified all cases onto one shared `formedBatch` template key (`{ research: 1, images: 8 }`), calling `saveConcurrency(batch.fixture, 8, lotsPerSession)` per case instead of building 4 separate templates (7/7 passed locally).
- **`session-runner.service.unknown-input.integration.test.ts`:** Already uses default-key `formedBatch({ after: own })` (no custom template key).
- **`mcp-proxy.figure-previews.integration.test.ts`:** Replaced the \~20-iteration mozjpeg binary search in `noiseOfDeliveredSize` with fixed widths (`1300` for seed `11`, `1412` for seed `23`) and an explicit `[min, max]` byte-size guard (1/1 passed locally).
- **`tests/support/agent-session-rows.ts` and `activity.service.integration.test.ts`:** Replaced the sequential 51/52-iteration `add_lot` + `lotSession` / `sessionChain` loops in `finishedSessions` with a single bulk SQL transaction cloning one real template lot and session, and shared `finishedSessions` with `activity.service.integration.test.ts`. Verified all 3 callers: `sessions.service.rows.integration.test.ts` (6/6), `activity.service.integration.test.ts` (4/4), and `start-fresh-eligibility.service.integration.test.ts` (5/5).
- **`vm-agent-drain`:** Already deleted on `main` in `be2221dbe` ([#1063](https://github.com/MitchReyno/InvenTree-Importer/pull/1063)).
- **`operations.functional.test.ts`:** Added an in-process `fakePgTools` stand-in for the refusal case (Test 2) and swept-blob case (Test 3), while keeping real `ownedPgTools` for Test 1 (`actual PostgreSQL dump/restore...`) so real `pg_dump`/`pg_restore` remains proven (3/3 passed locally).
- **Task 9.2 (`boundedImage` & `figures.service` refusal order):** Both `image-delivery.service.test.ts` (`one whose PNG is too large to send comes back as a JPEG that fits`) and `figures.service.test.ts` (full `resolveFigures` refusal order via `fakePool`) already existed on `main`. Removed the slow redundant noisy-image PNG→JPEG integration test (and unused `noisy` helper option) from `handlers.service.evidence-bounds.integration.test.ts` (5/5 passed locally).
- **Task 9.3 (`intake-server/tests/shard-durations.json`):** Re-recorded durations from CI speed artifacts (`53102446853` for all 87 functional files; `53087593512` on `c08a63eec` for 353 integration files + `53084219038` for the 6 PR-F integration files, because `main` run `53102446853` was cancelled before uploading integration timings). After merging latest `origin/main` (`afc4a0648`), pruned 3 removed files; the 7 newly added files on `main` take the median, with `< 0.1%` predicted 4-shard spread. Verified `tooling/tests/duration-shard.test.mjs` (7/7 passed).
- **Task 9.4 (first nightly Deep run after PR-H):** PR-H ([#1742](https://github.com/MitchReyno/InvenTree-Importer/pull/1742)) merged on `2027-01-01T06:45Z` after all 12 `Integration deep` jobs and `Functional deep` passed on run `53098062342`; the first scheduled nightly run (`cron: '17 15 * * *'`) has not yet occurred, and Task 8.4 (`report` job) was skipped per maintainer decision.

### Pre-review impact check and self-pass (2027-01-01)

- **Readers & siblings:** Checked all 3 importers of `finishedSessions` (`sessions.service.rows`, `activity.service`, `start-fresh-eligibility`) — all 3 passed locally. Confirmed `operations.functional.test.ts` keeps real `ownedPgTools` in Test 1. Confirmed `shard-durations.json` has 0 stale entries and `< 0.1%` predicted 4-shard spread.
- **Mutation spot-checks (Task 9.1):** Backed up and temporarily mutated `archive.service.ts` (returning `null` instead of throwing `archive_blob_missing`) and `drift-memory.ts` (`DRIFT_SKIP_MS = 0`) to spot-check the fake-tools and shared-template categories; confirmed `operations.functional.test.ts` (1 failed) and `match-drift.integration.test.ts` (5 failed) caught the regressions, then restored both files from backups. The remaining shrunk arranges (`lot-claim.service.pacing`, `mcp-proxy.figure-previews`, `finishedSessions`) retain all original rule assertions unchanged (and `mcp-proxy` enforces its `[min, max]` size guard directly).
- **Local verification:** All 8 affected intake test files, `tooling/tests/duration-shard.test.mjs` (7/7), `pnpm --filter @invimport/intake-server typecheck`, and `pnpm lint:readability` passed.

### Round 1 — Claude Opus 5.6 (`claude-opus-5-6`) on `d90cc231f` (2027-01-01)

- **Verdict:** `BLOCKING: 0 | NON-BLOCKING: 5`. Confirmed `finishedSessions` SQL/triggers/ordering, `operations.functional` real/fake split, `lot-claim.service.pacing` settings equivalence, `mcp-proxy.figure-previews` widths (`1300` → `1,181,365 B`, `1412` → `1,282,214 B`), `image-delivery.service.test.ts` coverage, and shard balance.
- **Addressed all 5 non-blocking notes:** merged `origin/main` (`afc4a0648`), pruned 3 removed files from `shard-durations.json`, corrected artifact provenance wording (N1/N2), noted shared `input_id` in `finishedSessions` doc comment (N3), clarified `settledLots` doc comment (N4), and documented mutation spot-check scope (N5).

## PR-Z archive summary and final open items (Task 10, 2027-01-01)

### Delivered PR bundles

- **PR-A (Task 1 — per-case costs):** [#1099](https://github.com/MitchReyno/InvenTree-Importer/pull/1099) (`727c326dd`)
- **PR-B (Task 2 — moves with no new stand-in):** [#1280](https://github.com/MitchReyno/InvenTree-Importer/pull/1280) (`422b44a11`)
- **PR-C (Task 3 — VM pairing fixtures):** [#1309](https://github.com/MitchReyno/InvenTree-Importer/pull/1309)
- **PR-D (Task 4 — apply in process):** [#1391](https://github.com/MitchReyno/InvenTree-Importer/pull/1391)
- **PR-E (Task 5 — check worker rules in process):** [#1399](https://github.com/MitchReyno/InvenTree-Importer/pull/1399) (updated `#996`)
- **PR-F (Task 6 — decode in process):** [#1405](https://github.com/MitchReyno/InvenTree-Importer/pull/1405) (`d65d07056`; commented on `#956`)
- **PR-G (Task 7 — replace real waits):** [#1536](https://github.com/MitchReyno/InvenTree-Importer/pull/1536) (`3e31b8911`)
- **PR-H (Task 8 — size seeded tests by run profile):** [#1742](https://github.com/MitchReyno/InvenTree-Importer/pull/1742) (`d4f6c8ef8`; all 12 `Integration deep` + `Functional deep` jobs passed on run `53098062342`)
- **PR-I (Task 9 — shrink arranges and rebalance shards):** [#1773](https://github.com/MitchReyno/InvenTree-Importer/pull/1773) (`e52955ec7`; CI run `53106113141` vs `53087593512`: `-40.43 s` across the 8 affected files, `202.91 s → 162.49 s`, 0 lost cases)

### Final open items

- **#1472** (open, Pre-existing): Remaining follow-up from `#1097` (closed by [#1470](https://github.com/MitchReyno/InvenTree-Importer/pull/1470) on 2026-12-27).
- **#1101** (open, Pre-existing): `Intake unit files near the 2.6 s budget fail the Unit job on a slow runner` (`session-input.lead-manifest`, `session-input.lot-manifest`, and `qualification-trace` remain in `tooling/test-budgets/allow.json`).
- **#1314** (open, Introduced by [#1309](https://github.com/MitchReyno/InvenTree-Importer/pull/1309)): `Four split shared-VM test pairs repeat their helpers, so a change to one side can drift` (Tech Debt). (`#1313` from PR `#1309` is closed.)
- **#956**, **#996**, **#1001** (open, Pre-existing): Pre-existing issues partly addressed by this change (`#956` commented after PR-F `#1405`; `#996` updated after PR-E `#1399`).
- **Task 8.4 (nightly Deep `report` job):** Dropped per maintainer decision on 2027-01-01 ("Skip 8.4 for now" and "Archive now").
- **Task 8.5 (local `deep` verification):** `send-gate` ran at `TEST_PROFILE=deep` locally plus seed replays `STOCK_SEQUENCE_SEED=20261213` and `DRAFT_SEQUENCE_SEED=10`; full Deep coverage for all 12 `Integration deep` + `Functional deep` jobs was verified on PR-H's CI run `53098062342`.
- **Task 9.4 (first nightly Deep run check):** Superseded per maintainer "Archive now" decision on 2027-01-01; PR-H's own full Deep run (`53098062342`) passed all 12 `Integration deep` jobs and `Functional deep` before merge.
- **Overlap check:** `pnpm openspec:overlap --change speed-up-intake-test-tiers` reported `no sync conflicts with the main specs or other active changes`; this change has no delta specs to sync.
