# Implementation notes

## Changes to the plan

- **Drift tests in their own file.** Tasks 2.1–2.3b are in `tests/processing/match-drift.integration.test.ts`, not `match.integration.test.ts`, which already ran past 2,000 lines. They pass a page limit of 2 instead of building 50 lots. Task 3.5.7 does the same through `startMatchSweep`'s `driftLimit` option, with three lots.
- **2.2's signature.** It is `requestDriftedSearches(pool, config, memory?, limit)` and returns `{ searched, pageFilled }`. The memory, not a skip map, is what callers keep (task 2.3a).
- **2.3.4 has no fixture.** A lot whose bindings are `sameBinding`-equal but differ as jsonb can't be produced by the current writers: every binding is written from `processing_match_binding`, so equal bindings are equal jsonb.
- **2.3.1a is covered in two parts.** A lead identity requests its own search (`onLeadIdentity`), so a re-identified lot leaves the drift set rather than being re-qualified by the scan; one test asserts that search is pending. Other re-qualification comes from the stream-head rule, which the event-on-this-batch test covers.
- **2.3a's expectation was corrected.** Lots whose last Match write is older than the skipped lot's look still go first, as they do today. The property that holds is that lots Match wrote after the look don't overtake it, and that is what the test checks.
- **Memory pruning.** Looks are dropped on expiry only, not when a lot leaves the drifted set, so the memory holds at most the lots looked at in the last 60 s. The design's state table said "or when the lot leaves the drifted set".
- **Scheduler file.** The scheduler is `src/processing/match/sweep-schedule.ts` with its unit tests in `sweep-schedule.test.ts`, not `sweep.test.ts`, so it has no database dependency.
- **An injected clock.** At Mitch's request the scheduler and the drift memory take a `Clock` (`src/time/clock.ts`: monotonic `now()` and `after(ms, fire)`, with `systemClock` for entry points). Tests use `manualClock` and `fastClock` from `tests/support/clocks.ts`. This is the first piece of [BI-055](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md); that change can adopt or reshape it.
- **Closing the listener discards its connection.** `stop()` releases the listening client as broken instead of sending `UNLISTEN`, so a session still subscribed can never return to the pool.
- **First pass.** The sweep runs its first pass directly when it starts, not on a zero-delay timer.
- **API role budget moved into task 3.** `tests/support/processing.ts` gives the `api` role `DEFAULT_POOL_CONNECTIONS + MATCH_SWEEP_CONNECTIONS` now, because test 3.5.5 holds every HTTP connection and the sweep's LISTEN was refused at the old limit of 4. The rest of task 4.2 is unchanged.

## Unexpected challenges

- A RED trigger test hung for 600 s after its assertion failed: the listener stayed connected while the fixture's database was dropped. Cleanup now ends the listener before disposing of the fixture.
- The first version of test 3.5.7 passed with the full-page rule removed, because the catch-up pass after the first LISTEN reached the lot anyway. The test now waits until the sweep is listening and idle before making the quiet move.

## Decisions made during implementation

- **2026-12-14, trigger privileges:** probed on the test server. A role without `EXECUTE` on a statement-level `AFTER INSERT` trigger function commits its insert, and two insert statements in one transaction sent one notification. Revoking `EXECUTE` from `PUBLIC` is therefore safe. Task 1.2 still asserts both points.

