# Change proposal

## Problem and intended outcome

The slowest intake files spend most of their time forming the same batch. `session-continuation-groups.integration.test.ts` (307s, 16 cases) calls `formedBatch` once per probe, about five times in a case whose action is `none`. `lot-groups.functional.test.ts` (305s, 45 cases) and `stage-briefs.integration.test.ts` (217s, 41 cases) form a batch for almost every case. Each call migrates a database, starts a tool server and runs the lead.

The outcome is that a later `formedBatch` in the same process, with the same options, clones the sealed batch and skips the lead. The cases still see a private database. `lot-groups` and `stage-briefs` are then split so a second worker can take half, and shards are assigned by duration. Two cases that sit out a 45s budget after they have already failed use a short wait. Product behavior does not change.

## Change identity and linked items

- Canonical change name: `reuse-formed-batches`.
- Linked BI items: None. This is test runtime, requested to shorten CI, with no index item.

## Current behavior and evidence

Observed from the speed report of run 50220074784 and the helpers on `main` at `4de13319b`:

- `formedBatch` (`intake-server/tests/support/lot-pipeline.ts`) calls `processingFixture`, saves agent settings, seeds a capture, runs the lead and, with `stageInputs`, settles Match.
- `isolatedDatabase` already clones a migrated template with `CREATE DATABASE ... TEMPLATE`. That copy refuses while another session is connected to the source.
- `arrangeGroup` in `session-continuation-groups.integration.test.ts` calls `formedBatch` and then a scripted claim. The claim depends on the case. The lead does not.
- A blob store's bytes are files, not rows. `pg_dump` of one database would also drop grants (`--no-acl` in `tests/support/pg-tools.ts`).

## Scope and non-goals

In scope:

- Seal a cacheable `formedBatch` and clone it for the next call with the same options.
- One integration test that an edit on the first copy is absent from the second, and that the second still serves the batch.
- The description of that database in `intake-server/TESTING.md`.
- The malformed protected-host case passes a short `toolWorkerPeerWaitMs`. The guest already refuses; the case currently sits out the 45s default.
- The stale-slot case whose receipt never arrives passes a short `reapCheckMs`. Unset, the worker keeps the 45s budget.
- Split `lot-groups.functional.test.ts` and `stage-briefs.integration.test.ts` into two or three files. One file holds a worker for the whole run. A functional shard runs two files at a time.
- Assign shards by duration once those files are split. Vitest splits the sorted file list by count, so one long file still sets the shard.

Non-goals:

- Shrinking the 64-version stage preparation, the five large question-figure previews, or the 16 fresh-batch-start orders. Shrinking those means testing less.
- Changing what a case asserts, or the scripted group claim that still runs on each continuation copy.

## Reuse and dependency assessment

No external package applies. The clone has to be this server's test database, with its roles and grants.

| Option                                                                                                 | Goal fit and strengths                                                                                                          | Limitations                                                                                                | Evidence                                                      | Unknowns                                                                         |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `CREATE DATABASE ... TEMPLATE` after the lead, the same statement `isolatedDatabase` uses              | A file copy of the sealed batch. Grants are copied, then replaced by a new role per copy so connection limits stay as they are. | The source can have no sessions. Real image bytes live outside the database, so those calls do not use it. | `isolatedDatabase` in `tests/support/database.ts`, 2026-12-18 | A copy shares the source's media store id. The reused path does not write blobs. |
| `pg_dump` / `pg_restore` through `ownedPgTools`                                                        | Works while the source still has sessions                                                                                       | `--no-acl` drops grants, and a dump is slower than a file copy                                             | `tests/support/pg-tools.ts`                                   | —                                                                                |
| One shared fixture for every case, as `session-continuation.integration.test.ts` does for its 30 cases | No clone                                                                                                                        | Probes write. A later case would see the earlier write.                                                    | `session-continuation.integration.test.ts`                    | —                                                                                |

Recommended: clone with `CREATE DATABASE ... TEMPLATE`. It is the mechanism the suite already uses, and each case keeps a private database.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: the change preserves product behavior and adds no requirement.

## Impact and dependencies

Intake-server tests and the shard assignment. The clone is `formedBatch`, `processingFixture` and the test database helper. The two waits are one policy test and one worker env read, and the production defaults stay 45s. The split is the same cases in more files. No migration and no contract change.

## Open decisions and assumptions

Calls that pass `images`, a blob store, a fixture, or `beforeExamine` / `beforeLeadTurn` / `beforeMatch` keep forming their own database. The reused path assumes a sealed batch is determined by stage inputs, identify, the note, the profile and the lots per session.
