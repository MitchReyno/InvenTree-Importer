# Design assessment

## Context and grounding

[The proposal](proposal.md) has the evidence. The pickers and their rules for slow, failed and late answers exist. This change uses them in more places.

## Goals and constraints

- The picker never chooses by itself. Enter picks only what is highlighted.
- A failed or slow search says so, and the batch's own records can still be chosen.
- A form doesn't save while a pick is being read, and the page counts the pick as unsaved.
- InvenTree is only read.

## Decisions and alternatives

### D1. Parts are one more catalogue model

`part` joins the models of the catalogue search and candidate routes, with a Part's IPN and whether it is active. The bounds are the others'.

### D2. A record found by something not shown is still listed

InvenTree matches records by fields this page doesn't get, such as a Part's MPN, a location's tags or a company's website. Ranking by what is shown would drop them. They are listed after those whose own text matches, and before near spellings InvenTree didn't find.

A number typed for anything but a Part still finds only its ID and names that hold it, and a location the batch holds by its path, as a held category is. So no record found by something not shown takes the place of an ID. The record with that ID leads any other whose name or IPN is the number.

### D3. What tells records of one name apart

A location shows its path, and a Part its IPN and whether it is inactive or virtual.

That must last once the batch has read them, when only the batch's own copy is listed. A location's observation now keeps its path, as a category's does. A Part's IPN and state come from the loaded list or the search, so they are missing only while InvenTree can't be searched or for a Part beyond the loaded list. Keeping them too would need more columns for little.

### D4. One read at a time in each form

A read into the batch turns these forms off until it ends, so two picks can't be read together, and one flag for each form is enough.

An evidence group saves its location as soon as it is chosen. From the pick until that save is answered, the group counts as unsaved. The batch isn't followed meanwhile, and an agent can write to it during the read. The save then goes again on the newer batch, unless this group's location is what changed since the pick.

## State, authority and failure behavior

One stored field gains a model:

| Field                                    | Meaning                         | Set by                              | Cleared by                               | Read by                    | Invariant                                   |
| ---------------------------------------- | ------------------------------- | ----------------------------------- | ---------------------------------------- | -------------------------- | ------------------------------------------- |
| `capture_observation.path` of a location | Its path in InvenTree when read | The read that makes the observation | Never; a later read is a new observation | Pickers' labels and search | Shown only, and it never makes a plan stale |

## Verification strategy

- **Server:** the decoding of a Part and the request made as unit tests, and the search against the mock InvenTree with PostgreSQL.
- **Component:** each picker finds and gives a record the batch didn't hold, and the lot's form waits for it.
- **Browser:** the pickers by keyboard in a headless browser against the mock, in an isolated setup.

Core flows touched: None. A location's observation stores its path, which is only shown.

## Migration, rollout and recovery

Migration 0137 lets a location's observation hold a path. Locations read before it show none until they are read again.

## Risks and open decisions

- **A large catalogue isn't loaded whole.** The picker says how much it has, and InvenTree's own search covers the rest, though not with a typing mistake.
- Open decisions: none.
