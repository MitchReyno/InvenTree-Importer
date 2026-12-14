# Implementation and delivery tasks

## Plan context

Change `isolate-match-sweep`. See the [proposal and reuse assessment](proposal.md) and the [design](design.md). No spec delta (`skip_specs: true`): Match's requirements are unchanged. No linked BI item.

## Completion and commit ordering

Verify each action, check it and stage the `tasks.md` update with the commit that does the work. Review, CI and merge actions stay unchecked until they happen. Record departures, the review rounds and their pre-review impact checks in [notes.md](notes.md).

## Task map and dependencies

Tasks 1 and 2 are independent. Task 3 uses both. Task 3.5.5 needs the processing fixture's role budget from task 4.2 first. Task 4 follows task 3. Task 5 runs last for the delivery PR, and task 6 after it merges.

## PR delivery map

- **Plan PR.**
  - Contents: this plan.
  - Base and branch: base `main`, branch `docs/isolate-match-sweep-plan`.
  - Subject: `docs(isolate-match-sweep): plan the Match sweep's own connections and wake-ups`.
  - Gates: plan review rounds until clean, then merge.
- **Delivery PR: tasks 1–5.**
  - Contents: the migration, scheduler, skip memory, pool wiring, role limits and docs. They ship together: the pool needs the higher role limit, and the scheduler needs the trigger.
  - Base and branch: base `main`, branch `perf/isolate-match-sweep`.
  - Subject: `perf(isolate-match-sweep): run the Match sweep on its own connections and wake it on commits`.
  - Gates: fast suite, the individual PostgreSQL and process files named below, impact analysis, review rounds until clean on the exact head, green CI including the full intake tiers.
- **Sync-and-archive PR: task 6.**
  - Base and branch: base `main`, branch `docs/isolate-match-sweep-archive`.
  - Subject: `docs(isolate-match-sweep): archive`.

## 1. Notify on committed events

Outcome: each committed transaction that appends `ui_event` rows sends one `bench_ui_event` notification. Type: migration. Acceptance: design, "Waking on committed events".

- [ ] 1.1 RED: in a PostgreSQL test, a listener on one connection receives exactly one notification for a transaction that inserts two events as the app role, and none for a rolled-back one. It fails for lack of the trigger.
- [ ] 1.2 GREEN: add `migrations/0076_ui_event_notify.sql`, with the function, `REVOKE ALL … FROM PUBLIC` and the statement-level trigger. Confirm the app role's insert commits with `EXECUTE` revoked.
- [ ] 1.3 Update any schema, grant or migration-list checks that enumerate functions or triggers, and run those test files individually.

## 2. Skip lots already found unsearchable

Outcome: the drift scan locks a lot it cannot search once per binding pair and expiry, with no `updated_at` write. Type: behaviour. Acceptance: design, "Skipping lots already found unsearchable".

- [x] 2.1 RED: in `match.integration.test.ts`, with a drifted lot that has no identity, two calls with one skip map lock the batch once (counted through the pool) and leave `updated_at` unchanged. Expected failure: a lock and a write on every call.
- [x] 2.2 GREEN: `requestDriftedSearches(pool, config, limit, skip?)`. It reads the batch's stream head as the transaction's first statement, returns the lots left unsearched with that head, filters on unexpired entries in SQL against the current head, and drops the `updated_at` bump.
- [x] 2.3 Cover these cases:
  - [x] 2.3.1 A binding change re-qualifies the lot in the same call.
  - [x] 2.3.1a The round 2 sequence: a lot whose correction settled is moved to a draft with no confirmed identifiers and skipped. Then the same identifiers Match searched are added to the new draft. The next call searches it, though neither binding changed. With no further edits, the skip still holds.
  - [x] 2.3.1b A commit to the batch landing between the head read and the snapshot read (injected by holding the lock order in the test) re-qualifies the lot on the next call.
  - [x] 2.3.2 Expiry rechecks it.
  - [x] 2.3.3 Fifty unsearchable lots ahead of one searchable lot, with a same-batch event committed between every pass: the searchable lot is requested on the second pass, and unchanged lots are not locked again once the events stop.
  - [x] 2.3.4 A `sameBinding`-equal lot is skipped.
  - [x] 2.3.5 A search request from another path clears the drift.
  - [x] 2.3.6 Callers without a memory get one page in `updated_at, lot_id` order and no rotation. The doc comment says so.
  - [x] 2.3.8 A lot that is searched, settles and drifts again between two scans orders by its newer `updated_at`.
  - [x] 2.3.9 The looping test helpers in `tests/support/lot-pipeline.ts`, `match-validation.integration.test.ts` and `stage-preparation.functional.test.ts` pass one memory per drain and continue while the page was full.
  - [x] 2.3.7 An event on another batch leaves the skip in place.
- [x] 2.3a Order the page by `GREATEST(last_looked_at, m.updated_at), m.lot_id`, from the memory passed to the query. Deterministic test: a previously skipped lot becomes searchable just before a full page of newer, never-looked-at lots drifts. It is taken on the next pass.
- [x] 2.3b Add the seeded drift sequence test from the design's verification strategy, printing the seed and steps on failure.
- [x] 2.4 Report whether the drift scan filled its page, for the scheduler.
- [x] 2.5 Audit every `requestSearch` caller and every writer of an input `identityNow` or `processing_match_binding` reads, for an event appended to the batch's stream in the same transaction, and record the result in `notes.md`.

