# Design assessment

## Context and grounding

The Match sweep belongs to the intake server's Processing area (`src/processing/match/sweep.ts`). The API registers it in `main.ts:273`. The sweep has three jobs:

1. Request searches for lots whose Capture binding has drifted (`requestDriftedSearches`, `commands.ts:302`).
2. Settle committed requests (`settlePendingSearches`, `settle.ts:792`).
3. Report failure runs.

It is a durability net. Commands and workers commit search requests in their own transactions, and the sweep is the only thing that runs them.

This is a moderate change: one process's scheduling and connections, one migration with no stored shape, and a role limit. The architecture stays the same; the sweep stays in the API process. The existing patterns are enough:

- `figure-render-consumer.ts` for LISTEN with a polling fallback.
- `failureRun` for logged failure and recovery.
- `raiseConnectionLimit` for retained development roles.

## Goals and constraints

From the [proposal](proposal.md):

- The sweep never uses the HTTP pool.
- An idle sweep does no database work between fallbacks.
- A committed request still starts within about a second of commit.
- A lot found unsearchable is not locked again until something about it changes, or until the skip expires.

Constraints:

- [processing-match](../../specs/processing-match/spec.md) "Match waits are recorded" still holds: a committed request still runs after a restart.
- "Match state follows the lot's Capture binding" still holds: a drifted lot is searched again.
- The web role stays within a stated limit.
- No stored-shape change.

## Decisions and alternatives

### The sweep's own pool of two

The sweep's pool is `database(url, 2, MATCH_SWEEP_APPLICATION)`, with the application name `intake-match-sweep`. `registerMatchSweep` takes the connection string, not a pool. It opens the sweep's pool itself on `onReady` and closes it after `preClose`, and the search reads (`matchSearch`) use that pool too. Because `main.ts` and the test fixture call the same function, the HTTP pool can't be passed to the sweep by mistake.

| Web role connection                 | Before | After |
| ----------------------------------- | ------ | ----- |
| HTTP requests                       | 2      | 2     |
| Live projections                    | 1      | 1     |
| Status fences                       | 1      | 1     |
| Credential command replies (LISTEN) | 1      | 1     |
| Credential command locks            | 1      | 1     |
| Match sweep: LISTEN                 | —      | 1     |
| Match sweep: work                   | —      | 1     |
| Role limit                          | 6      | 8     |

Of the two, the listener holds one from start to stop. The work runs on the other, so the sweep's code must never hold one client while asking the pool for another. Today it doesn't: every transaction callback in `commands.ts`, `settle.ts` and `search.ts` uses only its `client`. A test with a pool that allows one work connection proves it.

Rejected:

- One connection for both LISTEN and work. A pool of one cannot both hold a listener and serve work, and a raw held client would need every sweep function rewritten to take a client.
- Sharing the credential command reply listener. It couples two features' lifetimes and failure handling.

### Waking on committed events

Migration `0076_ui_event_notify.sql` adds a plpgsql function `notify_ui_event()`. It runs `PERFORM pg_notify('bench_ui_event', '')` and `RETURN NULL`. The trigger `ui_event_notify` calls it `AFTER INSERT ON ui_event FOR EACH STATEMENT`, and `EXECUTE` is revoked from `PUBLIC`.

PostgreSQL delivers the notification only when the transaction commits, and folds repeats within a transaction into one. So each commit that appended events produces exactly one wake, whichever process or role committed it.

Every path that creates sweep work appends an event in the same transaction:

- Capture edits that rebind a lot.
- `requestSearch` callers, which append `processing_changed`.
- Examine's publish: `onLeadIdentity` in `stable-identity.ts`, called from the propose tool's transaction in `agents/tools/handlers.ts:3035`, which appends events.

Task 2 audits every `requestSearch` caller and every writer of a binding input, and records the result in `notes.md`. A path that doesn't append an event is still caught by the fallback.

