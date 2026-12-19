# Implementation notes

The plan is in review. Task 1's investigation has started; no code has changed.

## Changes to the plan

None.

## Unexpected challenges

- **2026-12-19T17:15+11:00, task 1:** The suspected cause of the \~4.5 s per turn-running case was `DROP DATABASE` waiting up to 5 s for a lingering session. Timing the drop in `operator-retirement.integration` showed 5–40 ms, so that cause is ruled out. The measured costs are instead the session tool server's `close()` (0.6–2.6 s per case) and `GET /batches/:id/processing` (0.7–1.2 s on every call for a one-lot batch). Template formation (6.8–7.1 s) is paid once per process and option key, as designed.
- **2026-12-19T17:15+11:00, task 1:** Calling `scripts/run-test-files.cjs` directly on an integration file fails at Vitest startup with `code.charCodeAt is not a function`, which hides the real error (missing test database settings). Run single PG files through `pnpm db:intake test:files <file>`, which supplies them.

## Decisions made during implementation

None.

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

## Open items

None yet.
