# Design assessment

## Context and grounding

[The proposal](proposal.md) has the evidence. The server half is one read that Match already makes. The page half is one picker in four forms.

## Goals and constraints

- The picker never chooses by itself, even when there is one mapping. It says there is one to choose.
- A failed read leaves the batch's own mappings choosable, and says so.
- A form never saves a mapping it doesn't list for the category and template, and says when a choice stops being listed.
- A read for an earlier category or template never becomes the choice for a later one.
- InvenTree is only read.

## Decisions and alternatives

### D1. One route lists a category's own mappings

`GET /api/v1/batches/{id}/categories/{category_pk}/mappings` answers with each mapping's ID and its template's. It checks the batch and target as the catalogue routes do, before and after the read. The template form can ask for many categories at once, so two are read at a time. Those waiting are held once per category, which bounds them by the categories asked for. A failed or slow read doesn't hold up the next one. A read under way isn't shared with a later request, since it may have missed a change.

Mappings of other categories are dropped on the server. That covers both a parent's, which the save would refuse, and the whole list InvenTree gives for a category it doesn't have.

The read's bound is Match's, 100 with the parents' included. A category over it is answered as unavailable, and its mappings are still read by ID.

### D2. The picker asks only when it needs to

It asks once the category and template are both chosen, both exist in InvenTree, and the batch has no mapping for the pair. InvenTree allows one mapping per pair, so one the batch holds is the answer.

The answer is kept for a minute, like the catalogue's, and is stale when the target's catalogue changes.

### D3. Picking reads the mapping into the batch

The list may be out of date, so the mapping read must still be for the pair. Otherwise the earlier choice stays, the picker says why, and the list is read again.

The picker is keyed by the pair, so a change of category or template ends a read for the earlier one.

### D4. Reads in one form don't end each other

In Records, the template and move forms can read two mappings at once, and each form can read a template or category beside one. Capture's form is closed during any read. `useReadCount` tells the form of the first start and the last end. Each choice is added to the draft as it then is, so two that land together are both kept.

In Records the mapping picker is closed only while the template or category above it is being read, because that decides what it lists. A mapping's read that ends with a newer template's or category's is left out of the draft.

### D5. One lookup decides what is listed and what is saved

Each form looks its choice up in the list its picker shows: `linkChoices`, or `mappingsFor` in the template form, which takes no drafts. Both go by the batch's latest read of a mapping. A choice that isn't in that list stays in the draft, the picker says it no longer fits, and the save waits until the operator chooses again. In "Move to category", dropping the parameter also settles it.

Capture's form sends a Part whole, and a save the server refuses because the batch moved on is planned again on the newer batch. So `partSpecFromValues`, which builds every save of that form, makes the same check on the batch it is given. A Part saved with a mapping that has since changed has to be given another, or lose that parameter, before Capture saves it. Records still changes its other fields one by one.

The server still accepts a mapping by the read that was named, not its latest one. That is a separate issue (#1964).

Rejected: clearing the choice. The operator wouldn't know it had gone.

## State, authority and failure behavior

Nothing is stored beyond the observation, as for any other picked record.

## Verification strategy

- **Server:** the filter and the refusal as unit tests, and the route against PostgreSQL with replies shaped as InvenTree's recorded ones.
- **Component:** each form finds and saves a mapping the batch didn't hold. The picker's own test covers what it lists, when it asks, failed and late reads, and a change of pair.
- **Browser:** the forms by keyboard in a headless browser against the mock, in an isolated setup.

Core flows touched: None. What is stored and how it is saved don't change.

## Migration, rollout and recovery

None needed.

## Risks and open decisions

- **A category with over 100 mappings, parents' included, can't be listed.** The picker says InvenTree can't be read, and the mapping can still be read by its ID.
- Open decisions: none.
