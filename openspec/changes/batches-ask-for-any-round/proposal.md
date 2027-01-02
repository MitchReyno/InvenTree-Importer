# Change proposal

## Problem and intended outcome

Round 1 adds a lot, and InvenTree refuses its note. Round 2 adds the batch's other lot and completes. The Batches page then says "Complete", while the batch's own pages and the header still ask about round 1 ([#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706)). The list gives no reason to open the batch.

The list now says what any round of the batch still needs.

## Change identity and linked items

- Canonical change name: `batches-ask-for-any-round`.
- Related changes: `record-step-done-by-hand` lets the operator end such a round. It changes one of the same requirements, and is archived first.

## Current behavior and evidence

- `latestInboxRound` in `intake-server/src/review/manual.service.ts` reads the newest round alone, and gives its `roundNeed`.
- Attention (`intake-server/src/attention/projection.ts`) and the header (`intake-server/src/header/imports.service.ts`) ask `roundNeed` of every round.
- `BatchState` in `frontend/src/components/batches/batchState.tsx` turns the need into the batch's pill.

## Scope and non-goals

In scope: what the Batches list says of a batch's rounds.

Not in scope: which round it is or how many ask, which the batch's own pages say; Continue, which shows no state of a round; and when a round needs somebody.

## Reuse and dependency assessment

No package applies. It reuses `roundNeed`, `manualRunSnapshot` and the shared `claimsReader`, as the header does.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: which rounds the Batches page speaks of.
- `header-workflow-status`: what the list says first.

## Impact and dependencies

One field of a read moves from the latest round to the batch. No write, stored row or client level changes. Each batch on a page of ten has all its rounds read, where one was.

## Open decisions and assumptions

None.
