# Design

## Context

Publication in the synthetic lead reads the batch, picks each pending lot's citable readings and settles the lot. Settling marks the lot's unpublished readings published and removes the lot from `pending`. See the [proposal](proposal.md) for the two problems this addresses.

## Decisions

### Readings hidden by a removal stay unpublished

- **Hidden readings:** at publication, a reading is hidden when a fetch this turn was refused because its photo was removed, including a fallback note's fetch, or when the read does not show it, by these rules:
  - Both read forms list only observations on photos that are still there, and drop a removed photo's observations from lot members.
  - Under `/6`, an observation the batch view does not list is hidden; the view withholds no live observation.
  - Under `/7`, the brief can also withhold a live observation whose text names removed evidence (`withoutRemovedMedia` in `intake-server/src/processing/brief-removal.ts`). An unlisted reading that any lot lists as a member or suggestion is live, and is left uncited without waiting. One in no lot has its photo fetched, and is hidden only if that fetch is refused as removed, or fails.
  - Only the lot's own members are cited.

  The `/7` brief filters removals page by page, so a page reporting `newer` starts paging over, within the read budget. A lot entry the brief withholds whole, because the lead's marking text names removed evidence, is treated as gone; this is accepted, since the lead's labels are its own markings. This is checked as the lot settles, and cited readings are checked again after the note checks, since a note check can find a removal. A note that cannot be read fails the lot only when the citation limits would have cited its reading; at the `/6` estimate check, an unread note on a photo another fetch found removed leads to a replan instead. A write the server refuses with `media_evidence_removed` reads the batch again and plans the lot again in the same turn, within the attempt bound, taking observation revisions and notes from that read too.
- **Settling:** settling a lot marks only its readings that are not hidden as published. If any of the lot's readings is hidden, published or not, the lot stays in `pending` with the identity it last stated.
- **Stated identities:** the lead keeps, for each lot, the identity it last stated: the set version, the cited observations and the notes relied on (`identityPublished`, now used under `/7` too). The key is kept after the lot settles, so a later `propose_lot` that changes nothing, such as one Review only took as a suggestion, states nothing. It is dropped when the lot is gone, retired or refused outright. The lead states an identity again only when the one it would state now differs. A matching key with a `/6` estimate still due retries only the estimate. A stated identity that cites a hidden reading is forgotten, before and after the note checks, since the removal made it stale, so Undo states it again.
- **No needless fetches:** before fetching notes, the lead compares the readings that pass its local checks with the identity it last stated. If none is new and they match, no write is due, so a lot waiting for Undo fetches no note and cannot fail the turn. Under `/7` it may fetch the photo of a reading no read lists, to confirm the removal; a failed fetch leaves it waiting.
- **Removal notices:** under `/7` the lead is told when Review removes evidence, with the lead's own proposals the removal made stale. A lot with readings on the removed evidence is published again, so it waits for Undo, and a lot whose current identity was made stale forgets it and is published again. This covers a settled lot and a removed fallback note's photo. The lead maps only each lot's current identity to the lot (`proposalLots`), so a notice about an identity since replaced changes nothing. A `/6` revision notice names no change, so every lot with a stated identity is checked against the batch again.
- **Removed fallback notes:** a label-only lot whose only usable fallback note is on a removed photo stays pending for Undo rather than settling, even with every reading published. It forgets the identity that cited the note and keeps its readings new, so Undo states the identity and any `/6` estimate again. This holds whether the removal is found before the identity or by the `/6` check before the estimate. Under `/7`, a sealed note the brief does not list is fetched to tell a removed photo from a cleared note.
- **Lots that never wait:** a retired lot, and every lot in a batch with no sealed note, settles in full, since neither can take an identity after Undo.
- **Later turns:** a later turn finds the lot pending again. While its readings stay hidden there is nothing to cite and nothing fails. Once Undo restores the photo, the readings are members again and the lot is published, without recording them again.
- **Replacement identities:** a new identity replaces the lot's last one, so it cites every reading of the lot that still holds, published or not. This covers a set that a reading the lead cannot cite has extended.
- **Estimates:** a printed count is kept only when the quantity contract takes it, and counts kept by an earlier release's checkpoint are checked as it loads, so a lot is never formed or published with a zero, leading-zero or overlong count. The count is taken from the newest reading new since the last identity. A `/7` identity, its count's reading and its readings' published flags are saved in one checkpoint. A `/7` identity replaces its last, so when no new reading gives a count it keeps the count it last stated, from the reading that gave it while that reading is cited (`estimateFrom`), else from another cited reading; a `/6` estimate is its own proposal, so a lot extended without a count is sent no replacement estimate. Whether the earlier estimate stays current is the server's to decide: it relies on the observation set, which the extension changes. When a removal makes the lead forget a `/6` identity that had an estimate, the estimate is marked due from the reading the last one used (`estimateDue`, from `estimateFrom`). An estimate planned with an identity is marked due from its reading as the identity is saved, so one that fails is retried on a later turn even though the identity matches. A due estimate holds the lot open while its reading can be cited, and is sent from that reading unless a reading new since the last identity gives a count, which takes precedence as it would without the removal; a count from another reading may also stand in while the due reading is hidden. The mark is cleared once the lot is published with its reading's count, or with that reading not hidden for Undo to restore. A `/6` estimate refused with `media_evidence_removed` forgets the identity too before the lot is planned again, so an Undo that lands first does not leave the identity stale.
- **Citation limits:** an identity may cite at most 100 markings and 200 reliances, and its sealed envelope may not pass 32 KiB. The lead cites the reading a due `/6` estimate needs first, else the newest new reading with a count, so a capped lot still states its count, then the other new readings, then those the last identity cited, then the rest, up to 99 readings and an estimated 24 KiB of citations. A lot with nothing new whose stated identity was selected from the same readings it has now keeps that selection (`selectedFrom`), so settling never changes what an unchanged capped lot cites, and the no-fetch check compares that selection.
- **Retry budget:** each `/6` pass after the estimate check leaves out at least one reading or fallback note, so passes are bounded by the lot's readings plus the sealed notes.
- **Alternatives considered:** requeuing the lot when a restore notice arrives. Rejected because the photo is already examined, and the notice names a photo, not a lot. Keeping the lot pending needs no new trigger.