Rejected: in-process wake calls (they miss the processing worker) and a narrower trigger on `processing_match_search` (it misses binding drift, which has many writers). Notifying on every event over-wakes during agent activity, so the scheduler caps passes at one a second. That is today's rate, and today it is spent on polling.

### Scheduling

The scheduler is a small loop in `sweep-schedule.ts`, separate from the database and driven by an injected `Clock` (`src/time/clock.ts`), so it can be tested with a manual clock. It runs a pass:

- At start, immediately, in 1 s polling mode while the first LISTEN is pending. Once LISTEN succeeds the sweep switches to waking on notifications and runs a catch-up pass, so nothing committed before the subscription is missed and a slow LISTEN doesn't hold back restart catch-up.
- When a notification arrives.
- When the fallback timer fires: 15 s, or sooner when a failed request's `retry_after` comes due.
- Every 1 s while the listener is lost, as today.

It keeps these rules:

- One pass at a time.
- A notification during a pass marks the sweep dirty, and another pass follows.
- Passes start at least 1 s apart.
- After each pass the sweep reads the earliest `retry_after` among this actor's, target's and context's unsettled requests. A request with none, or one already past, counts as due now. The next pass is set to the sooner of that and 15 s, and never less than 1 s after the last start. So a backlog of due requests, including one left after a pass whose settlements all failed and appended no event, runs at one pass a second, as today.
- A drift scan that filled its page (`LIMIT 50` rows returned) or a pass that failed schedules the next pass at the 1 s gap. Otherwise a page of unsearchable lots, which commits no event, would leave a searchable lot behind it waiting for the fallback. Today's `updated_at` rotation reaches that lot within a second, and this keeps that.
- A skip entry's expiry doesn't wake the sweep. The expired lot is rechecked at the next pass, at most 15 s later.

A productive pass appends `processing_changed` and wakes the sweep again. The next pass finds nothing new unless more work arrived, and a pass that requests and settles nothing appends no event. So self-wakes stop after one extra pass.

Listener loss: an `error` event on the held client, or a failed `LISTEN`, including one with no answer after 5 s (a stalled socket raises no error of its own). `pg-pool` removes its idle error handler on checkout, so the handler goes on the client itself, attached before `LISTEN`, as in `figure-render-consumer.ts`. Loss and `stop()` share one release-once path. Reconnecting is one tracked background attempt, started on the fallback and never awaited by the scheduler, so 1 s polling carries on while a checkout or `LISTEN` is slow. `stop()` waits for that attempt and releases any client it acquired after the stop. The sweep:

1. Logs `match_listen_failed` once, through `failureRun`.
2. Releases the client as broken.
3. Polls every 1 s.
4. Tries to LISTEN again on each 15 s fallback.
5. Once a LISTEN succeeds, logs `match_listen_recovered` and runs a pass.

`stop()` cancels the timer, aborts any listen attempt and awaits it and the running pass, and releases the listening client as broken, so a subscribed session never returns to the pool.

Values: 15 s for the fallback covers a lost notification. Losing a notification without losing the connection is not expected, so this is a backstop. 1 s for the gap is today's interval, and 60 s for the skip expiry is below.

### Skipping lots already found unsearchable

`requestDriftedSearches` gets an optional `skip` argument, which the sweep's runs own: a map from lot to `{head, until}`. Inside the locked transaction, a drifted lot can be left unsearched because `identityNow` gives nothing, or because `sameBinding` finds the bindings equal. When it is, the function returns the lot with `head`, the batch's event stream head (`ui_stream.head` for `capture_batch.stream_id`). The sweep records it with the time it looked.

The key is the stream head, not the bindings, because whether a lot can be searched depends on more than its two bindings. `identityNow` also reads the capture snapshot, the lot's draft and its confirmed identifiers, Examine's proposals and the Match row. In round 2, a Review draft edit made a lot searchable while leaving both bindings unchanged. Every committed change to a batch appends to that batch's stream in the same transaction, and `appendEvent` advances the head. That covers Capture edits, Review moves, Examine's and Research's publications and Match's own requests. So an unchanged head means nothing the decision read has changed.

