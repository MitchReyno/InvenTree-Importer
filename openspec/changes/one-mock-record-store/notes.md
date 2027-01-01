# Notes

## PR-A

Departures and surprises:

- The store is in `effects-fake.ts`, which already made the run's tables. PR-B names it.
- `fake_stock.edited`, `fake_stock.barcode` and the request of every record but stock had no reader, so they are gone. `fake.stocks()` read the same rows as `fake.items()`, which stays and lists only what a request or `addItem` made.
- Companies take one PK range, so an unseeded company from 12001 to 14000 now reads as a placeholder. Two cases that named 12999 as never made name 14999.
- `owned-fake` lists as InvenTree does. One Match test relied on the difference: it asked for category 999's parameters to get every one. A category below the generated PKs counts as known, so it asks for 14999.
- A seeded `part.part` parameter is stored as `part`, as a create's is.
- Removed case: "a stock create whose details fail to store leaves no item". The item and its details are one insert now.
- Test queries that want only what a run made say so, by PK range, by `request_id` for stock, or by `bytes` for an upload.

Mutations: nine rules were broken one at a time, and the mock's tests caught eight. Deleting a manufacturer's company left its parts' supplier parts and nothing failed. A case covers it now.

Pre-review impact check:

- Readers: `git grep` for every removed table, view and helper finds only the check that refuses an older store. All 167 integration files, 76 unit files and 15 functional files that reach the mock ran.
- Siblings: each deletion and update in the mock was read against the list of tables in `effects-fake.ts`.
- State: the design's state table.
- Adversarial pass: a Part seeded again after its deletion, a company part whose company is seeded later, a seeded item tagged, keyed and deleted, and a development mock with the old tables.

## Open items

- \#1329 (Pre-existing): a category whose parent isn't held reads as top level. This change keeps it.
