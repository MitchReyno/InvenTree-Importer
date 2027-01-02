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

### D2. A Part found by something not shown is still listed

InvenTree matches a Part by fields this page doesn't get. Ranking by what is shown would drop it, so the picker lists it after the ones it can rank. Other models have no such fields.

### D3. What tells records of one name apart

A location shows its path, and a Part its IPN and whether it is inactive.

### D4. One read at a time in each form

A read into the batch turns these forms off until it ends, so two picks can't be read together, and one flag for each form is enough.

An evidence group saves its location as soon as it is chosen. From the pick until that save is answered, the group counts as unsaved.

## State, authority and failure behavior

Nothing is stored beyond the observation, as for any other picked record.

## Verification strategy

- **Server:** the decoding of a Part and the request made as unit tests, and the search against the mock InvenTree with PostgreSQL.
- **Component:** each picker finds and gives a record the batch didn't hold, and the lot's form waits for it.
- **Browser:** the pickers by keyboard in a headless browser against the mock, in an isolated setup.

Core flows touched: None. What is stored and how it is saved don't change.

## Migration, rollout and recovery

None needed.

## Risks and open decisions

- **A large catalogue isn't loaded whole.** The picker says how much it has, and InvenTree's own search covers the rest, though not with a typing mistake.
- Open decisions: none.
