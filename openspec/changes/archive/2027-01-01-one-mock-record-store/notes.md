# Notes

## PR-A

Departures and surprises:

- The store is in `effects-fake.ts`, which already made the run's tables. PR-B names it.
- `fake_stock_detail.edited`, `fake_stock.barcode` and the request of every record but stock had no reader, so they are gone. `fake.stocks()` read the same rows as `fake.items()`, which stays and leaves out the seeds.
- Companies take one PK range, so an unseeded company from 12001 to 14000 now reads as a placeholder. Two cases that named 12999 as never made name 14999.
- `owned-fake` lists as InvenTree does. One Match test relied on the difference: it asked for category 999's parameters to get every one. A category below the generated PKs counts as known, so it asks for 14999.
- A seeded `part.part` parameter is stored as `part`, as a create's is.
- One day's files now list by PK in the direction asked for (design D8). Before, a create's uploads listed oldest first under `-upload_date`.
- Removed case: "a stock create whose details fail to store leaves no item". The item and its details are one insert now.
- Test queries that want only what a run made say so, by PK range, by `request_id` for stock, or by `bytes` for an upload.

Mutations: nine rules were broken one at a time, and the mock's tests caught eight. Deleting a manufacturer's company left its parts' supplier parts and nothing failed. A case covers it now.

Pre-review impact check:

- Readers: `git grep` for every removed table, view and helper finds only the check that refuses an older store. All 167 integration files, 76 unit files and 15 functional files that reach the mock ran.
- Siblings: each deletion and update in the mock was read against the list of tables in `effects-fake.ts`.
- State: the design's state table.
- Adversarial pass: a Part seeded again after its deletion, a company part whose company is seeded later, a seeded item tagged, keyed and deleted, and a development mock with the old tables.

## PR-A review round 1 (fresh independent reviewer, at `8b35763b`)

One behaviour finding, and false statements in the plan, the guide and two comments. All are fixed.

- Introduced, blocking: uploads listed newest first where they had listed oldest first, and nothing said so. Decided from InvenTree's source and pinned by two cases.
- Introduced: a Part seeded again after its deletion couldn't be deleted again. It can now, with a case. The adversarial pass had listed this and looked only at the read.
- Introduced: two functions took any text as a list path. They take the four paths again.

Impact check of the fixes: every reader of an attachment list's order is `newestAttachmentsPath`'s caller or a test. The other `deletePart` callers delete a Part once, or twice with nothing seeded between.

## PR-A review round 2 (same reviewer, at `a01299ff`)

Code and tests clean. Two sentences corrected, in these notes and in design D8.

## PR-B

- The mock's modules are in `tests/fixtures/mock-inventree/`. `inventory-fake.ts` and `mock-catalogue.ts` stay where they are: tests and `src/dev/fake-inventory.ts` enter through them, and neither is named for a version.
- The tests that replay recordings through the mock are `mock-inventree*.integration.test.ts`. The `*-recordings.test.ts` files test the recordings, so they keep the version in their names.
- Script-driven: every specifier was resolved from the file's old path and written from its new one. Comments and the guide were matched by file name.

Pre-review impact check: no old name is left outside archived changes and this one. Order: every file's imports are in the order they were, so the modules load as before, and none imports another in a cycle. State: none.

## PR-B review round 1 (same reviewer, at `ad744764`)

Code, paths, config and the guide clean. One sentence above and two in the PR body were wrong, and are corrected.

## Open items

- \#1329 (Pre-existing): a category whose parent isn't held reads as top level. This change keeps it.
- \#1888 (Pre-existing): a sequence test over its speed budget, seen in #1885's CI run.
