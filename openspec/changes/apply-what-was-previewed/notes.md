# Implementation notes

PR-A delivers #1769. PR-Z archives the change.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **Task 1, scope and bar:** the scope is the apply of a bulk edit, split, merge or move, with reviews, preparations, edits, lost replies and retries landing around it. A finding blocks when an operator can reach it in normal use and a change does something its preview didn't say, is applied twice, or can't be applied once nothing else changes.

- **Task 1, tests' applies:** many server tests applied without a preview. They now go through `intake-server/tests/support/previewed-commands.ts`, which previews first, as the page does.

- **Task 1, before review, impact and adversarial pass:**
  - **Senders** of the two writes (search: `bulk-edits`, `restructures`, `bulkEdit(` and `restructure(` over the repository): Review's bulk edit and its split, merge and move dialog, both through `usePreviewedCommand`. No agent tool or CLI command sends them.
  - **What can change an impact and leave the revision:** a review, a preparation and an approval. Each takes the batch's lock (`lockedCapture`), as the apply does. Each one that changes what the operator was told is refused, and one that doesn't is not.
  - **Order:** the seeded test marks a lot reviewed between steps and before any call, and checks that what was applied is what was shown.
  - **Retries:** a retry that reached the server the first time answers from its record. One that didn't is measured, and refused if a review came first.

## Open items

None.
