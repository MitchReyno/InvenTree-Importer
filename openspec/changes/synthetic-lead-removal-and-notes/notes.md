# Implementation notes

In progress: PR-A keeps readings hidden by a removal unpublished and leaves readings from unsealed notes uncited.

## Changes to the plan

None yet.

## Unexpected challenges

- **2026-12-07T09:30+11:00, task 2:** three existing tests cited readings from photos delivered by notice. The scripted server gives those photos notes, so under the new rule their readings were no longer cited. The tests check redelivery, failed recordings and retired lots, so their delivered photos are now read from labels.

## Decisions made during implementation

- **2026-12-07T10:30+11:00, review round 1:** four findings, all fixed.
  - Hidden readings are worked out as the lot settles, so a removal a note check finds keeps the reading.
  - A new identity replaces the lot's last, so it cites every reading that still holds, not only new ones. It is published only when one of them is new. Two tests now expect the full identity.
  - Settling drops a lot's `/6` identity keys even while it waits, so Undo states a stale identity again.
  - A retired lot settles in full.
- **2026-12-07T12:00+11:00, review round 2:** five findings, all fixed. The `published` flag alone could not tell whether a lot's identity was current, so the lead now records the identity it last stated for each pending lot and compares against it.
  - A set extended only by an uncitable reading gets a new identity from the readings it can cite.
  - A lot waits for Undo when any of its readings is hidden, including published ones.
  - A removal found while checking a fallback note is recorded, so a later lot does not cite the photo.
  - A lot waiting for Undo with nothing new fetches no notes, so it cannot fail the turn.
  - The `/6` retry budget counts all the lot's readings.

## Open items

- Delivering later notes to a session, so an identity can cite a note that was not sealed. Needs a contract and server change.
- The server-side gaps recorded in `openspec/changes/synthetic-lead-review-edits/notes.md` remain open.
