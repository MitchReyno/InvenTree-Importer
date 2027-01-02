# Search InvenTree for a lot's Part, location and supplier

## Problem and intended outcome

In the form that edits a lot or its Part, opened from Review, the location, supplier and existing Part can be chosen only from records the batch has read. In a new batch the operator has to find each record's ID in InvenTree and read it by hand. The location for a Part's lots and for an evidence group are the same.

After this change each of those pickers finds the record in InvenTree by name or ID, and reads it into the batch when picked, as the pickers for a new Part do.

## Change identity and linked items

- Canonical change name: `search-inventree-for-a-lot`.
- Fixes #1850.
- Related changes: `search-inventree-companies-and-templates` and `list-category-mappings` gave the pickers of a new Part the same search. `edit-saved-values-one-way` plans how edits are kept, and doesn't change which records a picker lists.

## Current behavior and evidence

- `ReferenceField`, `CaptureContextFields` and `AssignedLocationField` list `batch.observations` only.
- The catalogue routes serve locations and suppliers, and not Parts. Match already reads InvenTree's Part list with the same transport.
- InvenTree's own Part search also covers fields the list doesn't show here, such as keywords and manufacturer part numbers.

## Scope and non-goals

In scope: the five pickers named above, and Parts as a model of the catalogue routes.

Not in scope:

- The batch's default location and supplier, which search already. They share the list, so they also gain what InvenTree finds by something the page doesn't show.
- Refusing a location that holds only other locations (#1537). It can be chosen today by its ID, and is as easy to find now as any other.
- The fields that read a record by its ID. They stay, for when InvenTree can't be searched.

## Reuse and dependency assessment

No package applies. `RecordPicker` and the catalogue routes are reused, and no second picker is added.

Rejected:

- **Showing only active Parts.** An inactive Part can hold stock in InvenTree, and its ID can be read today. It is marked inactive instead.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-records`
- `capture-reference-selection`

## Impact and dependencies

One more model on the read-only search and candidate routes, each with and without a batch. The client level doesn't change, because nothing is saved differently. A location's observation also stores its path, which needs migration 0137.

## Open decisions and assumptions

None.
