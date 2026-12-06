# Implementation notes

In progress: PR-A keeps readings hidden by a removal unpublished and leaves readings from unsealed notes uncited.

## Changes to the plan

None yet.

## Unexpected challenges

- **2026-12-07T09:30+11:00, task 2:** three existing tests cited readings from photos delivered by notice. The scripted server gives those photos notes, so under the new rule their readings were no longer cited. The tests check redelivery, failed recordings and retired lots, so their delivered photos are now read from labels.

## Decisions made during implementation

None yet.

## Open items

- Delivering later notes to a session, so an identity can cite a note that was not sealed. Needs a contract and server change.
- The server-side gaps recorded in `openspec/changes/synthetic-lead-review-edits/notes.md` remain open.
