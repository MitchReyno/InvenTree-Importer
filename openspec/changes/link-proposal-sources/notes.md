# Implementation notes

PR-A records what each proposal rests on, in `processing_proposal_link`. Nothing reads the table yet: PR-B moves the staleness queries onto it.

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