The head is the transaction's first read, before `lockCaptureForInputs` and the deciding reads. A change that commits after it has a later head, and so re-qualifies the lot. The cost is a lot rechecked once more than needed, never one hidden.

The skip has two separate jobs, each with its own rule:

- **Whether to look again.** The scan first reads the current head of each stream an unexpired look names (`streamHeads`, a `db` repository read of `ui_stream`), then passes the memory to the drift query as a jsonb array of lot, `skip` and when it was last looked at. `skip` is true only while the look is unexpired and its stream's head still equals the recorded `head`. An event the head read sees brings the lot back in the same pass; one committed after that read brings it back in the pass its notification starts. The heads are read in their own statement so the drift query names only Capture's and Match's tables, which `table-ownership.json` lists as the joined read it replaced. A commit between the two reads advances the head after it was read; its notification starts another pass, which reads the new head.
- **Which lots fill the page.** The page is ordered by `GREATEST(last_looked_at, m.updated_at), m.lot_id`, where `last_looked_at` comes from the memory. "Looked at" means locked and decided, whether or not a search was requested. This is today's rotation: the old bump set `updated_at` to the time the sweep looked. `GREATEST` (which ignores a NULL) keeps a newer Match write, such as a search that settled and drifted again between scans, from being overridden by an older look. Now that time is kept in memory instead of written. Re-qualified lots, however often their batch commits, go behind lots that have waited longer. So each lot in a fixed set of N eligible lots is reached within ⌈N/50⌉ passes, whatever events arrive, while scans come less than 10 minutes apart. A lot drifting later doesn't overtake one that has waited longer. A caller that passes no memory gets one page in `updated_at` order and no rotation. Test helpers that loop until drained (`tests/support/lot-pipeline.ts`, the validation and stage-preparation helpers) pass one memory per drain and continue while the page was full.

The `updated_at` bump goes: its only reader was the drift query's order, and the memory's last-looked-at time now gives that order.

Round 3 showed why the two jobs must stay apart. With exclusion as the only rotation, same-batch events re-qualified 50 unsearchable lots on every pass, and they kept a searchable 51st lot off the page.

The memory keeps an entry for each lot looked at, searched or not, for 10 minutes after its last look. For the first 60 s it skips the lot while its head is unchanged; after that it only orders the page, so a lot whose skip expired during a slow pass goes back behind the lots that have waited longer, not ahead on its old `updated_at`. It is bounded by the lots looked at in the last 10 minutes. A process paused for longer loses the ordering too, and an earlier page can come back ahead once; nothing in a running sweep leaves 10 minutes between scans.

Trade-off: while a batch is busy, for example with agent activity appending events, its unsearchable drifted lots are rechecked on each pass, at most once a second and at most 50 a pass. That is today's rate, confined to active batches; a quiet batch is not locked again.

Expiry is a backstop for a write that changes a deciding input without appending an event; none is known. Such a lot is found within 75 s: the 60 s expiry plus a fallback of up to 15 s. The memory is in the process, so a restart costs one recheck per such lot.

Rejected: keying on the two bindings (round 2: misses draft and identity inputs), and a persisted column. Every `binding` writer (`requestSearch`, `adoptBinding` and others) would have to clear it, or a binding that returns to an earlier value is skipped wrongly. Also rejected: an unlocked identity pre-check, which still reads a full capture snapshot on every wake.

## State, authority and failure behavior

No persisted state is added. The sweep's in-memory state:

| Field        | Meaning                                                                                                                               | Set by                              | Cleared by                                              | Read by                                   | Invariant                                                                                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listener`   | The held client subscribed to `bench_ui_event`, or none while lost                                                                    | Start and each successful re-LISTEN | Loss (released as broken) and `stop()`                  | Scheduler: wake source and poll interval  | While none, the sweep polls every 1 s                                                                                                                                                                                  |
| `dirty`      | A notification arrived since the current pass started                                                                                 | Notification handler                | Start of the next pass                                  | Scheduler after a pass                    | A commit notified during a pass is always followed by a pass                                                                                                                                                           |
| `lastStart`  | When the last pass started                                                                                                            | Pass start                          | —                                                       | Scheduler                                 | Passes start at least 1 s apart                                                                                                                                                                                        |
| `nextRetry`  | Earliest `retry_after` of unsettled requests in scope, with none or a past value counting as now                                      | End of each pass, from the database | Each pass's read                                        | Fallback timer                            | A due request waits only for the running pass to finish and the 1 s gap; the 15 s fallback never holds it                                                                                                                                              |
| `skip`       | Each drifted lot looked at under the lock: the batch stream head read before the deciding reads, an expiry, and when it was looked at | `requestDriftedSearches` result     | Skip: 60 s after the last look. Entry: 10 minutes after it | The drift query: exclusion and page order | A lot is skipped only while its batch's stream head is unchanged since before the decision, and for at most 60 s. The page takes least-recently-looked-at lots first, including after a skip expires, so a drifted lot is reached within ⌈N/50⌉ passes while scans come less than 10 minutes apart (a running sweep scans at least every 15 s) |
| Failure runs | Today's scan and settle runs, plus the listen run                                                                                     | Pass outcomes; listener loss        | Recovery                                                | Logs                                      | One `failed` per run until its `recovered`                                                                                                                                                                             |

The gaps between calls in a pass, and what can land in each:

- **Between the drift query and the batch lock.** A binding change or a search request can land here. The locked recheck (`lockMatch`, `searchPending`, `sameBinding`) is unchanged and decides from fresh reads, and the skip records the stream head read first in that transaction, not anything from the query. A change committed after that read advances the head and re-qualifies the lot.
- **Between the end of a pass and the wait.** A notification here sets `dirty`, so it is not lost. The handler is attached for the listener's whole life, not per wait.
- **Between the head read and the drift query.** A commit here can make a skipped lot searchable while the scan still skips it. Every such writer appends an event, so its notification sets `dirty` and the next pass, after the 1 s gap, reads the new head.
- **Between the settle pass and the `nextRetry` read.** A new failure there is included, because the read runs after the pass. The read is two statements: the scope's batch IDs from Capture, then the earliest due request of those batches. A batch created between them is left out of that pass's retry; its creation appends an event, so the next pass reads it.
- **Listener loss during a pass.** The pass finishes on the work connection. The scheduler then switches to 1 s polling.
- **Stop during a wait or a pass.** The wait is aborted and the pass awaited. The listener is not released while a pass is running, since that pass doesn't use it.

Authority: the trigger runs as whichever role inserts the event, and `pg_notify` needs no privilege. The function's `EXECUTE` is revoked from `PUBLIC`, as for the other functions. Whether PostgreSQL checks `EXECUTE` when a trigger fires is verified by test before relying on it: an app role inserting an event must still commit. The payload is empty, so no data leaves through the channel. Any role connected to the database may `LISTEN` on it, and it learns only that some event was committed.

## Verification strategy

- **Scheduler unit tests** (`sweep-schedule.test.ts`, with a manual clock and fake pass and listener adapters):
  - A pass at start after LISTEN.
  - A notification during a pass leads to one more pass.
  - A burst of notifications leads to passes 1 s apart.
  - An idle sweep runs no pass before 15 s.
  - A `retry_after` due in 3 s brings the next pass forward.
  - A request already due after a pass that appended no event leads to another pass 1 s later.
  - Listener loss switches to 1 s polling and logs once; re-LISTEN recovers, logs once and runs a pass.
  - `stop()` during a wait and during a pass.
  - A seeded random sequence of these events checks the invariants in the table after every step, with the seed printed on failure.
- **Drift sequence test** (PostgreSQL, seeded): random steps over two batches, with up to 120 drifted lots. Steps are: make a lot unsearchable, make it searchable through a draft or identity change, commit an unrelated event to either batch, settle, and run a pass. After each pass it checks two things. Every lot in a fixed eligible cohort that has been searchable and drifted for ⌈|cohort|/50⌉ passes has had a search requested, and no lot is overtaken by one that drifted later. A lot whose batch committed nothing since it was looked at was not locked again within 60 s. Events can also be injected between the head read and the snapshot read.
- **PostgreSQL tests** (`match.integration.test.ts`):
  - A drifted lot with no identity is locked once and then skipped, with no `updated_at` write. It is searched again in the same pass once its binding changes, and rechecked after expiry.
  - More than 50 such lots don't starve a searchable one.
  - A `sameBinding` case.
  - The restart test keeps passing on its own pool.
  - A commit from another connection wakes a running sweep within the gap, measured on the pool and not the clock.
  - A sweep on a pool of two settles requests, which proves no nested acquisition.
  - Isolation: with every HTTP pool connection held by the test, a sweep settles a request whose search reads local tables (identity notes, contribution, competing lots), and the sweep's backends show `application_name = 'intake-match-sweep'` during the pass.
- **Migration test:** an app role's event insert commits, and a listener on another connection receives one notification per transaction. The schema and grant checks that compare functions and triggers are updated.
- **Process tier:** the API starts and serves under each fixture's raised role. Run `live-bounds-process.functional`, `capture-process.functional`, `vm-agent-drain-workers.functional` and the other `main.ts` child files found in task 4 individually, and leave the full tiers to CI.
- **Manual evidence for the PR:** `pg_stat_activity` on a `pnpm dev` stack, sampled during a pass, shows the sweep's connections under `intake-match-sweep`. The work connection closes after 5 s idle. This is synthetic data; it does not measure Mitch's original slowdown.

## Migration, rollout and recovery

- `0076` adds a function and a trigger, so no rows change. The startup migration check refuses a build whose migrations don't match the database, as usual.
- Development setup raises existing web roles to 8 with `raiseConnectionLimit`; new namespaces are created at 8.
- Test fixtures: every role that a `main.ts` child runs under allows the child's 8, plus any sessions the parent test opens on that role at the same time. Known sites are `tests/support/capture-process.ts` (4 today, child only), `tests/support/processing.ts` (`api` at 4, the VM drain tests run `main.ts` under it while the parent's 4-connection pool is open), `tests/support/manual.ts` and `tests/support/dev-legacy.ts` (6). Task 4 finds the rest by search.
- Deployment: the `intake_api` role has no limit, so `max_connections` needs two more for each API process. `tooling/deployment/README.md` says so, with the migration note.
- Rollback: an earlier build refuses the newer schema at startup, as for any migration. Dropping the trigger is a manual DDL step outside the app. No external effects.

## Risks and open decisions

- The trigger adds a NOTIFY to every event-appending transaction. NOTIFY takes a brief global lock at commit. At this app's commit rate that is negligible; it is not measured under heavy write load.
- Over-waking during agent activity is capped at one pass a second, today's rate, so it can't be worse than today. Narrowing the wake source is left until a measurement shows a need.
- The 60 s skip expiry could delay a lot whose identity appears through an unknown path that requests no search. Mitigation: the expiry, and the locked recheck is unchanged.
- A database peer that stalls rather than fails is bounded at the web process, not per call. The web process exits 10 s after its drain begins (`drain-deadline.ts`, `web_drain_timed_out`), however a held pass or a half-closed socket would otherwise keep it alive. A listener that goes silent while its socket stays open is not detected: the sweep stays on its 15 s fallback (#849). Workers' pools have the same shutdown gap (#847).
- No open decisions for Mitch.