### Readings from unsealed notes are not cited

- **Provenance:** each reading records whether its text came from the photo's note or from its label, as `fetch_evidence` gave it.
- **Citing:** a reading taken from a note is cited only if that photo's note was sealed in the opening manifest. Readings from labels are cited as before. A reading that is not cited is settled with the lot, for the operator to decide.
- **Alternatives considered:**
  - Hold the lot pending until the note is sealed. Rejected: only a replaced attempt seals the input again.
  - Deliver the note so the identity can cite it. Rejected for this change: it needs a contract and server change, and is recorded as an open item.

## State and failure behaviour

- **Checkpoint:** readings gain `fromNote`, and photo versions gain the matching flag in `itemFromNote`. `identityPublished` keeps its key format; the newest key for a lot is the one compared, and all of a lot's keys are cleared together. A checkpoint from the previous release still loads: its readings have no `fromNote`, so they are cited as before, and its keys are stated again at most once. Because that release dropped a lot's key when it settled, the first later `propose_lot` for such a lot that Review only takes as a suggestion states its identity again once. This affects only local `synthetic-session/1` checkpoints written before this change, and is accepted.
- **Turn outcome:** neither decision fails a turn.

## Risks and trade-offs

- **A lot pending for good:** a photo that is never restored leaves its lot pending. Each later publication reads the lot again, which costs one entry in an existing read.
- **Fewer citations:** a lot built only from readings of unsealed notes settles without an identity.
- **Staleness the lead is not told of:** removal notices name the lead's proposals they made stale. Other causes of staleness that do not notify the lead leave its stated identity in place until something new arrives; this is an open item.

## Migration and rollback

Not applicable beyond checkpoint compatibility, described above: the fixture agent has no deployment.
