# Design assessment

## Context and grounding

This is a small change inside one module. The lead (`synthetic-lead.ts`) keeps a per-observation checkpoint (`memory.observations`), forms lots by normalised marking (`memory.lots`), and publishes pending lots after reading the batch through `readBatchLots`. Both read forms already return each lot's active `observation_ids` and whether it is `retired`. They are currently narrowed to `id` and `observation_set_version`.

## Goals and constraints

See the [proposal](proposal.md). The lead must not give up observations because of a race with Review, and must never cite an observation that isn't an active member of the lot. All waits and retries stay bounded.

## Decisions and alternatives

### Re-plan a stale `propose_lot` with a fresh read

On `stale`, the lead takes the reply's `revision` and re-reads the batch. If the lot cached for that marking is gone or retired, it drops the lot from `memory.lots`, so the group forms a new lot. A new `/6` lot proposed with a count is planned from a read just before the call: its `base_revision` comes from that read, so a newer revision of a row the call checks (its observations and target lot) makes it stale. Its note row is not checked either, so the lead fetches the counted photo's note just before each call, including after a `stale` reply, and gives no count if the note has changed or could not be read. A photo that check finds removed leaves the group before the call. The check compares the text the reading was taken from, the note or else the photo's label. `/6` publication also checks each cited reading's note as it is now, reusing only a change already found that turn, and leaves a reading under a changed note uncited, because `/6` does not refuse it. A note that could not be read, including an `outcome_uncertain` view, keeps the lot pending and fails the turn. Before a `/6` estimate, the cited notes are checked again and the batch is read again. If a note has changed, or a cited observation was edited, moved or the set version changed since the identity, the lot is published again from the readings that still hold. Under `/7`, a reading from a photo with no sealed note is also checked live, since the identity cites another photo's note. Under `/7` a sealed note counts, as a reading's own source or as a fallback, only while the fresh brief lists it with the same id and digest. An edit saves a new note, even with the same text, and a cleared note is not listed, so either leaves the reading uncited or the fallback passed over. An edit after the read is refused by the server as stale. A sealed note left blank is no note, as `fetch_evidence` and the brief treat it. A photo removed, or a note corrected, between that check and the call is not caught; that is a server-side open item in `notes.md`. It leaves out the estimate unless that read, or a retry's fresh read, still lists the counted observation unedited: an operator edit gives the operator the count, and a removed photo leaves nothing to count from. Then it calls `propose_lot` again on the fresh revision, up to `BATCH_READ_TRIES` attempts in all. A group still stale after that stays unplaced, and the turn fails with `synthetic_examination_incomplete`, leaving its notices unacknowledged. A failed session is not woken by its inbox, so the group is planned again when a replacement attempt is started on the same job.

Rejected alternatives:

- **Retry without reading the batch:** the stale lot may be retired, so the retry could keep failing or extend a lot Review has removed.
- **Mark the group unformed:** this is the current behaviour, and it loses the work.

### Cite only active members

The lead records no extra state for a `suggested: true` reply. At publication, each pending lot cites only its unpublished observations that the fresh read lists among the lot's `observation_ids`. Under `/7`, each must also still be at the revision the lead recorded, from the brief's observation entries, because `/7` refuses an identity that cites an old revision. `/6` checks no revisions, so there an observation the operator has edited is left out, and its count with it. A retired lot takes no identity. A reading is cited, or gives a `/6` lot its count, only if its photo's sealed note still has the text the item was read from (compared trimmed, as `fetch_evidence` gives it), so a corrected note does not vouch for the old reading. An identity relies on the sealed note of every photo it cites; a lot none of whose cited photos has a sealed note cites a fallback: the first sealed note, in manifest order, whose photo is still there with the text it was sealed with. If none is, the lot settles without an identity. The fallback is checked for each lot as it publishes. Before a `/6` estimate it is checked again, and a changed one is passed over for the next. A `/6` identity published ahead of a failed estimate is reused only for the same set version, the same cited observations and the same note sources, since a removed photo can hide one without moving the version. Unpublished observations that the read doesn't list are settled without being cited, because the operator decides on suggested memberships. If no observation remains to cite, the lot settles without an identity. The set version is required only when there is something to cite, and a lot missing from the read still fails the turn when this turn formed it, even when the batch has no sealed note to cite.

Rejected alternative: **trust the reply's `suggested` flag alone.** A partial suggestion moves some observations and only suggests others, and the reply doesn't say which. The batch read is the authority.

## State, authority and failure behavior

- **Checkpoint:** readings now keep the note text they were read from, and `/6` identity keys include the cited observations. A checkpoint written by the previous release still loads. Its readings carry no note text, so the note check does not apply to them. Its identity keys no longer match, so a pending `/6` estimate restates its identity once first.
- **Authority:** membership authority stays with the server's batch view. The lead only reads it.
- **Failure behaviour:**
  - A re-read that fails throws `synthetic_batch_read_failed`, as now.
  - A `propose_lot` refusal other than `stale` or `tool_failed` still marks the group unformed.
  - Before each `propose_lot`, the lead sends only observations the latest read lists or that it recorded since. An observation on a photo Review removed stays unplaced rather than refused, so it joins a lot if Undo brings the photo back. Likewise a `media_evidence_removed` refusal when fetching a photo or recording an item leaves it unexamined or unrecorded, without failing the turn, so it is read if Undo restores the photo. For the rest of that turn none of the photo's observations is placed. No call is made if none remain.
  - `tool_failed` keeps its existing retry-on-a-later-turn behaviour.
  - Publishing a carried lot's identity or estimate that is refused as `stale` or `media_evidence_removed` keeps the lot pending and fails the turn, as `tool_failed` does. A replacement attempt reads the batch again and recomputes the citations. Any other refusal of a carried lot is final and drops it.

## Verification strategy

Fast tests in `intake-server/tests/synthetic-lead.test.ts` drive scripted tool replies:

- **Stale, then success:** a `stale` reply followed by success forms the lot within the turn, with the second call on the fresh revision.
- **Stale target retired:** a `stale` reply for a lot that the re-read shows retired forms a new lot instead.
- **Stale beyond the budget:** the turn ends `synthetic_examination_incomplete`, the photo stays unexamined, and a later turn places the same recorded observations.
- **Review edits seen at publication:**
  - A suggested-only lot with no set settles without failing.
  - A retired lot takes no identity.
  - An observation at a newer revision is not cited.
  - A `/6` retry after the counted observation was edited sends no estimate.
- **Suggested, nothing joined:** a `suggested` reply where the read lists no members publishes no identity.
- **Partial suggestion:** where the read lists one of two observations, the identity cites only that one.

Each test is mutation-checked against the fix it covers. The PG and process tiers run before publication, because they drive the lead through real sessions.

## Migration, rollout and recovery

Not applicable beyond checkpoint compatibility, described under state and failure behaviour: the fixture agent has no deployment.

## Risks and open decisions

None.
