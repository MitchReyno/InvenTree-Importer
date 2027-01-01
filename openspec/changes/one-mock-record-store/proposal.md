# Change proposal

## Problem and intended outcome

The mock InvenTree keeps each kind of record twice: what a test seeds in `fake_match_*` tables, and what a run creates in tables of its own ([#1220](https://github.com/MitchReyno/InvenTree-Importer/issues/1220)). Views join the pairs for lists, and every update, deletion and check has to remember both halves. Reads that forgot one caused #1049, #1140, #1141 and #1357.

The outcome is one table for each kind of record. A seed is an insert with a chosen ID, and a create is an insert without one. A contributor adding a read or a write names one table.

## Change identity and linked items

- Canonical change name: `one-mock-record-store`.
- Related change: `remove-effects-plan-4` (archived) left the mock with one InvenTree behaviour, which this one builds on.
- Related issues: #1220 is fixed by PR-B. #1329, a category whose parent isn't held, stays open.

## Current behavior and evidence

On `main` at `6c13cecc`:

- Seven pairs of tables hold seeded and created Parts, manufacturer parts, supplier parts, parameters, attachments, stock and companies. `inventree-1.5.0-records.ts` joins six of them in `fake_listed_*` views, and the catalogue module joins companies in a seventh.
- Three of a run's record types share `fake_supported`, and two share `fake_record`, each as a `family` with a JSON body.
- A stock item's details and tags are in two more tables that only a created item can have, so a seeded item's detail read answers 501.
- `deletePart` names eleven tables. `storeValue` updates a parameter in both of its tables.
- `inventory-match-lists.ts` takes a set of tables from each behaviour.
- About 40 test files read or change these tables directly.

## Scope and non-goals

In scope:

- One table for each kind of record, made by one module, for both behaviours.
- One list code path for both behaviours.
- Tests that name a table.
- The mock's files named for what they hold, not for InvenTree 1.5.0.

Non-goals:

- No change to what the mock answers for a record a run created, except the order of one day's files (design D8). The recordings stay the guard.
- No new modelled request.
- The `owned-fake` behaviour stays. Match's tests seed partial records that InvenTree's rules would refuse.
- Flags a test puts on any Part, seeded or not (locked, virtual, not purchaseable, a default location) keep their own tables. They were never split.

Rows that must be removed first: the mock inventory of a `pnpm dev` app set up before this change. Its tables have the old shape, and the records its batches wrote are only there. The mock refuses to start on it, and removes nothing. Start with a fresh `INTAKE_APP_STATE`. An app on a real or local InvenTree isn't affected.

## Reuse and dependency assessment

External research doesn't apply: this is test support over PostgreSQL, which it already uses.

Alternatives:

- Keep the pairs and make each read use a view, as now. Rejected: a view can't be written, so updates and deletions still name both halves, which is where most of the branches are.
- One `fake_record (model, pk, body jsonb)` table for everything. Rejected: lists filter and sort on typed columns, and a table for each kind lets PostgreSQL check them.
- Run a real InvenTree in tests. Rejected earlier: it can't inject the faults the executor's tests need, and starts in minutes.

## Capabilities

None. Nothing the app does changes, so the change skips specs.

## Impact and dependencies

- `intake-server/tests/fixtures`, the tests that name its tables, and `src/dev/fake-inventory.ts`.
- Open PRs: #1853 edits the pickers and the fixtures README, and #1721 edits `mock-catalogue.ts` and the README. Whichever merges second resolves the conflicts. PR-B, which renames files, goes last for that reason.

## Open decisions and assumptions

None.