## 3. Wake-driven scheduler on the sweep's own pool

Outcome: the sweep listens, runs passes by the design's rules and uses only its own pool. Type: behaviour. Prerequisites: 1, 2. Acceptance: design, "The sweep's own pool of two", "Scheduling", and the state table.

- [x] 3.1 RED: add `sweep.test.ts` scheduler tests, including 1 s polling and a pass while the first LISTEN is held pending, a catch-up pass once it succeeds, a full drift page and a failed pass each leading to a pass 1 s later, with injected timers and fake pass and listener adapters, covering each case in the verification strategy. Add a seeded random sequence test of the events notify, pass end, retry due, listener lost, re-LISTEN and stop, checking the state-table invariants after each step and printing the seed and sequence on failure.
- [x] 3.2 GREEN: separate the scheduler from the pass. It uses the listener with a persistent notification handler, the `dirty` flag, the 1 s gap, and a fallback at the sooner of 15 s and the next `retry_after`. A client-level `error` handler goes on before `LISTEN`, with one release-once path for loss and stop. Reconnecting is one tracked background attempt that `stop()` owns, tested with a deferred reconnect and a stop before it resolves. Losing the listener means 1 s polling, the `match_listen_failed` and `match_listen_recovered` runs, and re-LISTEN on the fallback. `stop()` aborts the wait and awaits the pass.
- [x] 3.3 Add the earliest-`retry_after` read (none or past counts as now), run after each pass, and pass the skip map from `matchSweepRuns`.
- [x] 3.4 `registerMatchSweep` takes the connection string and opens `database(url, 2, MATCH_SWEEP_APPLICATION)` itself on `onReady`, closing it after `preClose`. `main.ts` and `tests/support/processing.ts` both call it.
- [x] 3.5 PostgreSQL:
  - [x] 3.5.1 A commit from another connection wakes a running sweep without waiting for the fallback.
  - [x] 3.5.2 A sweep on a two-connection pool settles requests.
  - [x] 3.5.3 The restart test passes.
  - [x] 3.5.5 With every HTTP pool connection held, a sweep settles a request that reads local tables, and its backends carry `intake-match-sweep`.
  - [x] 3.5.6 `pg_terminate_backend` on the listener while idle: the sweep logs one `match_listen_failed`, keeps settling at 1 s, and recovers.
  - [x] 3.5.7 Fifty unsearchable drifted lots ahead of one searchable lot: the running sweep requests the searchable lot's search within about 2 s, with no further commits.
  - [x] 3.5.4 Run `match.integration.test.ts` and the other files that call the sweep individually.

## 4. Web role limit and docs

Outcome: every setup that runs the API gives the web role 8 connections, and the docs match. Type: configuration and docs. Prerequisite: 3.

- [x] 4.1 Create the web role at 8 in `src/dev/readonly-setup.ts`, and raise existing web roles to 8 in development setup with `raiseConnectionLimit`.
- [x] 4.2 Give every role a `main.ts` child runs under the child's 8 plus the parent's concurrent sessions on it: `tests/support/capture-process.ts`, `tests/support/processing.ts` (`api`), `tests/support/manual.ts`, `tests/support/dev-legacy.ts`, and every other site found by searching for `main.ts` child launches and `CONNECTION LIMIT`. Record each match and its decision in `notes.md`.
- [x] 4.3 Run individually `live-bounds-process.functional`, `capture-process.functional`, `vm-agent-drain-workers.functional`, the other child files from 4.2, and the dev connection-limit test.
- [x] 4.4 Update the docs:
  - `intake-server/ARCHITECTURE.md`: the connection list and the sweep's description.
  - `src/processing/ARCHITECTURE.md:107`.
  - The README ledger: namespaces +2 each, tests and admin 15 → 11.
  - `tooling/deployment/README.md`: two more API connections, and migration `0076`.
  - Check every claim against the code.

## 5. Delivery gates

- [x] 5.1 Run `pnpm test`, the intake typecheck and lint, and the individual PostgreSQL and process files from tasks 1–4. Record the commands, results and SHA in the PR body.
- [x] 5.2 Manual: on a `pnpm dev` stack, `pg_stat_activity` shows two `intake-match-sweep` connections, and no sweep queries on the HTTP pool while idle. Put the output in the PR body.
- [ ] 5.3 Impact analysis per commit. Push a draft PR, run review rounds on the exact head until a round finds nothing new, then mark it ready.
- [ ] 5.4 Green CI, including the intake database jobs. Merge.

## 6. Sync and archive

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked, finishing or asking about any that are not.
- [ ] 6.2 Run the overlap check. There are no delta specs to sync (`skip_specs`).
- [ ] 6.3 Record final open items in `notes.md`, each with its known issue where it concerns merged behaviour.
- [ ] 6.4 Archive the change and update links to it.
