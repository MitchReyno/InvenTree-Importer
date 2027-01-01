# Change proposal

## Problem and intended outcome

Places that describe an import round disagree on whether anyone still has something to do:

- A round stays in attention for good once the operator has kept, or cleared, what it couldn't make ([#1505](https://github.com/MitchReyno/InvenTree-Importer/issues/1505)).
- The header says "Import failed" for a round that left one change out and can recover nothing ([#1433](https://github.com/MitchReyno/InvenTree-Importer/issues/1433)).
- The Batches page says a round nobody has queued is "Working in InvenTree" ([#1510](https://github.com/MitchReyno/InvenTree-Importer/issues/1510)).
- A step that can only be done by hand in InvenTree links to Records ([#1518](https://github.com/MitchReyno/InvenTree-Importer/issues/1518)).

A round should ask for the operator only while there is something left for them to do, and every place that describes it should say the same true thing.

## Change identity and linked items

- Canonical change name: `round-asks-while-needed`.
- Related changes: `bi-043-import-parity-with-cli` (archived), whose decision D12 this replaces in part.

## Current behavior and evidence

- `needsSomebody` (`contracts/src/run-outcome.ts`) counts every unmade step no later round took up, so a cleared change, an excluded lot and a kept record all ask forever.
- The header maps `settled_incomplete` to `failed`, and Batches maps it to "Needs recovery" and `queued` to "Working in InvenTree". Neither reads the shared rule.
- `fixPlace` (`frontend/src/components/changes/RoundOutcome.tsx`) picks a page for a stopped step without asking whether any round can still send it.

## Scope and non-goals

In scope: what attention, the header, Batches and Changes › Added say of a round, and the link of a by-hand step.

Out of scope: which lot asked for a change to an existing Part and whether it still wants it, which `same-change-per-step` settles for the rest of #1505, what is written to InvenTree or when, what a lot's claim is, an answer that a step was done by hand ([#1702](https://github.com/MitchReyno/InvenTree-Importer/issues/1702)), and Batches describing more than a batch's latest round ([#1706](https://github.com/MitchReyno/InvenTree-Importer/issues/1706)).

## Reuse and dependency assessment

External packages don't apply. It extends the shared rule in the contracts and the server's reading of claims.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `changes-commit`: when a round needs the operator, and where a by-hand step links.
- `header-workflow-status`: what the header and Batches call a round that left changes out or was never queued.

## Impact and dependencies

Contracts, intake server and frontend. No migration and no change to a write. Four new optional response fields, `round_need`, `needs_nobody`, `destination_deleted` and `to_queue`, take read level 30. The client level stays.

## Open decisions and assumptions

None.
