# Design assessment

## Context and grounding

[The proposal](proposal.md) has the evidence. The server half is one read that Match already makes. The page half is one picker in three forms.

## Goals and constraints

- The picker never chooses by itself, even when there is one mapping. It says there is one to choose.
- A failed read leaves the batch's own mappings choosable, and says so.
- A read for an earlier category or template never becomes the choice for a later one.
- InvenTree is only read.

## Decisions and alternatives

### D1. One route lists a category's own mappings

`GET /api/v1/batches/{id}/categories/{category_pk}/mappings` answers with each mapping's ID and its template's. It checks the batch and target as the catalogue routes do, before and after the read. Categories are read one at a time, because the template form can ask for many at once.

Mappings of other categories are dropped on the server. That covers both a parent's, which the save would refuse, and the whole list InvenTree gives for a category it doesn't have.

The read's bound is Match's, 100 with the parents' included. A category over it is answered as unavailable, and its mappings are still read by ID.

### D2. The picker asks only when it needs to

It asks once the category and template are both chosen, both exist in InvenTree, and the batch has no mapping for the pair. InvenTree allows one mapping per pair, so one the batch holds is the answer.

The answer is kept for a minute, like the catalogue's, and is stale when the target's catalogue changes.

### D3. Picking reads the mapping into the batch

The list may be out of date, so the mapping read must still be for the pair. Otherwise the earlier choice stays, the picker says why, and the list is read again.

The picker is keyed by the pair, so a change of category or template ends a read for the earlier one.

### D4. Reads in one form don't end each other

In Records, the template form can read two mappings at once, and both forms can read a template beside one. Capture's form is closed during any read. `useReadCount` tells the form of the first start and the last end. Each choice is added to the draft as it then is, so two that land together are both kept.

In Records the mapping picker is closed only while the template is being read, because the template decides what it lists.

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
