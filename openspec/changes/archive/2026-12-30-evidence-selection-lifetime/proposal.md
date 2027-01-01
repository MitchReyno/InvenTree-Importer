# Change proposal

## Problem and intended outcome

In Capture, the operator selects files and then moves or deletes them. The page keeps the batch revision the selection was made on, so that the server refuses the command if someone else changed the batch since. Several paths write the selection or its revision, and they don't agree on when they may:

- Files deleted elsewhere can stay selected, and "Delete N files" then does nothing ([#1678](https://github.com/MitchReyno/InvenTree-Importer/issues/1678), Introduced by #1673).
- Files selected while a saved move's read finishes are cleared ([#1679](https://github.com/MitchReyno/InvenTree-Importer/issues/1679), Pre-existing, from #78).
- A reload gives its revision to whatever is selected when it finishes, which may not be what was selected when it started. Found in review round 3 of #1673.
- Undo of a move is sent at the revision on screen, so it can overwrite a later move made elsewhere ([#1675](https://github.com/MitchReyno/InvenTree-Importer/issues/1675), Pre-existing, from #206).

After this change one rule covers all of them: each selection belongs to the read or command it started from, and nothing else may change its revision.

## Change identity and linked items

- Canonical change name: `evidence-selection-lifetime`.
- Related changes: `large-batch-limits`, which found these cases and left them to this one.

## Current behavior and evidence

- `frontend/src/media/useEvidenceWorkspace.ts`: `select`, `move`, `rebaseSelection`, `reconcile` and `retry` each write the selection, its revision and its draft mark.
- `frontend/src/components/media/MediaWorkspace.tsx`: `undoFromToast` calls `move` with no revision.
- `intake-server/src/media/batches.service.ts`: `lockMediaBatch` refuses any revision but the current one, so a command at the right revision can't overwrite an unseen change.

## Scope and non-goals

- In scope: the selection in the media workspace, and Undo of a move.
- Not in scope: Undo of a delete. It restores a deleted file and can't overwrite a move.
- Not in scope: other drafts of the workspace, which keep their own revision already, and any server or contract change.

## Reuse and dependency assessment

External research does not apply. The change rearranges state in one hook and reuses `revisionAfter`, `useRetainedCommand` and the seeded sequence harness.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-grouped-evidence`.

## Impact and dependencies

The frontend only. What a request means does not change, so the client level stays as it is.

## Open decisions and assumptions

None.
