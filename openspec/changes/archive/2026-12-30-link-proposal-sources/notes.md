# Implementation notes

PR-A records what each proposal rests on, in `processing_proposal_link`. PR-B moves the staleness queries onto it.

## Changes to the plan

- **2026-12-29T17:46+11:00, task 1 (PR-A):** The description of what a proposal keeps is in `intake-server/src/processing/ARCHITECTURE.md`, not the server guide the task named. The ownership map is `table-ownership.json`.

## Unexpected challenges

- **2026-12-29T17:46+11:00, task 1:** The check that lists every place an output's contract can name a source also found `observation_id` in InvenTree references. That is an observation of a catalogue record, not evidence, so the check names the reference fields it leaves out. It also leaves out the pictures an Images recipe or a question shows, and the lot values a Research output relies on by reference.

## Decisions made during implementation

- **2026-12-29T17:46+11:00, task 1:** The API, runner and agent-writer roles can all publish a proposal, so all of them can write its links. The grants test checks that the two privileges match for each role, and that no role changes a link.
- **2026-12-29T17:46+11:00, task 1:** The `0111` migration test keeps a proposal through its migration, so it now stops before this one.

### Impact check and adversarial pass before round 1

- **Every insert of a proposal** (`git grep` for `INTO processing_proposal(` and `addProposal(`): one in the app, `handlers.service.ts`. Three test inserts stay raw, because their values name no source, or are older shapes only migration tests use: `job-rows.ts`, `agents/schema.integration.test.ts` and `records/fills.service.integration.test.ts`. `research-datasheet.ts` moved to the shared insert.
- **Order:** the proposal and its links are written by one call on the caller's transaction, so neither can be kept without the other. The links go in before the stale and match rows, as nothing reads them.
- **A citation repeated** in one output, or named both as relied on and cited, gives one row for each relation. The unique key would otherwise refuse the publish.
- **An empty list of links** can't happen: the contract requires at least one relied-on source, and none of those is a web page.
- **Statement size:** an insert has at most five parameters a row, and PostgreSQL takes 65,535. The contract caps relied-on sources at 200 and markings at 100. The shortest cited source is about 145 bytes and the tool server takes 1 MiB a call, so at most about 7,500 rows and 38,000 parameters.
- **Wipe:** the plan `pnpm dev:wipe-batches` makes for a migrated database includes the table, with no conflict.
- **Migration number:** #1565 merged first with `0112`, so this one became `0113`, and later `0120`.

### Round 1, at `2291430d`

One reviewer, and no blocking defect in the code. All four findings are fixed:

- The migration checked for proposals without a lock, so one being published at that moment was let through without links. It now waits for that publish and then refuses. A test holds a publish open and saw the migration pass before the lock was added.
- Two reasons in the notes above were wrong: why three test inserts stay raw, and the smallest source.
- The check of the contract found ids by a list of names. It now finds them by the id's format.

**Impact check of the fixes.** `CREATE TABLE … REFERENCES` already took the same lock later in the migration, so nothing new is blocked, only earlier. The lock can't stop an app that is still running afterwards from publishing without links, so the PR says to stop the app first even when the database holds no proposal. No other migration or test reads the changed text.

### Round 2, at `efd8b55a`

A fresh reviewer found nothing blocking and confirmed the fixes from round 1. Two things followed:

- `main` was merged in, and the migration renumbered from `0112` to `0113`. `research-datasheet.ts` keeps the shared insert with `main`'s imports.
- The check of the contract compared the objects that name a source, so a second id added to one of them would have been missed. It now compares each field, and the Examine fixtures refer to every kind of source.

**Impact check of the merge and fixes.** `main` added no insert of a proposal and didn't change the proposal contract, and its `0112` doesn't touch proposals. Only two tests name the migration. Removing one kind of reference from the fixtures fails the contract check, which names each missing field.

### Round 3, at `25ce6293`

A fresh reviewer read only what the merge changed and found nothing blocking. The impact check above was missing, and is added.

### Before merging

