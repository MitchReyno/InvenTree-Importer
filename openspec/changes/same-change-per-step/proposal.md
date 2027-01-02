# Change proposal

## Problem and intended outcome

A round keeps asking about a change nobody wants any more, and can stop asking about one somebody does:

- A change the operator cleared or replaced, or one a later round went without, asks for good ([#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505)). So does a step for a lot split or merged since.
- A later round that sets another value for the same parameter, or adds another number for the same company, counts as having taken up the first change, though nobody sent it ([#1717](https://github.com/MitchReyno/InvenTree-Importer/issues/1717)).

Both need one answer to what makes two steps the same change, and which lots still want one.

## Change identity and linked items

- Canonical change name: `same-change-per-step`.
- Related changes: `round-asks-while-needed` (archived), which left this to a change of its own.

## Current behavior and evidence

- `plansAgain` (`intake-server/src/review/round-outcomes.service.ts`) matched steps by operation key, which names the Part and the parameter or company but not the value, number or destination.
- `nothingLeft` (`intake-server/src/review/nothing-left.service.ts`) counted every lot of the Part as one a step could be for.
- The page worked out a step's lots again by itself (`lotsOf` in `frontend/src/changes/way-on.ts`).

## Scope and non-goals

In scope: when a step counts as taken up by a later round, when it needs nobody, and which lots Added names for it.

A purchase order's steps, and a supplier part with a number the app makes up for an order, are judged as before this change. [#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951) owns them.

Out of scope: what is written to InvenTree or when, what a lot's claim is, an answer that a step was done by hand ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)), and sent names that get re-read from a deleted record ([#1459](https://github.com/MitchReyno/InvenTree-Importer/issues/1459)).

## Reuse and dependency assessment

External packages don't apply. It reads the confirmations, selections and lineage that Capture and Media already keep.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: when a round needs the operator.

## Impact and dependencies

Contracts, intake server and frontend. No migration and no change to a write. One new response field on a run's steps, `wanted_by`. No write answers with a run's steps, so the client level stays.

## Open decisions and assumptions

None.
