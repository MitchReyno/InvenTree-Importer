# Design

## Context

Publication in the synthetic lead reads the batch, picks each pending lot's citable readings and settles the lot. Settling marks the lot's unpublished readings published and removes the lot from `pending`. See the [proposal](proposal.md) for the two problems this addresses.

## Decisions

### Readings hidden by a removal stay unpublished

- **Hidden readings:** at publication, a reading is hidden when the fresh read does not list its observation, or a fetch this turn was refused because its photo was removed, including a fallback note's fetch. Both read forms list only observations on photos that are still there. The `/7` brief can also withhold an observation whose marking text names removed evidence, so an unlisted observation is not proof of removal; treating it as hidden only keeps the lot waiting, which is the safe side. This is checked as the lot settles, and cited readings are checked again after the note checks, since a note check can find a removal.
- **Settling:** settling a lot marks only its readings that are not hidden as published. If any of the lot's readings is hidden, published or not, the lot stays in `pending` with the identity it last stated.
- **Stated identities:** the lead keeps, for each lot, the identity it last stated: the set version, the cited observations and the notes relied on (`identityPublished`, now used under `/7` too). The key is kept after the lot settles, so a later `propose_lot` that changes nothing, such as one Review only took as a suggestion, states nothing. It is dropped when the lot is gone, retired or refused outright. The lead states an identity again only when the one it would state now differs, or a `/6` estimate is still due. A stated identity that cites a hidden reading is forgotten, before and after the note checks, since the removal made it stale, so Undo states it again.
- **No needless fetches:** before fetching notes, the lead compares the readings that pass its local checks with the identity it last stated. If none is new and they match, no write is due, so a lot waiting for Undo fetches nothing and cannot fail the turn.
- **Lots that never wait:** a retired lot, and every lot in a batch with no sealed note, settles in full, since neither can take an identity after Undo.
- **Later turns:** a later turn finds the lot pending again. While its readings stay hidden there is nothing to cite and nothing fails. Once Undo restores the photo, the readings are members again and the lot is published, without recording them again.
- **Replacement identities:** a new identity replaces the lot's last one, so it cites every reading of the lot that still holds, published or not. This covers a set that a reading the lead cannot cite has extended.
- **Retry budget:** each `/6` pass after the estimate check leaves out at least one reading or fallback note, so passes are bounded by the lot's readings plus the sealed notes.
- **Alternatives considered:** requeuing the lot when a restore notice arrives. Rejected because the photo is already examined, and the notice names a photo, not a lot. Keeping the lot pending needs no new trigger.

### Readings from unsealed notes are not cited

- **Provenance:** each reading records whether its text came from the photo's note or from its label, as `fetch_evidence` gave it.
- **Citing:** a reading taken from a note is cited only if that photo's note was sealed in the opening manifest. Readings from labels are cited as before. A reading that is not cited is settled with the lot, for the operator to decide.
- **Alternatives considered:**
  - Hold the lot pending until the note is sealed. Rejected: only a replaced attempt seals the input again.
  - Deliver the note so the identity can cite it. Rejected for this change: it needs a contract and server change, and is recorded as an open item.

## State and failure behaviour

- **Checkpoint:** readings gain `fromNote`, and photo versions gain the matching flag in `itemFromNote`. `identityPublished` keeps its key format; the newest key for a lot is the one compared, and all of a lot's keys are cleared together. A checkpoint from the previous release still loads: its readings have no `fromNote`, so they are cited as before, and its keys are stated again at most once.
- **Turn outcome:** neither decision fails a turn.

## Risks and trade-offs

- **A lot pending for good:** a photo that is never restored leaves its lot pending. Each later publication reads the lot again, which costs one entry in an existing read.
- **Fewer citations:** a lot built only from readings of unsealed notes settles without an identity.
- **Staleness the lead cannot see:** the server can stale an identity for reasons the lead's key does not cover, such as removing the photo of its fallback note or an uncited member. While nothing new arrives, a waiting lot does not state it again. Neither read reports whether the lead's own proposals are stale, so this is an open item.

## Migration and rollback

Not applicable beyond checkpoint compatibility, described above: the fixture agent has no deployment.