`main` moved on while the owner decided about the wipe, and took `0113` to `0119`. The migration is now `0120`, the first number no open pull request claims. The output formats a proposal can have didn't change, and `main` added no insert of a proposal.

## PR-B

- **2026-12-30T14:43+11:00, task 2, listing the queries again:** `main` had gained `selectProposalsOnPastSets`, which also reads a proposal's sources and moves with the rest, and `selectReliesOnMovedOutcome` had become the fragment `movedOutcomeSql`. No other query takes sources from JSON.
- **2026-12-30T14:43+11:00, task 2:** The walk down from a proposal no longer filters by batch. Publication accepts a relied-on proposal only from the session's own job or its pinned ones, so both ends are always in one batch.
- **2026-12-30T14:43+11:00, task 2:** `selectProposalsOnPastSets` and the broken-basis check asked the same question of an observation set, so they share `pastSetSql`.
- **2026-12-30T14:43+11:00, task 2:** The unit fakes change only the text they recognise a query by, with two exceptions the plan implies: the fake of `selectProposalsOnFields` no longer adds the level below, and `selectProposalsBuiltOn` has one parameter fewer.

**Plans before and after** (task 2.6), on PostgreSQL 16 with 33 lots, 198 proposals and about 4,500 sources, median of nine runs:

| Query                              | Before  | After  |
| ---------------------------------- | ------- | ------ |
| `selectProposalsBuiltOn`, all lots | 85.7 ms | 0.5 ms |
| `failingSql`, the whole batch      | 13.4 ms | 2.9 ms |
| `failingSql`, one proposal         | 1.3 ms  | 2.2 ms |
| `selectProposalsCitingEvidence`    | 8.9 ms  | 1.1 ms |
| `selectProposalsOnObservations`    | 7.6 ms  | 1.2 ms |
| `selectProposalsCitingProposals`   | 5.1 ms  | 0.9 ms |

One proposal is slower while the table is small, because PostgreSQL then scans it. With 40,000 and 400,000 further links it uses the index and takes as long as before.

### Impact check and adversarial pass before round 1 of PR-B

- **Which relations each query asks about:** leaving a lot, one level down, a set and the walks read `relied`; a correction adds `marked`; removed evidence reads all three; replaced notes read `relied` and `cited`. Each that could find a source named another way has a case for it. A proposal or a set can only be relied on.
- **Every reader of a proposal's sources:** a search of `intake-server/src` outside tests finds none left in `relies_on->'sources'`, `$.**.sources`, `$.datasheet.version` or `$.markings`. `relies_on->'fields'` and `relies_on->'values'` stay, as they are not links.
- **`selectProposalsOnFields` lost its second level:** its one caller passes the rows to `supersede`, which marks them stale and then cascades to the same proposals with the same reason. Every caller of `fieldsSuperseded` outside tests reads only `notified`.
- **Types:** ids were compared as text and are now uuids. Every caller passes ids from the database or the contract, so none can fail the cast.
- **Proposals without links:** the migration refuses a database that holds one, and the three raw test inserts name no source a query follows.

### PR-B round 1, at `ece391b1`

One reviewer, and no blocking defect in the code. They ran the old and the new queries against the same 24 random databases, 1,728 comparisons, and found no difference. All five findings are fixed, none of them in code that runs:

- Three sentences were inaccurate: which queries have a case for a source named another way, what reads `version`, and what the staleness queries still read from the sealed value.
- `table-ownership.json` had been reformatted. It is written by `ownership.cjs generate` again.
- These notes left out a change to a fixture: `job-rows.ts` now leaves the lot off an Examine job, which the database requires.

## Open items

None was introduced by this change. PR-B fixed [#1218](https://github.com/MitchReyno/InvenTree-Importer/issues/1218).

- [#1525](https://github.com/MitchReyno/InvenTree-Importer/issues/1525) (Pre-existing): a set's earlier observations aren't kept. The links record a set by its lot and version, so they don't lift this.
- About twenty queries this change didn't touch still spell out "not stale" themselves. `notStaleSql` is there for the next change that edits one.
