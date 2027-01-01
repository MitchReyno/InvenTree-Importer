# Change proposal

## Problem and intended outcome

The app feels slow and the database-backed tests are slow, and both have the same cause. `snapshot()` in `intake-server/src/capture/capture.service.ts` reads a whole batch with about 17 statements, each sent only after the last one's answer. Commands, page reads and image requests all build it, often more than once in a transaction, and some throw it away.

The outcome is the same answers from far fewer round trips to PostgreSQL. The product's behaviour does not change, apart from the two edge cases under [Scope](#scope-and-non-goals).

## Change identity and linked items

- Canonical change name: `reduce-batch-snapshot-queries`.
- Related changes: [`speed-up-intake-test-tiers`](../archive/2027-01-01-speed-up-intake-test-tiers/proposal.md) moves and shrinks test cases. It leaves production queries alone, so the two do not overlap. [`run-deep-tests-in-ci`](../archive/2027-01-01-run-deep-tests-in-ci/) changes which CI jobs run the tests.

## Current behavior and evidence

Measured on 2027-01-01 against a disposable PostgreSQL 17 with the CI test server's settings, over three integration files (`routes.start`, `brief.service`, `session-tools`; 44 cases):

- The snapshot was read 2,245 times, which is nearly half of the 82,512 statements sent.
- 1,423 of those reads repeated one already made in the same transaction. In 741 of them, that transaction had written nothing in between.
- Planning took about twice as long as execution (6.2 s against 3.0 s). The statements are small, so their number is the cost rather than their work.
- Naming every statement, so PostgreSQL could keep its plan, cut server CPU by about 5% and did not shorten the run. Connections are too short-lived to reuse plans.
- A round trip took 0.66 ms at the median from the Mac through Docker Desktop, and 0.2 ms inside the container.

In the app:

- Seven reads in `media/content.service.ts` built the snapshot only to check that the batch is in scope, so every thumbnail cost over 20 statements.
- HTTP requests share two connections (`src/main.ts`), so a page of thumbnails queues behind itself.

Not measured: the deployed app with real batches. The dev database had no batches.

## Scope and non-goals

In scope:

1. Callers that need only the scope check, the batch lock, the archived flag or the event stream stop reading the contents.
2. Media inputs, the source of most repeats, read the scope and subject IDs instead of the whole batch.
3. The snapshot's independent statements are pipelined: sent together, and answered in order.
4. More HTTP connections, only if measurements after 1–3 still show requests waiting for one.
5. Test-only: cheaper database clones, and a way to run named integration files beside PostgreSQL. Each is kept only if it measures faster.

Two edge cases change. A snapshot over its size limit, or one holding damaged stored data, used to refuse an image request, a media read or a background media step that never used the contents. Those now go ahead. Reading the batch is still refused.

Non-goals: caching a snapshot across transactions, rewriting the snapshot's SQL, prepared statements, and any change to what a snapshot holds.

## Reuse and dependency assessment

| Option and relevant version                | Goal fit and strengths                                                               | Limitations, risks and total adoption cost                                                                                    | Primary evidence and date checked                                                                                                                                                                                                                                      | Unknowns / proof of fit                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pg` 8.23.1 `pipeline: true` (from 8.16.3) | Same statements, types and order. One `Sync` per statement keeps each error separate | A minor upgrade of the driver every process uses. `client.activeQuery`, which statement cancelling reads, is deprecated there | [Changelog](https://github.com/brianc/node-postgres/blob/master/CHANGELOG.md), [pipelining guide](https://node-postgres.com/features/pipelining), [#3652](https://github.com/brianc/node-postgres/pull/3652), 2027-01-01. MIT; released 2026-08-08, patched 2026-09-30 | 14 snapshot statements on the migrated schema took 2.1 ms pipelined and 6.6 ms in sequence, in two runs |
| One statement returning JSON               | One round trip, no upgrade                                                           | Timestamps lose their type and large integers their precision in JSON, so every row mapping changes                           | `snapshot()` and its repositories, 2027-01-01                                                                                                                                                                                                                          | Not tried                                                                                               |
| `Promise.all` on `pg` 8.16.3               | No upgrade                                                                           | The driver still sends one statement at a time: 6.4 ms against 6.6 ms                                                         | Same prototype                                                                                                                                                                                                                                                         | Measured: no gain                                                                                       |
| Named prepared statements                  | Saves planning                                                                       | About 5% of server CPU, no shorter run                                                                                        | Same three files                                                                                                                                                                                                                                                       | Measured: not worth it                                                                                  |

Recommendation: reuse the existing code for 1 and 2, and upgrade `pg` for 3.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: no requirement describes how many statements a read takes, and every answer stays the same.

## Impact and dependencies

Affects `intake-server` (capture, media, processing, review, agent sessions, `db`), its test support and the `pg` version in `intake-server` and `e2e`. No migration, contract or frontend change.

## Open decisions and assumptions

- Whether task 4 is needed is decided from measurements after task 3.
- The test-only tasks are dropped, and the result recorded, if they do not measure faster.
