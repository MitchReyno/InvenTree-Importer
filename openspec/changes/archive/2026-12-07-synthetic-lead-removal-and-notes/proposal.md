# Change proposal

## Problem and intended outcome

Review round 15 of `synthetic-lead-review-edits` (PR #334) found two problems in the synthetic Examine lead (`synthetic-session/1`, `intake-server/src/agents/session/synthetic-lead.ts`). Mitch asked for them in a follow-up PR.

- **Undo before the first identity:** if Review removes a lot's only photo after `propose_lot` but before publication, the fresh read no longer lists the lot's observations. The lead settles the lot, marking those readings published although no identity cited them. Undo restores the photo and its membership, but the lot has left the checkpoint and the photo is examined, so the lot is never published.
- **Readings from unsealed notes:** a photo delivered after the input was sealed has no sealed note. A reading taken from its note is checked against the live note, but the identity cannot cite that note. The server accepts only notes from the opening manifest as sources. A later edit to the note therefore never makes the identity stale.

The intended outcome: a lot whose readings were hidden by a removal stays pending until Undo brings them back, and an identity never rests on a reading from a note it cannot cite.

## Change identity and linked items

Change name `synthetic-lead-removal-and-notes`; branch `fix/synthetic-lead-removal-and-notes`; subjects `fix(synthetic-lead-removal-and-notes): …`. No BI entry: this follows the open items in `openspec/changes/archive/2026-12-08-synthetic-lead-review-edits/notes.md`.

## Current behavior and evidence

- **Settling:** `settle` marks every unpublished reading of a lot published and drops the lot from `pending`. Publication calls it when no reading can be cited, including when the fresh read hides every reading because its photo was removed.
- **Hidden readings are visible as such:** both `read_batch` forms list only observations on photos that are still there. The `/6` view lists `observations`, and the `/7` brief has observation entries.
- **Note delivery:** `deliveredSourcePredicate` in `intake-server/src/agents/tools/handlers.ts` accepts a `note` source only if it is in the session's opening manifest. A note seen through `fetch_evidence` or the brief is not delivered.

## Scope and non-goals

In scope:

- `synthetic-lead.ts`: keep readings hidden by a removal unpublished, and keep their lot pending. Leave readings taken from unsealed notes uncited.
- Regression tests in `intake-server/tests/synthetic-lead.test.ts`.

Non-goals:

- Delivering later notes to a session, so that an identity can cite them. This is a contract and server change, and is recorded as an open item.
- The other server-side open items from `synthetic-lead-review-edits`.
- Behaviour of real provider agents.

## Reuse and dependency assessment

Not applicable: the fix reuses the lead's existing publication read.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: this changes only the deterministic fixture agent, which no main spec describes.

## Impact and dependencies

- **Code:** intake server only, in `synthetic-lead.ts` and its fast tests.
- **Checkpoints:** existing checkpoints stay readable. A reading recorded before this change does not say whether it came from a note, so it is treated as before.
- **Tests:** the PG and process tiers exercise the synthetic lead through real sessions, so both run before publication.

## Open decisions and assumptions

- **Unsealed notes:** the lead leaves such a reading uncited rather than holding its lot pending until the note is sealed. A session is not sealed again unless its attempt is replaced, so holding the lot could leave it pending for good.
- **A lot with hidden readings:** it stays pending for as long as any reading is hidden. Each later turn reads it again, and nothing fails the turn.
