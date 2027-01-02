# List InvenTree's category mappings in the forms that need one

## Problem and intended outcome

InvenTree lets a Part use a parameter template only when its category is mapped to that template. Four forms ask for that mapping and list only those the batch has read. In a new batch the list is empty until the operator looks up the mapping's ID in InvenTree and reads it by hand, even though the category and template beside it can now be searched by name.

After this change each form finds the mapping in InvenTree once its category and template are chosen, and reads it into the batch when picked.

## Change identity and linked items

- Canonical change name: `list-category-mappings`.
- Fixes #1849 and #1954.
- Related changes: `search-inventree-companies-and-templates` and `search-inventree-from-bulk-record-forms` gave the pickers beside these ones their search, and left mappings out. `edit-saved-values-one-way` later moves the Records forms onto one way of saving. It keeps their pickers.

## Current behavior and evidence

- `NewParameter`, `TemplateEditor` and `PartEditor`'s "Move to category" list `mappingsFor(batch, …)`. `PartCreationFields` lists every mapping the batch has read, whatever it maps, and keeps a choice when its category or template changes (#1954).
- A mapping can be read again after InvenTree gives it another category or template. The batch keeps both reads, and a form that looks its choice up among all of them saves the old one.
- InvenTree can't search mappings by name, so the catalogue routes don't serve them.
- Match already reads a category's mappings in one bounded request (`list_category_parameters`). InvenTree answers it with the mappings of parent categories too, and with every mapping there is for a category it doesn't have.
- The server accepts only a mapping of the Part's own category (`contracts/src/records.ts`), so a parent's can't be used.

## Scope and non-goals

In scope: a route that lists one category's own mappings, and a picker that uses it in the four forms. A chosen mapping that no longer fits its category and template holds the save in each.

Not in scope:

- A lot's own pickers in Capture (#1850).
- Creating a mapping. Records drafts one where it can already.
- The form that reads any record by its ID. It stays, for when InvenTree can't be listed.
- Choosing the mapping for the operator.

## Reuse and dependency assessment

No package applies. Match's read, the batch's read of one record and the shared picker are reused. The part of `CataloguePicker` that reads a picked record moves to a hook that both pickers use.

Rejected:

- **Reading the mapping with the template, unasked.** It saves a click, but stores a record in the batch the operator didn't choose.
- **Listing mappings through the catalogue search.** They have no name to search, and a list of them all would be long and mostly for other categories.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-reference-selection`

## Impact and dependencies

One new read-only route and its client method. The client level doesn't change, because nothing is saved differently. No stored state.

## Open decisions and assumptions

None.
