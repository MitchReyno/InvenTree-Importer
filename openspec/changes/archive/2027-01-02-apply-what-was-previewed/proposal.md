# Change proposal

## Problem and intended outcome

An operator previews a bulk edit, split, merge or move, then applies it. If someone marks one of its lots or Parts reviewed in between, the apply undoes that review without having said so ([#1769](https://github.com/MitchReyno/InvenTree-Importer/issues/1769)).

A change should do what its preview said, or nothing.

## Change identity and linked items

- Canonical change name: `apply-what-was-previewed`.
- Related changes: none.

## Current behavior and evidence

- `measuredCommand` in `intake-server/src/operator-review/operator-review.service.ts` refuses an apply only when the batch's revision has changed.
- `markReviewed` in `intake-server/src/review/mark-reviewed.service.ts` adds a review and an event, and leaves the revision. Preparing leaves it too, and the preview lists the preparations it would make stale.

## Scope and non-goals

In scope: the apply of a bulk edit, split, merge or move, in the contract, the server and Review.

Out of scope: single-lot edits, which have no preview, and what marking reviewed does to a batch's revision.

## Reuse and dependency assessment

External packages don't apply. It compares two values the server already works out.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-records`: when a previewed command is refused.

## Impact and dependencies

Contracts, intake server and frontend. The two writes now require what the preview said, so the client level rises to 22. No migration.

## Open decisions and assumptions

None.
