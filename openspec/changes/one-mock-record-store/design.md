# Design assessment

## Context and grounding

Medium complexity, no production code except the development mock's start. The risk is a test that passes for a new reason: seeded and created records now share a table, so a query meant for one sees both.

## Decisions and alternatives

### D1. A table for each kind of record

`fake_part`, `fake_manufacturer_part`, `fake_supplier_part`, `fake_parameter`, `fake_attachment`, `fake_stock`, `fake_company`, `fake_location`, `fake_category`, `fake_category_parameter`, `fake_template` and `fake_selection_entry`. One module makes them all, whichever behaviour runs.

Columns are typed, as the seeded tables' were. A stock item's details and tags become columns of its row.

Each `pk` a create fills has a default, so a create leaves it out and a seed gives it. The defaults start where they do now (`FIRST_PKS`), and a seed in that range is still refused. That keeps one useful fact: a PK at or above the first one was made by a create. Tests that want only a run's records ask for that.

Parameters and both kinds of company part keep one shared sequence. Companies get one range where they had two, because which one a company got depended only on the fields its create sent.

### D2. One table of deletions

`fake_deleted (model, pk)` replaces a table each for Parts, locations and catalogue records. It is still needed: a PK below the generated range that nobody seeded reads as an existing record until a test deletes it.

### D3. Two views stay

A manufacturer or supplier part's list row shows its company's name. A company the mock holds gives its own name, so a rename shows. A seed may name a company nobody seeded, and then the name the seed gave is used. `fake_listed_manufacturer_part` and `fake_listed_supplier_part` say that once. The second also joins the pack size.

### D4. Both behaviours use one list code path

`owned-fake` listed from its own tables and left out what only the InvenTree behaviour kept. With one store both list the same rows in the same shape. Where a Match test relied on the difference, the recorded reply decides.

### D5. A seeded stock item can be read

Its row now has every column a detail read needs, so the read answers instead of 501. A seed has no creation time, which InvenTree allows. An attachment's seed has no file, so its detail read still gets 501.

### D6. The development mock refuses an older store

`pnpm dev` makes the mock's tables once, at first setup. Starting on tables of the old shape would fail on a missing table, with nothing to say why. `startFakeInventory` checks for them and stops with `mock_inventory_outdated`.

Rejected: dropping the old tables and making new ones. The app's batches would then name records the mock no longer has.

### D7. Files are renamed in a second PR

Renames and edits in one PR hide the edits. PR-B only moves files.

### D8. Files list by day, then by ID

InvenTree keeps an upload's date, not its time, and breaks a tie by PK in the direction asked for (`InvenTreeOrderingFilter`, InvenTree/filters.py). The mock listed every upload as sent now, and broke the tie the other way. A row now keeps when it was sent, so the order had to be decided, and it follows the source. The app asks for the newest first when it looks for a file it sent, and goes through the page until one matches. So the order decides which candidate it checks first, and which of two identical files it takes: now the later one, as on InvenTree.

## State, authority and failure behavior

Test support state, in a test's own database or the development mock's:

| State                        | Meaning                                    | Set by                                                                        | Cleared by                 | Read by                          | Invariant                                                         |
| ---------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------- | -------------------------- | -------------------------------- | ----------------------------------------------------------------- |
| A record table's row         | InvenTree holds this record                | A seed, a create, or someone adding one                                       | Its deletion, or a cascade | Every read, list and check of it | One row for each record. A PK in the generated range had a create |
| `fake_stock.details`, `tags` | What the item's create and `PATCH`es store | A seed, a create, someone adding an item, a receipt, a detail or tags `PATCH` | The item's deletion        | Stock and barcode replies, lists | The batch a list shows is the one a read shows                    |
| `fake_deleted`               | This PK was deleted                        | `deletePart`, `deleteOwnRecord`, `deleteCatalogue`                            | Never                      | Checks that a record is missing  | A deleted PK never reads as a placeholder                         |

## Verification strategy

- Core flows: None. No production behaviour changes.
- The mock's replay tests compare every recorded reply with its answer, and are the main guard.
- Every integration and functional file that uses the mock runs, by file, before review.
- New tests: one rule each for what can now go wrong or right (a seeded item is read, updated and deleted as a created one; a renamed company shows on a seeded part; the outdated store is refused).
- Each test query that named one half of a pair is checked for whether it now sees more rows.

## Risks and open decisions

- A test that counted a run's rows could count seeds too. The PK range tells them apart.
- Match's tests may rely on `owned-fake` answering less than InvenTree. Each case is decided on its own and listed in the notes.
