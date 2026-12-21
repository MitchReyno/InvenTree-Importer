# Change proposal

## Problem and intended outcome

Over the week to 2026-12-14 the app got slower and its requests timed out more often. That undid most of the gain from BI-028's live updates (#321, #336, #376). One cause is in the intake server's code: the API's Match sweep. Since #305 the sweep runs once a second for the life of the API process, on the web role's two HTTP connections. Since #799 made `/7` the default input version, it has had lots to work on.

A pass takes one of those two connections for each query and each transaction. When a lot's Capture binding has moved on but Examine has no identity for it yet, every pass locks that lot's whole batch: the capture snapshot, the batch row and the subject heads. It then bumps the lot's `updated_at` and leaves the lot drifted, so the next pass does the same again. HTTP requests then wait for a connection (the pool gives up after 3 s), and they queue behind the batch lock that the sweep holds. Capture edits take that same lock.

The outcome sought:

- The sweep no longer competes with HTTP requests for connections.
- It does not lock a batch again for a lot it has already found it cannot search, until something about that lot changes.
- When nothing changes it does no database work, and when work is committed it still starts within about a second.

The live socket falling back to 2 s polling is a separate cause, and the follow-up named under non-goals owns it.

## Change identity and linked items

The change is `isolate-match-sweep`. Its branches are `docs/isolate-match-sweep-plan`, `perf/isolate-match-sweep` and `docs/isolate-match-sweep-archive`. Subjects use `type(isolate-match-sweep): …`.

Linked BI items: none. This is a fix to merged behaviour from #305 and #799, not planned functionality. Related: [BI-028](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md) (`bi-028-push-agent-activity-live`), whose gains this protects.

## Current behavior and evidence

- `intake-server/src/main.ts:147-160` gives the web role six connections, its whole limit. Two are for HTTP (`database(url, 2)`) and one for live projections. Status fences, credential command replies and credential command locks have one each. `main.ts:273` registers the sweep on `db.pool`, the HTTP pool.
- `intake-server/src/processing/match/sweep.ts`: `MATCH_SWEEP_INTERVAL_MS = 1000`, driven by `setInterval`, one pass at a time. Each pass runs `requestDriftedSearches`, `departedRequests` (only while a settle failure is remembered) and `settlePendingSearches`.
- `intake-server/src/processing/match/commands.ts:302-361`, `requestDriftedSearches`:
  - It selects up to 50 lots whose `processing_match_binding(lot)` differs from `processing_match.binding`, oldest `updated_at` first.
  - For each batch it opens a transaction with `lockCaptureForInputs`. When `identityNow` gives nothing, it runs `UPDATE processing_match SET updated_at=now()` and `continue`s, so the lot stays drifted.
  - A row whose bindings differ as JSON but compare equal under `sameBinding` is also skipped without a write, and stays at the head of the order.
- `settle.ts`: due requests are `settlement IS NULL AND (retry_after IS NULL OR retry_after <= now())`. A failed request backs off `least(2^(attempts+1), 300)` seconds.
- Nothing notifies on `ui_event` inserts. Its only trigger is `event_immutable` (`migrations/0001_foundation.sql:74`). The figure render consumer (`media/figure-render-consumer.ts`) is the existing LISTEN-with-polling-fallback pattern.
- Observed on Mitch's machine (2026-12-14): host load 48 / 35 / 14 on 10 CPUs. The local database had 10 live Match rows and none drifted, so the hot loop was idle that day. The two-connection contention is shown by the code. No production trace measures it. This is an unverified share of the slowdown, not a measured one.

## Scope and non-goals

In scope:

- The sweep gets its own pool of two connections, opened by the API. One is held for LISTEN and the other does the sweep's work.
- The web role's connection limit goes from six to eight in every development and test setup that runs the API. Retained development namespaces are raised the same way, and the connection ledgers are updated.
- A statement-level trigger on `ui_event` sends one notification per committed transaction that appended events. The sweep wakes on it, at most once a second. It falls back to a 15 s interval, or to the next failed request's `retry_after` when that is sooner. It goes back to a 1 s interval while its listening connection is lost.
- The sweep remembers, in memory, each drifted lot it looked at under the lock and left unsearched, with its batch's event stream head read before the decision. It leaves the lot out of the drift query until that batch commits another event or 60 s pass. The `updated_at` bump goes.