- **2026-12-14, task 2.5 audit (writers of the drift decision's inputs).** Every production write that can turn an unsearchable drifted lot searchable, or change `sameBinding`, appends an event to the owning batch's stream in the same transaction:
  - Capture edits (`repository.ts` publish), operator commands (`retainRevision`), agent writes (`locked.finish`), media edits, Examine publication (`handlers.ts` propose), message acceptance (`messages.ts`) and identity work (`identity-work.ts`).
  - Every `requestSearch` caller appends one: `checkMatches`, `requestBatchSearches`, the Capture hooks (`afterEdit`, `recordOperatorChoice`, `recordIdentityCorrections`, `followCorrections`), `onLeadIdentity` and the three identity-work paths.
  - The writes with no event change nothing the decision reads: `deferRequest` and the discard paths (`processing_match_search` settlement and backoff only), a stale message with no proposal, and job and attempt state.
  - `processing_proposal_stale` is append-only and only removes candidates, so it can never make a lot searchable. `claimPinnedIdentity` (`stable-identity.ts`) has no production caller.
  - `processing/answers.ts` and `session-answers.ts` apply Capture edits without Match's hooks, so they request no search, but they append events, and the drift scan catches their rebindings.

- **2026-12-14, task 4.2 role budgets.** A web `main.ts` child holds at most `WEB_CONNECTION_LIMIT` (8) on its role: HTTP 2, projection, health, command replies, command locks, and the sweep's 2. Searched `CONNECTION LIMIT` and every `main.ts` launch; each match and its decision:
  - `tests/support/capture-process.ts`: child only, parent uses the admin pool. 4 → 8. The live-bounds test title no longer names four connections; it tests the projection pool's single connection, not the role.
  - `tests/support/manual.ts` api: the fixture's pool (4) plus the `manual-process.ts` child or `pnpm dev` on the fake path. 6 → 12 (`DEFAULT_POOL_CONNECTIONS + WEB_CONNECTION_LIMIT`). Its runner, apply, scheduler, processing and agent-writer roles host no web child.
  - `tests/support/processing.ts` api: the fixture's pool plus either its app's sweep or the `vm-agent-drain-workers` child. 6 → 12. No test does both.
  - `tests/support/dev-legacy.ts`: the dev-stack serial test starts a child on it before setup raises it. 6 → 8.
  - `src/dev/readonly-setup.ts` api: created at 8; `src/dev/setup.ts` raises every existing api role to 8 on each start. `dev-environment.functional.serial` now opens its own pool on that role with one connection.
  - The deployed `intake_api` role has no limit (`deployment-provision.ts`); the deployment README asks operators who set one to raise it to 8.
  - No change, no web child: `question-figures`, `operations.functional`, `figure-renders`, the media tests, the capture integration tests, `designation.functional`, `database.integration`, `media-load`, `media-input-scopes`, the raw-output tests, `local-writer`, `agent-writer`. `startup`, `inventory-credential`, `media-startup` and `web-process-logging` start `main.ts` with no database; `media-startup-authority` uses the admin URL.
  - `intake_dev_app` (`scripts/dev-services.cjs`, limit 8) only hosts a web process when a user points `INTAKE_DATABASE_URL` at it by hand; 8 is exactly one API.

## Review rounds

### Plan adversarial pass (2026-12-14, before the first plan review)

Tried:

- The skip filter against a NULL binding.
- A backlog of due requests after a pass whose settlements all failed.
- Notifications arriving mid-pass, before LISTEN and after a lost listener.
- Skip expiry with no wake.
- Fifty-one skipped lots against `LIMIT 50`.
- Pool idle timeout on the work connection.
- More than one API process.

Found:

- The skip filter needed `IS NOT DISTINCT FROM`, because `processing_match_binding` can return NULL. Fixed in the design.
- The `retry_after` read had to count due requests as now, not only future ones. Otherwise a failed-only pass left due requests waiting 15 s. Fixed in the design and tasks.
- Skip expiry doesn't wake the sweep, so the recheck can take up to 75 s. Accepted and stated.

### Plan round 1 (GPT-6.2 Sol, 3ca1d7ee7)

Bar: blocking findings are ordinary-path delays beyond about 1 s, deadlocks, sweep work on HTTP connections, an API that fails to start in a supported setup, or a plan claim that the code contradicts.

Findings, all fixed in the plan:

1. Blocking: a full page of 50 unsearchable lots committed no event, so a searchable lot behind it waited 15 s. Now a full page or a failed pass schedules the next pass at 1 s.
2. Blocking: the listener's error handler must be on the checked-out client, because `pg-pool` drops its idle handler on checkout. Loss and stop now share a release-once path.
3. Blocking: fixtures that run `main.ts` under small roles (`capture-process` at 4, the processing `api` at 4, which the VM drain tests share with the parent) were not named. Task 4.2 now states the budgeting rule, lists the known sites and names the process files to run.
4. Non-blocking: the isolation check could pass with a search still on the HTTP pool. Added a test that holds every HTTP connection and checks `application_name`.
5. Non-blocking: a NULL binding is unreachable, and `currentBinding` normalises NULL. The skip now records raw jsonb from SQL, and the test uses a reachable all-null binding.

The reviewer confirmed: no nested pool checkout on the sweep path; search-request writers append events in the same transaction (Capture edits, Examine publication, the Research identity worker); and trigger `EXECUTE` is not checked at fire time.

Pre-review impact check for round 2:

- Readers of the drift scan's result: the sweep and the tests that call `requestDriftedSearches`. The new page-filled flag is additive.
- Siblings: `figure-render-consumer.ts` already uses the client-level handler.
- Ordering: the full-page rule runs after the pass, alongside `nextRetry`.
- State: the skip map now holds raw jsonb text, set and read only by the sweep.

### Plan round 2 (GPT-6.2 Sol, 0fd317e6e)

1. Blocking: keying the skip on the two bindings missed other inputs to `identityNow`. A Review move to a bare draft, followed by adding the identifiers Match had searched, made a lot searchable with both bindings unchanged. This is a new class: a cached decision must be invalidated by every input it read. Rather than adding inputs case by case, the skip is now keyed on the batch's event stream head. The head is read first in the locked transaction, and every committed change to a batch advances it. The trade-off is that a busy batch's unsearchable lots are rechecked at most once a second. Fixed in the design and tasks (2.2, 2.3.1a, 2.3.1b, 2.3.7, 2.5).
2. Non-blocking: reconnecting is now a tracked background attempt owned by `stop()`. Fixed in the design and task 3.2.
3. Non-blocking: the isolation test could miss `main.ts` wiring. `registerMatchSweep` now takes the connection string and opens its own pool, shared by `main.ts` and the fixture. Fixed in the design and task 3.4.

Pre-review impact check for round 3:

- Readers of the skip: the drift query only.
- Writers that advance a batch's head: every `appendEvent` on its stream. Checked handlers.ts (3314, 3454), the capture repository, and Match's `commands.ts` and `settle.ts`.
- Ordering: the head is read before `lockCaptureForInputs`. A change committed after the read, or waiting on the lock, leaves a later head, so the lot is re-qualified.
- Sibling: the expiry backstop is kept.

### Plan round 3 (GPT-6.2 Sol, eb587fbf4)

1. Blocking: same-batch events re-qualified every skipped lot. With the `updated_at` rotation removed, the same 50 unsearchable lots then filled each page, and a searchable 51st lot waited as long as the batch stayed active.

Not converging: rounds 2 and 3 both found problems in the skip memory, one in invalidation and one in starvation. The rule they share: the skip decided both whether to look at a lot again and, through exclusion, which lots fill the page. Instead of another patch, the design now splits the two jobs. Exclusion stays keyed on the stream head and decides only whether to look again. Page order is last-looked-at, never-looked first, which restores today's rotation in memory with no write. A seeded drift sequence test (tasks 2.3a, 2.3b) checks both invariants directly. Mitch was told.

Pre-review impact check for round 4:

- Readers of the memory: the drift query only, for exclusion and order.
- Set and clear: set for every lot looked at, cleared when the lot leaves the drifted set or after 60 s unseen.
- Ordering: lots looked at and searched leave the drifted set, because `requestSearch` sets the binding and the generation goes pending. So the memory mainly holds unsearchable lots.

### Plan round 4 (GPT-6.2 Sol, c543ebfbc)

1. Blocking: never-looked-at-first ordering let a bulk Review move's newcomers push back a lot that had just become searchable, about 2 s. Fixed: the order is now `COALESCE(last_looked_at, m.updated_at), m.lot_id`, which is exactly today's rotation, and task 2.3a has a deterministic test. The seeded test's bound is scoped to a fixed cohort.
2. Non-blocking: a slow first LISTEN delayed restart catch-up. Fixed: the sweep starts in 1 s polling and runs a catch-up pass once LISTEN succeeds (design, task 3.1).
3. Non-blocking: callers that pass no memory get no rotation. Stated in the design and task 2.3.6; the direct callers are single-shot test helpers.

Pre-review impact check for round 5:

- The order now uses the same timestamp the old bump wrote, so it reads the same as today.
- The start-up change affects only the scheduler's first state.

### Plan round 5 (GPT-6.2 Sol, 8b9c67f18): no blocking findings

The review converged. Three non-blocking points were folded in afterwards and not reviewed again, because they are exact and local:

1. The page order uses `GREATEST(last_looked_at, m.updated_at)`, so a newer Match write isn't overridden by an older look (task 2.3.8).
2. Looping test helpers pass one memory per drain and continue while the page was full (task 2.3.9).
3. Task 3.5.5 depends on the processing fixture's role budget from task 4.2.

### Implementation adversarial pass (2026-12-14, c8c8a9aca, before the first code review)

What the change does: a statement-level `ui_event` trigger notifies `bench_ui_event` on commit (0076); the drift scan skips lots it cannot search while their batch's stream head stays put, for at most 60 s, and orders pages by last look; the Match sweep runs on its own two-connection pool, listens for commits and passes on a notification, a due retry or the 15 s fallback, at most once a second, polling each second while it cannot listen; an injected `Clock` drives the scheduler and the drift memory; the web role's budget is 8 wherever a `main.ts` child runs.

Tried, per part:

- Scheduler: notifications during a pass, before LISTEN, and after stop; refused and lost listeners, a listen that resolves after stop, an error during LISTEN and after release; retry against fallback ordering; a pass that throws. The seeded sequence test injects notifications, losses, listen outcomes, pass completions and stop between every step and checks gap, deadlines, single attempt, alternating listener records, an armed timer when idle, and nothing left after stop.
- Drift: a commit between the head read and the decision (looked at again), a full page of unsearchable lots with no further commits (next pass at the gap), the memory's expiry, and every production writer of the decision's inputs (task 2.5 audit).
- Connections: every HTTP connection held (the sweep settles on its own two); the dev web role made at 6 (raised on start); each fixture a web child runs under (task 4.2); a deployed role with a limit below 8 (README).
- Found and fixed before review: the first pass waited on a 0 ms timer; the fixture API role had no room for the sweep; the full-page test passed without the hurry rule; the dev-environment test's own pool could exceed the read-only web role; the deployment README told operators of an unlimited role to set a limit.

### Code round 1 (GPT-6.2 Sol, 579a318a4): 2 blocking, 4 non-blocking, all fixed

1. Blocking: a LISTEN the socket never answers held the attempt, so the sweep never re-listened and `stop()` waited forever. Fixed: `answeredWithin` refuses it at `MATCH_LISTEN_TIMEOUT_MS` (5 s) or when `stop()` aborts the attempt's signal, and the client is discarded. Unit tests in `sweep.test.ts` (fake client); the scheduler test checks stop aborts the attempt.
2. Blocking: nothing tested the retry deadline across PostgreSQL and the scheduler. Fixed: a PG test fails one search once under a listening, quiet sweep whose fallback timers never fire, and expects the retry after the 2 s backoff.
3. A failed retry read after a settlement failure reported scan recovery. Fixed: the retry read has its own boundary, and recovery is reported only after it.
4. A timer firing a fraction early could start a pass before the gap. Fixed: delays round up, and `fire` rechecks the deadline and rearms.
5. The sequence oracle's two-attempt check could not fail. Fixed: it counts every unsettled attempt.
6. The `main.ts` comment and the ledger mixed the API's 8 with the role's limit. Fixed: both now distinguish them (a fake namespace's role allows 12).

Mutations: no deadline recheck, no abort on stop, no single-attempt guard, no LISTEN deadline, and `nextRetryInMs` returning nothing are each caught.

Impact check of the fixes:

- Readers of the changed `SubscribeToCommits` (now with `signal`) and `subscribeToCommits(pool, clock)`: searched `subscribeToCommits|SubscribeToCommits`; the scheduler and `startMatchSweep` are the only users, both updated.
- Siblings (same rule: a LISTEN needs a client-side deadline): searched for `LISTEN` sends in `src`. `provider-status-channel.ts:308` already has one (`within`). `credential-command-channel.ts:384`, `provider-status-channel.ts:503/505` and `figure-render-consumer.ts:75` do not: merged code, filed as #840 (Medium) with `TODO(#840)` at each.
- Order: `scan.succeeded()` now runs after the retry read, so a failure there reports `match_scan_failed` and runs the next pass at the gap; `settle.endOfPass()` still runs last. `stop()` aborts before awaiting the attempt, so a stalled attempt ends at once.
- Set and clear: the deadline timer and abort listener are cleared when the attempt settles either way; a rearmed early timer goes through `wakeAt`, which does nothing once stopped.

### Code round 2 (GPT-6.2 Sol, 8daf8180e): 3 blocking, 1 non-blocking, all fixed

1. Blocking: stopping while the listener's checkout was pending sent LISTEN anyway, and once the client was discarded its query rejected with no handler, which ends the process. Fixed: the subscription checks the signal straight after checkout and returns the unused client, and `answeredWithin` attaches the query's handlers before anything can refuse. This is round 1's cancellation rule applied to the checkout as well. Unit tests on the shared `fakePool`: abort during checkout (no SQL, plain release), and a LISTEN that fails after being refused.
2. Blocking: when a pass ran longer than 60 s between two scans, expiry dropped both the skip and its ordering, so the same full page of unsearchable lots went back ahead of a searchable lot. Fixed: the skip and the ordering now expire separately. A look skips for 60 s and orders the page for `DRIFT_ORDER_MS` (10 minutes), sending no head once the skip has expired. A PostgreSQL test crosses 60 s between two scans of a full page.
3. Blocking: the HTTP-exhausted test built its own pool rather than going through `registerMatchSweep`. Fixed: it restarts the fixture with the registered sweep, holds a gated reader until every HTTP connection is held, and checks sessions under `intake-match-sweep`.
4. The design said no due request waits past `retry_after` plus 1 s. It now says a due request waits only for the running pass and the gap.

Mutations: no signal check after checkout (unit test fails), forgetting looks at 60 s (the new drift test fails), and the fixture wiring a sweep onto the HTTP pool (the registered test does not settle).

Impact check of the fixes:

- Readers of the drift memory's rows: `driftedLots` only. With a null head, `l.head IS DISTINCT FROM s.head` holds, so the lot is eligible, and `GREATEST(l.looked_at, …)` still orders it. Searched `driftMemory|DriftMemory|current()`: the sweep, `requestDriftedSearches` and the tests. The seeded sequence test's model compares heads too, and a null head never equals a row's head, so its model matches. Its ticks (up to 40 s each) cross both lifetimes.
- Siblings (same rule: a cancelled attempt sends nothing, and every started query is handled): the scheduler's other awaited call is the pass, which `stop()` awaits rather than refuses. The #840 sites are separate merged code.
- Order: in `answeredWithin` the query's handlers are now attached first, so a reply that arrives before refusal still resolves, and a refused promise ignores a later outcome.
- Set and clear: a memory entry is set on record and cleared only at `DRIFT_ORDER_MS`, read on each scan. The bound is the lots looked at in 10 minutes, fine for an in-process map.

### Code round 3 (GPT-6.2 Sol, 26c5fdc21): 2 blocking, 2 non-blocking, all fixed

The loop is not converging on one class. Rounds 1, 2 and 3 each found a phase that holds the listener's connection with no bound: a stalled LISTEN, a checkout that resolves after stop, and now a close the peer never acknowledges. The shared rule: every way the listener's connection ends finishes in bounded time without the server's help. Fixed by design rather than case by case. Every listener discard now goes through `discardClient` (`database.ts`), which releases the client and destroys its socket at once. A listener session has nothing to finish, so no path waits on the peer. The subscription unit tests check that each of its four ends (deadline, abort while pending, abort during checkout, close) destroys the socket.

1. Blocking: an idle listener whose peer stalled could keep the API alive after stop, because `release(true)` only half-closes. Fixed as above. The same gap in the other pools' `pool.end()` is merged code: filed as #847 (Medium) with `TODO(#847)` on `database().close`.
2. Blocking: the retry test accepted any retry after 1.5 s, so a 5 s delay passed. Fixed: the failed lot's next search must come 1.5 to 3.5 s after its failure. The fixture has two lots, so the test matches by lot.
3. A failed checkout in the HTTP-exhausted test stranded the held clients and the gate, which is why round 2's wiring mutation hung in teardown. Fixed: the gate's release is owned before the restart, and each client is owned as its checkout succeeds.
4. The page-order guarantee outlived the 10-minute ordering memory. The design now qualifies it: it holds while scans come less than 10 minutes apart, which a running sweep always meets.

Mutations: a retry armed 3 s late (the retry test fails at 5.0 s), and a discard that does not destroy the socket (all four subscription discard tests fail).

Impact check of the fixes:

- Readers of `closeClient`/`closeConnection` (`raw-output-storage.ts`): behaviour unchanged, since the socket destroy only moved into `destroySocket`. Searched `release(true)` in `src/processing/match`: only the listener, now through `discardClient`.
- Siblings: the #840 listeners and every `database()` pool follow the same rule and are merged code (#840, #847). The work connection closes after 5 s idle.
- Order: `discardClient` releases first, so pg-pool forgets the client before its socket goes, and the client's own `error` handler stays attached for a late error.
- Set and clear: the checkout-abort path now discards rather than returning the client, so the stopping pool keeps no idle listener candidate.

### Code round 4 (GPT-6.2 Sol, 3a82380a2): 2 blocking, 3 non-blocking, all resolved

1. Blocking, waiting on Mitch: if the database stops answering the work connection during a pass (for example the retry read) and the API is stopped, `stop()` waits on the pass without bound. This is the fourth case of one class: a database peer that stalls rather than fails can hold the sweep, or the whole API, at shutdown. Rounds 1–3 were the listener's phases, and #840 and #847 hold the merged-code cases. Asked Mitch whether to bound it once at the process (a shutdown deadline in `main.ts`), record it under #847, or bound each sweep call. Mitch chose the deadline. Fixed: `exitAfterDrainDeadline` (`drain-deadline.ts`) starts an unref'd 10 s timer when the web process begins draining. If the process is still alive then, it logs `web_drain_timed_out` and exits 1. That bounds a held pass and a half-closed socket alike. #847 now covers only the worker processes. Adversarial pass on the deadline: a normal drain longer than 10 s, such as a pass inside a slow InvenTree search's 30 s budget, is cut. A committed request stays unsettled and is picked up after restart, a cut transaction rolls back, and the web process sends no inventory writes. The dev supervisor ignores the exit code and would otherwise SIGKILL at 45 s. The timer is unref'd, so a drain that finishes exits 0 at once (the web SIGTERM test checks this, and a unit test checks `hasRef`). Mutation: without `unref` the unit test fails.
2. Blocking, fixed: the full-page test could pass on a second notification, because `moveQuietly`'s Part edit committed its own event. The Part is now made before the sweep starts, and the move commits in the same transaction as the one event (`quietEvent`'s `alongside`). Removing the full-page rule now fails it.
3. Non-blocking, filed: a listener whose peer goes silent with the socket still open is never detected, so the sweep stays on the 15 s fallback. Same class as 1. Filed as #849 (Medium) with `TODO(#849)` at the listener, as Mitch agreed.
4. Non-blocking, fixed: the HTTP-exhausted test joins every checkout (`allSettled`) before raising a failure, so a late checkout is still released.
5. Non-blocking, fixed: `ARCHITECTURE.md`'s health-fence paragraph says six connections are the HTTP pool's and points to the ledger for the total.

Impact check of the fixes: `quietEvent`'s new optional argument keeps every existing caller as it was (searched `quietEvent(`: all in `match-drift.integration.test.ts`, none pass it). `moveQuietly` is still used by the other drift tests. The architecture line has no other copy (searched "six database connections").

### Code round 5 (GPT-6.2 Sol, 92d4d91ec): no blocking findings under the agreed bar

1. and 2. Reported as blocking, recorded under the weak-test bar: nothing tests that `main.ts` arms the drain deadline, or that dev setup raises a retained web role from 6 to 8. The code is correct today, and a missing test blocks only when the defect it would miss exists now. Filed as #851 (Testing, Medium).
2. Non-blocking, fixed: `ARCHITECTURE.md`'s health-fence paragraph now names the separate one-connection pools for fences and projections, apart from the two-connection HTTP pool, and points to the ledger's eight.

The fix commit after this round changes only Markdown (`ARCHITECTURE.md` and this file), shown by `git diff --stat 92d4d91ec`.

### Merge with main: the table-ownership map (2026-12-14)

Departure from the plan. #813 landed the table-ownership map and its policy test on `main` while this PR was open. CI's Intake policy job failed on the merged tree: the changed drift query, the new head read and the new retry read are joined statements, and CI refuses any joined statement that does not replace a removed legacy one with the same tables. What moved:

- The drift query moved to `processing/match/match.repository.ts` as `driftedLots`, listed under `joined` in place of its legacy entry (same access and tables). It no longer joins `ui_stream`. The scan reads the heads of the streams that unexpired looks name with `streamHeads` (`db/stream.repository.ts`, `ui_stream` only) and passes a per-lot `skip` flag that `driftQueryLooks` works out. The query also returns each lot's `stream_id`, so the locked transaction reads its first head with the same `streamHeads`, by stream, without reading `capture_batch`.
- `nextRetryInMs` reads the scope's batch IDs through `capture/batch.service.ts` (over `capture/batch.repository.ts`) and the earliest due request with `earliestRetryInMs` in the Match repository.
- The removed `updated_at` bump's legacy entry is gone.

New gap: a commit between the head read and the drift query leaves a lot it made searchable skipped for that pass. Its event's notification sets `dirty`, so the next pass reads the new head (design, gaps list).

Impact check:

- Readers of `memory.current()`: the scan, and the drift unit and PostgreSQL tests. It now returns rows with `stream_id`, not JSON (`rg "memory\.current\(\)|driftMemory\("`: `commands.ts`, `drift-memory.test.ts`, `match-drift.integration.test.ts`, `sweep.ts` creates the memory only). All updated.
- Siblings of the head read: `rg "FROM public.ui_stream"` in `src` finds `streamHeads` and the existing writers in `db/authority.ts`, which this does not touch. The race test hooked the old text `AS looked_at`; it now hooks the `ui_stream` read, which only the in-transaction call makes on a checked-out client.
- Callers of `nextRetryInMs`: `sweep.ts` only. An empty scope returns undefined without a second query.
- Order: within the locked transaction, the head read is still the first statement. The scan's head read now runs before the drift query, on the pool.

Checks on the fix: `node tooling/data-layer/ownership.cjs check` (0 failures), `entries-shrink.cjs` against `origin/main` (no growth), intake policy tests 65 of 65, unit suite 1,229 of 1,229, `tsc`, eslint, prettier and `pnpm lint:readability` clean; PostgreSQL: `match-drift.integration` with `sweep.integration` 14 of 14, the sweep, backoff, retry and drift tests of `match.integration` 15 of 15. Mutations, each restored from a backup: the scan ignoring heads (6 drift tests fail) and the retry read finding no batches (the backoff test fails).

Adversarial pass: tried a stream whose row is gone (no head, so the look never skips, and the locked read throws `stream_missing` as before), a look whose skip expired (no head read for it), heads of several batches sharing a page, an empty memory (no head query), an archived batch's unsettled request (still counted, as before, since the batch-ID read keeps archived batches), and the counting test that a quiet scan opens no transaction (the head read runs on the pool, outside a transaction). Nothing found.

### Code round 6 (GPT-6.2 Sol, 93f730d59): no blocking findings

1. Non-blocking, fixed: the design said any batch event re-qualifies a skipped lot in the same pass; one committed after the head read does so in the pass its notification starts.
2. Non-blocking, added to #851: no test commits between the scan's head read and the drift query. The follow-up pass handles it, so under the weak-test bar it is not a defect now.
3. Non-blocking, fixed: the gaps list now says the retry read is two statements, and what a batch created between them does.

## Open items

- \#840: three other listeners send LISTEN with no client-side deadline (Medium).
- \#847: `pool.end()` can leave an idle socket whose peer stalls holding a worker's shutdown; the web process is bounded by its drain deadline (Medium).
- \#849: a sweep listener that goes silent without failing is never detected (Medium).
- \#851: no test covers the web drain deadline's wiring or the dev web role's raise to eight (Testing, Medium).

Final (2026-12-14): delivered in #837, merged as 510caa419. Tasks 1.1–1.3 were delivered in that PR's first commit and are checked here. Every open item above concerns merged behaviour and has its known issue. The follow-up, live updates recovering without polling every 2 s, is not yet planned.