Non-goals:

- Live updates recovering instead of polling every 2 s. That is a separate frontend and live-route change, planned next. Its live route could listen on the same notification channel.
- Host load from other processes. Moving the sweep out of the API process.
- Changing Match's requirements, search, settlement or backoff.

Compatibility: no stored shape changes, so no rows need removing. The migration adds a trigger and a function. A deployment needs `max_connections` room for two more API connections; the deployment `intake_api` role has no connection limit.

## Reuse and dependency assessment

No new dependency. Everything needed is in the stack:

- PostgreSQL `LISTEN`/`NOTIFY` (PostgreSQL 17, the server in `tooling/inventree-dev/compose.yaml`). Checked 2026-12-14 against the [NOTIFY documentation](https://www.postgresql.org/docs/17/sql-notify.html): a notification is delivered only when its transaction commits, and identical channel-and-payload notifications within one transaction are folded into one.
- `pg` notifications on a held client, as `figure-render-consumer.ts`, `credential-command-channel.ts` and `provider-status-channel.ts` already use them.
- `database()` in `src/db/database.ts` for a named pool.

| Option and relevant version                                                                        | Goal fit and strengths                                                                                                                                            | Limitations, risks and total adoption cost                                                                                                                        | Primary evidence and date checked                            | Unknowns / proof of fit                                                 |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Own pool, `ui_event` trigger NOTIFY, in-memory skip keyed on the batch's stream head (recommended) | Takes the sweep off HTTP connections. Wakes on commits from any process, including the processing worker's Examine publishes. Idle cost is zero. No stored state. | Two more web-role connections. A wake for every event-appending commit, capped at one pass a second. The skip memory is lost on restart, which costs one recheck. | `figure-render-consumer.ts`; PG 17 NOTIFY docs, 2026-12-14   | Trigger-function privileges at fire time, checked by the migration test |
| Own pool, keep the 1 s interval                                                                    | Smallest change. Fixes the contention.                                                                                                                            | Still runs a pass every second when idle. The hot loop moves but stays.                                                                                           | `sweep.ts`                                                   | —                                                                       |
| Wake only on in-process calls                                                                      | No migration.                                                                                                                                                     | Misses requests committed by the processing worker (`stable-identity.ts`) and by other API processes, so it still needs fast polling.                             | `stable-identity.ts:255-265`                                 | —                                                                       |
| Persist an "unsearchable binding" column                                                           | Survives restarts.                                                                                                                                                | New stored state. Every writer of `binding` must clear it, or the lot is skipped wrongly after its binding returns to an earlier value.                           | `state.ts` `requestSearch`, `adoptBinding`                   | —                                                                       |
| A job queue (DBOS workflow or pg-boss)                                                             | Durable wake-ups.                                                                                                                                                 | Heavy for one periodic scan. It moves the sweep's ownership, and pg-boss is a new dependency.                                                                     | `@dbos-inc/dbos-sdk` already in `intake-server/package.json` | Not pursued                                                             |

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `.openspec.yaml` sets `skip_specs: true`. [processing-match](../../specs/processing-match/spec.md) says that a search runs outside the transaction that requested it, that a committed request still runs after a restart, and that a drifted lot is searched again. All of that stays true. No requirement states when the sweep runs or which connections it uses; those are architecture, recorded in `intake-server/ARCHITECTURE.md`.

## Impact and dependencies

- Intake server:
  - `processing/match/sweep.ts` and `commands.ts`.
  - `main.ts`.
  - One migration, `0076`.
  - The dev role setup: `src/dev/readonly-setup.ts`, `src/dev/setup.ts`, and the test fixtures that create a web role and run the API.
- Docs: `intake-server/ARCHITECTURE.md`, `intake-server/src/processing/ARCHITECTURE.md` (the sweep's "every second"), `intake-server/README.md` (the ledger), `tooling/deployment/README.md` (connection sizing and the migration note).
- No contract, frontend or agent change. No prerequisites.

## Open decisions and assumptions

- Assumption: the 15 s fallback, the 1 s minimum gap and the 60 s skip expiry are proportionate; the design gives the reasons. Mitch can change them without changing the plan.
- Assumption: the extra two connections fit the development server's 120. The ledger takes them from the 15 kept for tests and admin, since the test tiers moved to their own server.
