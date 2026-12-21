# Design assessment

## Context and grounding

[proposal.md](proposal.md#current-behavior-and-evidence) lists the code each statement below rests on. In short: an identity change releases a `/7` lot from its Research and Images groups in two places, `onLeadIdentity` at once and Match's `reconcileOutcomeStages` at settlement; the claim releases a lot whose pin broke before the group's first turn; sessions are pinned to identity proposals, while their outputs are pinned to an identity revision that advances on every new proposal.

The pieces this change needs mostly exist. A running session already moves to a new outcome, mode and identity revision when it acknowledges a `match` item (`effectiveMatch`, `sendMatchItem`). A held lot already waits inside its group while the others run (`memberBlock`, `match_hold`, parked lanes). Outputs already lose currentness when the identity revision moves (`processing_proposal_match`). What is missing is using them for identity changes instead of releasing, a revision that follows content, and a way to say an earlier output still holds.

Complexity: high in its readers, low in new state. Two new tables (`processing_proposal_kept`, `processing_question_closure`), one new column (`processing_question.identity_revision`), one new change kind (`identity_hold`), two new tools (`keep_output`, `close_question`), and the meaning of an existing column (`processing_match.identity_revision`) change. The work is in the pin check's dozen readers, the three release paths, and the sequence test that shows no event order releases a lot or leaves an output current under an identity it was not published or kept under.

Every decision below that rests on one of Mitch's decisions names it (RV-1 to RV-7, [notes.md](notes.md#decisions), all decided on 2026-12-21).

## Goals and constraints

- No release for a stale identity: an identity change reaches the session as a notice, and the session decides the redo (agreed in the [brief](README.md#what-was-agreed)).
- An unchanged identity is not a change: it causes no redo and no notice.
- A session never publishes or keeps an output under an identity it has not been told of: every store checks the identity revision the session works under.
- Nothing stored is rewritten. Stale rows, pins and proposals stay immutable; a kept output is a new proposal.
- The operator's values and Match's decisions stand whatever a session keeps.
- Delivery is BI-072's: steering, `read_inbox` and resume (its D11), with its quiet period (its D7) for its own notices.

## Decisions and alternatives

### D1. The identity revision follows what the identity says (RV-3)

`identityCore` (`processing/match/state.service.ts:70`) becomes the canonical record of the identity's content, worked out from the identity's proposals as Match already merges them (`mergeIdentity`, `processing/match/identity.service.ts:205`):

- `fields`: each merged field as `{field, value, kind}` (MPN, manufacturer, each alias with its kind), sorted by field, value and kind. Provenance (`stage`, `proposal_id`) is left out.
- `undetermined`: the fields BI-071 lets an identity mark as not determined (`mpn`, `manufacturer`), sorted. Task 2.1 confirms where BI-071 puts them.
- Notes stay out, as today.

`nextIdentityRevision` compares the content of the row's identity with the new one's, both computed from immutable proposals, so the comparison is deterministic and needs no stored digest. It becomes asynchronous; its one caller, `requestSearch`, already is.

Consequences:

- An Examine identity that replaces the current one, stale or not, with the same MPN, manufacturer and aliases keeps the revision, so the lot's outcome stays in force for it ("Outcomes are pinned to their identity", unchanged), and outputs pinned to that revision keep their pin.
- An operator's identity confirming the identifiers Examine gave, or an amendment adding nothing new, keeps the revision. An operator identity's own `revision` field still advances on its own rule, but it is no longer part of the core.
- What the core leaves out (markings, candidate ranking and confidence, sources, maker evidence) can change without a new revision. Such an identity is still stored (D2), so BI-071 decides from its levels and sources, and the outputs citing the replaced one go stale for a same-revision decision (D5). Research sees the lot's current identity in its brief's current view either way.

Rejected:

- **The whole identity without its proposal IDs** (RV-3 option B). Candidate confidences and sources change on nearly every republish, so nearly every republish would still be a change, with a Match search and a redo decision.
- **As today, one revision per proposal** (option C). Every republish is a change, which the brief rules out.

### D2. An Examine identity identical to the lot's current one is not stored

When the lead publishes a `/7` `examine-identity/2` that would be stable (it relies on the lot's current observation set, `reliedObservationSet`), `publish` checks, under the capture lock it holds and before sealing the envelope:

- the lot has a stable identity (`stableIdentityOf`) that is current (no stale row, basis intact: `pinnedIdentityCurrent`), and
- the new identity's value is identical to that identity's in canonical encoding: the whole `ExamineIdentityV2` (`contracts/src/processing.ts:579`) apart from nothing, since it holds no proposal or message ID of its own. That covers everything a reader takes from it: D1's content; each candidate's names, `confidence`, `reason` and `sources`; `maker` and `nsn` with their levels and sources; `markings`; `sources`, `relies_on`, `summary` and `match_notes`. BI-071's `lotFields` reads each value's level, sources, typed alternatives and candidate reasons ([BI-071 design D1](../decide-fields-from-confidence/design.md)), `valueOutcome` decides from them, Match reads the identifiers and notes, and Review shows the markings, candidates, maker and NSN.

When both hold, nothing is stored: no message, no proposal, no search and no notice. The tool returns the current identity's ID with `unchanged: true` and the text "The lot's identity is unchanged; nothing was stored." This is how `ask` and BI-072's `flag` dedupe.

Otherwise the identity is stored and replaces the current one, stale or not, as today. By D1 it keeps the revision when its content is equal, so Match's outcome stays in force and no hold is sent while the replaced identity was current (D5).

**Dependants of an identity replaced at the same revision.** Storing it cascades as today: every output citing the replaced identity proposal goes stale (`cascadeAll`), and each live successor holding the lot gets D5's same-revision decision notice listing them, to which it answers with a plain keep (D6), a patch, or a new output. Chosen because:

- It is one rule for every replacement, whatever changed in it, and every staleness rule already in place keeps working: a later correction stales only the new identity, and nothing still current cites the old one, so nothing escapes (the problem the first draft had, [notes.md](notes.md#adversarial-pass-before-review-round-1-2026-12-21)).
- A higher confidence or new sources can change what BI-071 decides from the session's own values (a field no longer asked, a value now accepted), so the session should look; a plain keep is cheap.
- Its cost is bounded: it happens only when the lead publishes something different, and the lead publishes again only after a correction or by choice.

Rejected for this case:

- **No cascade, the old identity retired.** Outputs citing the old identity stay current and escape a later correction that stales only the new one, unless every citation and cascade reader treated the two as one.
- **Carry citations to the new identity.** Rewrites immutable `relies_on` of stored outputs; stale rows and pins are immutable authority (`reject_authority_change`).
- **Skip on D1's content alone** (the earlier draft). A republish at High instead of Low, or with new sources, was dropped, so BI-071 kept the field asked or provisional for good: a stuck lot in normal use (coordinator's pass, [notes.md](notes.md#coordinators-adversarial-pass-before-review-round-1-2026-12-21)).

Accepted trade-off: a lead that republishes with only a reworded summary or candidate reason causes a decision notice and plain keeps.

### D3. Sessions work under an identity revision, not identity proposals

One check, `identityPinCurrent(client, lotId, revision)` in `processing/stable-identity.service.ts`, replaces the check of a `/7` lot session's sealed `pinned_proposal_ids`. It holds when:

- the lot's Match row names a current identity (`pinnedIdentityCurrent` over `identitySources(decodeIdentity(row))`, as `lot-claim.service.ts:402` and `match/validation.service.ts:88` already read it), and
- the row's identity revision equals `revision`, the one the session works under: `effectiveMatch(...).identity_revision` (`processing/match/modes.service.ts:83`), which is the sealed `match.identity_revision` (`lot-claim.service.ts:407`) until the session acknowledges a `match` item carrying another.

Its readers, found by `grep -rn "pinned_proposal_ids\|pinnedIdentityCurrent(\|claimPinnedIdentity(" intake-server/src` (task 3.1 re-runs it and records each):

| Reader                                                                                                                             | Change                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `publish`'s refusal (`agents/tools/handlers.service.ts:2976-2985`)                                                                 | Uses the check; the message becomes "This lot's identity changed. Wait for its new identity and acknowledge it before publishing."                                                               |
| `requireDeliveredSources` (`handlers.service.ts:1644`)                                                                             | A cited proposal may also be one of the lot's current identity sources while the check holds                                                                                                     |
| `memberBlock` (`agents/session/group/group-turn.service.ts:70`)                                                                    | Uses the check whatever the turn count; the `identity` wait also ends while a current `match` item for the lot carries the row's identity revision, as `matchGate`'s wait ends on a pending item |
| `memberClaim` (`group-turn.service.ts:118`) and `claimPinnedIdentity`                                                              | A lot whose check fails waits (D4); the broken-basis repair reads the lot's current identity sources instead of the sealed pins                                                                  |
| `groupNeedsWake` (`agents/session/lot-delivery.service.ts:94`)                                                                     | Reads the lot's current identity sources for the repair it owes                                                                                                                                  |
| `claimGate` (`agents/session/claim-gate.service.ts:53`, `:75`)                                                                     | The same rule for retained ungrouped `/7` lot inputs                                                                                                                                             |
| Start fresh's refusal (`processing/start-fresh-eligibility.service.ts:227`, `:291`; `sessions/session-replacement.service.ts:188`) | Refuses only when the lot's current identity is not current, since Start fresh seals the current identity                                                                                        |
| `workingUnder` and `continuable` (`processing/match/queue.service.ts:97`, `:126`)                                                  | Compare the effective identity revision with the row's instead of pin lists (D4)                                                                                                                 |
| `restartIdentity` (`processing/match/modes.service.ts:291`)                                                                        | A restarted lot attempt starts from the lot's current identity and revision whenever that identity is current, not only when it extends the sealed pins                                          |

Readers of the Match row's own identity or of a question's opening amendment (`match/gate.service.ts:91`, `match/answers.service.ts:147`, `match/identity-work.service.ts:548`, `match/validation.service.ts:88`, `questionAmendmentCurrent` at `match/modes.service.ts:320`, `lot-claim.service.ts:402`) are unchanged. The synthetic sessions (`agents/session/synthetic-turn.ts:221`, `:367`, `:590`) cite the lot's current identity sources from the current view instead of the sealed pins.

Rejected: moving the pinned proposal IDs with each `match` item. Proposal IDs change without the identity changing, which is the problem D1 removes; the revision is what Match and the outputs already pin.

### D4. No identity change ends a lot's membership (RV-4, RV-6)

Three paths stop releasing:

- **`onLeadIdentity` under `/7`** no longer calls `supersedeJobAttempts` for successors, whether they have run or not. For a successor that has run, `releaseSuccessor` becomes `staleSuccessor`: it still marks the job's current proposals for the lot stale (`source_superseded`) when the new identity's revision differs, and sends the stale notice (D5) instead of "it starts again". A lot no session holds yet (an unclaimed entry) keeps today's path: Match's settlement queues it under a new generation, with no session to leave.
- **The claim** (`memberClaim`, `claimGroupLots`) keeps a lot whose check fails as `waits` with block `identity`, before the first turn as after it (RV-4). A group whose lots all wait stays queued without a slot, as a group whose lots all wait on Match does.
- **Match's reconciliation** (`reconcileOutcomeStages`, `continuable`) continues a live grouped session, started or not, with a `match` item whenever its binding continues (`bindingContinues`), whatever changed in the identity. `workingUnder` holds when the effective outcome revision, binding and identity revision equal the new ones.

So an identity change from any writer keeps the lot (RV-6): Examine's republish, an operator's identity or Part choice (`tellPartChoice`, `processing/match/correction.service.ts`), and another session's amendment merged by the app (`applyIdentityWork`). Membership still ends when the outcome skips the stage (`finishLotWork`), on cancellation, retirement, failure, Start fresh and a regroup, and the stage is still queued again when the binding does not continue.

A consequence of RV-6 worth stating: a Part choice that links the lot to a different Part (an existing Part, or another draft) is a Match decision that changes the lot's Capture binding, not an identity change. `bindingContinues` (`processing/match/modes.service.ts:57`) refuses any relink except a lot with no Part moving onto its own draft under a New Part decision, so such a choice still requeues the stage as its own job, as today. Only the identity that choice carries is covered by this decision; the binding change is not.

A lot before its group's first turn has no output to decide on. It waits, and its first turn reads the new identity from the decision notice and the current view; the sealed brief keeps the identity it sealed (RV-4). This removes the second session per identity change that BI-068's batch showed.

Rejected:

- **Release before the first turn, as today** (RV-4 option B). Nothing would be redone, but the lot costs a new session, and a lot sealed seconds before a change is common (BI-068's batch).
- **Keep the lot only for Examine and reading or region changes** (RV-6 option B). `reconcileOutcomeStages` cannot tell which writer moved the identity, so this needs a cause recorded on the Match row and two continuation rules.

### D5. The hold, the stale notice and the decision notice

**The hold.** When a lot's identity stops being current for the sessions holding it, each group holding the lot gets one `identity_hold` control item on its own lineage, as `holdInGroups` sends `match_hold`. One helper, `holdForIdentity(client, lotId, key)` in `processing/lot-groups.service.ts`, sends it, keyed `identity_hold:<lot>:<key>`. Its callers:

- `requestSearch`, when the identity revision advances, keyed `rev:<new revision>`. This is the one place the revision moves, so every writer in D4 reaches it.
- `observationCorrected` (`processing/currentness.service.ts:687`), when a reading or region change staled the lot's identity (BI-072 D6), keyed `stale:<identity proposal>`.
- `claimPinnedIdentity`'s repair of a broken basis, keyed the same.

Its reason: "This lot's identity is no longer current. Stop work on it at the end of this turn and keep working on your other lots. You will be told its identity and mode when Match has settled it, and then decide which of your work on it still holds." It names the lot only; the cause comes in the stale notice. A lot whose identity is not current already waits (`memberBlock`), so its lane parks and its items do not wake an idle session; the hold is what reaches a running turn, by steering on the control lane ahead of lot items. A control alone does not wake a parked group (today's rule).

**The stale notice: what went stale and why.** The items that carry the cause, on the lot's job lineage, as today: a reading or region correction (`observationCorrected`), Examine's new identity (`onLeadIdentity`, keyed `identity:<proposal>` as today), an operator's identity (`tellPartChoice`), an amendment merged by the app (`tellIdentity`). Each lists the session's outputs on the lot it staled, as `staleChanges` names them today. Their reasons stop saying the session "starts again", and say instead that the lot is held and a decision follows. They wait in the lot's parked lane, so the session reads them, in order, just before the decision notice.

**The decision notice.** When the lot can run again under its new identity, the session is told once what to decide:

- **A new revision:** in the `match` item `sendMatchItem` already sends (`processing/match/queue.service.ts:268`, keyed `match:<lot>:<generation>:<outcome>:<identity revision>`), with two more kinds of change: an `identity` change (the existing kind: revision from and to, and which fields changed, from D1's content) and one `proposal` change for each output to decide on. Its reason names the new identity, says to acknowledge before publishing in the new mode, and gives `KEEP_GUIDANCE`: "For each output listed: if it still holds under the new identity, keep it with keep_output; if part of it no longer holds, keep it with a patch of what changed. For each open question listed: close it with close_question if the change answered it, made it invalid or made it redundant; otherwise leave it." followed by BI-072's `RESPONSE_GUIDANCE`. Until PR-D adds `keep_output`, the guidance in PR-C says to publish a revised output instead.
- **The same revision:** `onLeadIdentity`, storing an identity that replaces one with equal content (D2), stale or current, sends each lineage of a live successor holding the lot an item keyed `identity:<proposal>:<lineage>` with an `identity` change whose `from` equals its `to` and whose `fields` is empty, the outputs to decide on, and the same guidance.

When that settlement keeps the outcome, `reconcileOutcomeStages` may still give a held member whose work is unfinished a continuation `match` item, as it does today after any search; that item names no identity change, and the decision rests on the same-revision item.

The outputs to decide on are the lineage's `research/1` and `images/1` for the lot that were current under the identity revision and outcome the session last worked under and are not current now, newest per kind, with no kept copy (D6). The notice also lists the lineage's open questions on the lot, each with the identity revision it was asked under (D8), and its open flags (BI-072 D12), with how to close a question and withdraw a flag. Task 4.1 confirms the change count stays within `notifyRevision`'s split (`changes` up to 100 per part).

**Waking and BI-072's quiet period.** The hold is a control and wakes nothing on its own. The stale notices park with the held lot. The `match` item ends the lot's wait and wakes an idle session at once, delivering the parked items ahead of it (today's rule for a `match` item). The same-revision item wakes at once once the lot's search has settled and its lane is runnable; it is not in BI-072's quiet class (its key starts `identity:`). BI-072's `override:` and `value:` items for the held lot park with it and are delivered with the waking item, as its D7 says for any waking item.

**Steering.** A running turn gets the hold by steering on the control lane (BI-072 D11). If a hold accepted as the turn ends is lost (BI-072 task 12's (b)), the session may go on working on the lot in its next turn, but every store checks the identity revision (D3), so nothing is stored under the old identity.

Rejected:

- **One notice at the moment of the change, with the decision.** The session cannot act until Match settles: its publish would be refused, and Match may change the mode, ask the operator or skip the stage.
- **Reusing `match_hold`.** Its end is always a `match` item; the same-revision case ends with an `identity` item, and its reason says Match is asking the operator.

### D6. `keep_output` keeps an earlier output, whole or patched (RV-1, RV-2)

A new tool, `keep_output({proposal_id, patch?, relies_on?})`, offered to `/7` Research and Images sessions (`STAGE_LOT_ONLY`, `agents/tools/server.ts:142`). It runs in `withSession` with `capture: true`, as `publish` does, so it takes the capture lock before the job and serialises with every identity writer and with Match's settlement.

**Which outputs it keeps.** A `/7` Research or Images session publishes three kinds (`StageProposal`, `contracts/src/processing.ts:838`): `research-identity/1` (an amendment), `research/1` and `images/1`. Only `research/1` and `images/1` can be kept. They are the kinds pinned to an outcome and identity revision (`recordPublishedUnder`, `handlers.service.ts:1214`), so they are what an identity change makes non-current. An amendment is part of the identity itself: the app merges it and searches again (`recordIdentityWork`), so "keeping" one would be a new amendment, which `publish` already handles with its one-pending-amendment rule.

**The patch.** `patch` is an ordered list of at most 64 operations, generic over the kind (Mitch's RV-2, 2026-12-21: `keep_output` takes a patch):

- `{op: 'set', path, value}` sets an object member, or replaces an array element; an index equal to the array's length appends.
- `{op: 'remove', path}` deletes an object member or an array element (later elements move up).
- `path` is an array of 1 to 8 segments, each a member name (`^[a-z][a-z0-9_]{0,63}$`, which every member name of the three kinds and of `MediaLitViewRecipe` fits) or an array index (0 to 63), so no pointer escaping is needed.
- A path may not start at `schema_version`, `subject_id` or `relies_on`: the kind and lot are the earlier output's, and reliance has its own argument.
- An empty or absent patch is the plain keep.

The app applies the operations in order to a copy of the earlier output's value; an operation whose parent does not exist, or whose index is out of range, is refused as correctable naming the operation (`patch_path_missing`). It then replaces `relies_on` (below), validates the whole result against the kind's schema with `validate`, and runs it through every check its publishing tool makes (`propose` for `research/1`, `propose_images` for `images/1`, `handlers.service.ts:3507`), in the same order and with the same refusals, under the session's effective outcome and mode. So a patched output is checked exactly as a publish of the same value would be, and a plain keep of an output with fields the new mode does not allow is refused as that publish would be; the session then patches them away or publishes anew. The patch's own bytes are charged to the session's result budget (`requireRoom`).

Why generic: `research/1` and `images/1` are deep, mostly optional structures (`ResearchV1`, `:734`; `ImagesV1`, `:818`). A hand-written patch schema per kind would copy each and drift from it, while a path patch re-validated against the kind's own schema can never accept a value `publish` would refuse. The cost is that a malformed patch is found by the whole-value validation, so its error names the resulting field rather than the operation; the handler adds the index of the last operation touching that path.

**Reliance.** `relies_on`, when given, replaces the earlier output's whole and passes `publish`'s reliance checks (`requireCurrentReliance`, `requireDeliveredSources`, BI-072's value references). When left out, it is the earlier output's with every cited identity source replaced by the lot's current identity sources; any other cited source that is no longer current is refused as `stale`, naming it: "Output P relied on observation O at revision 3, now 4. If it still holds, call keep_output with relies_on citing revision 4; otherwise patch what changed."

Other checks: the output was published for a lot the session works on by that lot's job lineage (`processing_proposal_job`), in this session or an earlier one; the lot is not held (`refuseHeldLot`) and its identity check (D3) holds (`stale`).

**When nothing is stored.** A plain keep of an output that is current, or whose plain kept copy is current, returns that one. A patched keep always stores, since it is a new value.

**What it stores.** The new value goes through the same internal store `publish` uses: message, proposal, outbox, `recordPublishedUnder` under the session's effective outcome and identity revision, image rows for `images/1`, and BI-072's override judgement. It also writes one `processing_proposal_kept` row: `proposal_id`, `kept_from`, `lot_id`, and the patch as sent in canonical bytes with their digest (an empty array for a plain keep). It returns `{id, kept_from}`.

**BI-071's review binding.** A lot's review binds to the accepted and provisional agent values the lot uses and whether each is accepted or provisional, not to the output that gave them ("A changed agent value voids the lot's review", BI-071). A value is unchanged when it maps to the same record value at the same outcome. So a plain keep voids nothing; a patched keep voids the review only when it changes a used value or its level or sources move its outcome (a `set` on `description/confidence` that turns it from accepted to provisional voids it; a `set` on `notes` or on a value the lot does not use does not). Research's BI-072 value references are re-checked like any publish.

Rejected:

- **`publish` naming the output it keeps** (RV-1 option B). The agent resends the whole output, and kept and revised blur.
- **Re-pinning the earlier output in place** (option C). Stale rows and `processing_proposal_match` rows are immutable authority (`reject_authority_change`, `migrations/0051_identify.sql:97`).
- **A revised whole output for a partial redo** (RV-2 option A, not chosen): still possible through `publish`, but the packs point at the patch.
- **RFC 6902 JSON Patch**, through a package such as `fast-json-patch` (from general knowledge; versions and maintenance not checked for this plan). Its string pointers need `~0`/`~1` escaping, and its `move`, `copy` and `test` operations add nothing a keep needs; the two operations above take a few dozen lines with unit tests and no dependency.
- **A per-kind patch schema.** Drifts from the kind's schema, as above.

### D7. Partial redo

A partial redo is a patched keep (D6). The packs say: patch only what the identity change made wrong, and restate `relies_on` when the patched values rest on other sources.

### D8. The session closes its own questions; flags stay (RV-5)

Mitch's RV-5, 2026-12-21: "Close only the questions which have become answered, invalid or redundant as a result of the identity change." Only the session can judge that, so the app closes nothing on an identity change and gives the session a way to close its own questions.

- **Asked under a revision.** `ask` records, on each `/7` question about a lot, the lot's identity revision at that moment (`processing_question.identity_revision`, from the Match row). The lead's questions about a lot record it too.
- **A new tool, `close_question({question_id, reason, note?})`,** offered to every `/7` session (`STAGE_ONLY`). `reason` is `answered_by_change`, `invalid` or `redundant`; `note` is up to 500 characters. It closes an open question the session's current attempt asked, the rule `replaces` already uses (`handlers.service.ts:2058-2068`; an open question of an earlier attempt already reads as superseded, `history-entries.service.ts:308`): the question becomes `superseded`, the state readers already treat as closed, and a `processing_question_closure` row records the reason, the note, the closing attempt and the lot's identity revision. It runs in `withSession` with `capture: true`, as `ask` does, and locks the question row (`lockQuestion`), as an answer does. Closing a question this attempt already closed returns that closure and stores nothing. Any other question that is no longer open is refused as correctable, naming its state ("The operator answered this question; read the answer in your inbox."). A blocking question (BI-072 D12) stops blocking once closed.
- **The decision notice lists the session's open questions on the lot** with the revision each was asked under, and asks it to close each that the change answered, made invalid or made redundant, and to keep the rest. Flags stay and are listed, as before.
- **Until the session acts,** an open question stays open and a blocking one keeps blocking approval. Review shows an open question asked under an earlier identity revision than the lot's as "asked before the lot's identity changed".
- **A question with no revision.** A question asked before the lot had an identity (only the lead's) records none, is never marked, and its answer names no revisions.
- **The operator may still answer it.** An answer's capture edits are only a quantity from a number step and a note (`answerPlan`, `processing/sessions/session-answers.service.ts:76-91`); neither rests on the identity, so the answer commits as today, against the capture revision it names. The answer item tells the session the revision the question was asked under and the lot's revision now, so the session reads it in that light. An answer and a close race on the question row lock: whichever commits first wins, and the other is refused (`stale_question` for the answer, which Review shows as answered or closed; correctable for the close).
- **`ask`'s dedupe** covers only open and answered questions, so a closed question can be asked again.

Rejected:

- **Closing identity questions automatically** (the draft's recommendation). The app cannot tell whether a question about the identity is still valid; Mitch chose the session's judgement.
- **Refusing an answer to a question asked before the identity changed** until the session confirms it. It would hold the operator on the session; the answer's edits do not rest on the identity (RV-7: Mitch chose no confirmation step).
- **A new question state `withdrawn`.** Every reader of the question state (Review, `ask`'s dedupe, BI-072's blocking issues, the projections) would change; `superseded` with a closure row keeps them as they are.

This resolves BI-072's risk "a blocking question ends with a release": the question stays until the session or the operator ends it.

### D9. A lot group with one stale lot

The held lot waits in the group while the others run (`memberBlock`, "Per-lot handling inside a group"). The group is not told `lot_left`, keeps its cap and its slot, and waits without a slot only if all its lots wait. At the end of a turn, `retainHeldLotWaits` keeps the held lot's job waiting. A group that fails requeues its unfinished lots once, as today, the held one included. A lot that stays held for long keeps its membership; the claim's repair still tells the lead to publish the identity again.

### D10. A pinned media set after a region correction

A region correction keeps the observation's evidence version (`observation_version_mismatch`, `capture/evidence-observations.service.ts:1148-1150`); only the region or page within it changes. The session's media pin, which covers versions, still covers it, so no pin grows. An Images session views the corrected region on the pinned version with its image tools. Whether an earlier crop recipe still shows the item is its decision: keep or revise. An observation joining the lot from another version is not a correction; it takes "Lot sessions pick up observation changes", unchanged.

### D11. Replacing BI-072's interim release

BI-072 keeps release for a reading or region correction only through `onLeadIdentity` and the claim (its D6, last bullet). This change removes it there (D4), and with it:

- BI-072's requirement text "such a change SHALL still release the lot's Research and Images work that has run" and its scenario "A moved region stales the identity", replaced in this change's MODIFIED blocks;
- the docs BI-072 task 2 updates to say a reading or region change still releases the lot (`docs/agent-sessions.md`, the stage pipeline's architecture);
- BI-072's risk "a blocking question ends with a release" (D8);
- BI-072's deferred limit NS-7 (D1, D2).

### D12. Pack wording

Research's and Images' pack and guide rows for `shared-vm-agent/4` are replaced in place by migrations, as BI-070 to BI-072 did, with the pinned digests in `stage-policy.service.ts`:

- **PR-C:** an `identity_hold` means stop work on that lot at the end of the turn and go on with the others; the stale notice says what changed; the decision notice comes with the new identity; acknowledge it before publishing; for each open question listed, close it with `close_question` and the reason if the change answered it, made it invalid or made it redundant, and leave the others; a closed question can be asked again.
- **PR-D:** `keep_output` for an output that still holds; a patch of only what the change made wrong for one that partly holds, with `relies_on` restated when a cited source changed; a revised publish only when most of the output changes.

Examine's pack is unchanged: an identical identity's result says nothing was stored.

### D13. Order of events and retries

- **An identity change between a session's read and its store.** The session reads the lot, the identity changes, then it publishes or keeps: the store is refused by the identity check (D3) under the capture lock, and the hold reaches it by steering.
- **Between `keep_output`'s derived `relies_on` and its store.** Both run under the capture lock, so no identity writer lands between them.
- **The lead republishes the same content with a different confidence or sources.** Stored (D2) at the same revision; the outputs citing the replaced identity go stale and the session gets the same-revision decision notice. A store in flight that cites the replaced identity is refused as stale by `requireCurrentReliance` (`handlers.service.ts:1681`) with its cite-current message, whether or not the session has read the notice. No hold is sent while the replaced identity was current: the session's revision check still holds and nothing about the lot's identifiers changed.
- **Two identity changes before Match settles.** Two holds (distinct keys), two stale notices; the first settlement's `match` item is no longer current once the second search is requested, as today, so the session decides once, at the revision it acknowledges.
- **An identity changed back.** The content returns to an earlier one but the revision still advances, so the outputs pinned to the earlier revision stay non-current and the session decides again. Reusing an old revision number would let an output published two changes ago become current without a decision.
- **A Match question at settlement.** The lot waits on Match (`match_hold`, `holdInGroups`); the decision notice comes with the `match` item that ends that wait.
- **A stage the new outcome skips.** The lot leaves as `finished` (`finishLotWork`); its outputs are moot.
- **A binding that does not continue.** The stage is queued again, as today (non-goal).
- **A hold that lands after the turn's last tool call.** A control item; the parked group stays asleep; it is delivered with the next turn.
- **Retirement, Start fresh or failure while held.** As today: the lot leaves cancelled, moves to a new session, or is requeued once.
- **A question closed between two tool calls.** The session reads its inbox, then closes a question, then asks: `ask`'s dedupe already ignores the closed question, so the same question can be asked again. The operator answering in the gap between the session's read and its close makes the close refused naming the answer, which is in the session's inbox.
- **A question listed in a decision notice and closed before it is read.** The list is built when the notice is written; closing an already-closed question returns its closure, so a stale entry costs nothing.
- **Retries.** Every write is in its writer's transaction; a rolled-back write leaves no hold, notice, question closure or kept row. Hold and decision keys repeat on a retried write, and the append-once helper from BI-072 D2 drops a repeat.

## State, authority and failure behavior

| Field                                                                                                                                                                       | Meaning                                                                                                                           | Set by                                                                                                                   | Cleared by                                                                            | Read by                                                                                                                                                  | Invariant                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_match.identity_revision` (existing; new meaning)                                                                                                                | The lot's identity by content: advances only when D1's content changes                                                            | `requestSearch` through `nextIdentityRevision`                                                                           | Never; advances only                                                                  | Outcome pins, `recordPublishedUnder`, `effectiveMatch` through `match` items, the identity check (D3), `holdForIdentity`, `ask`'s question revision (D8) | Two consecutive identities with equal content have the same revision; different content, a higher one                                                                                                          |
| A session's effective identity revision (derived; no new storage)                                                                                                           | The identity the session works under for a lot                                                                                    | Sealing (`match.identity_revision`); acknowledging a `match` item (existing `agent_session_cursor`, `agent_session_ack`) | Never; moves forward with acknowledgements                                            | The identity check (D3), `workingUnder`, `continuable`                                                                                                   | A session stores nothing for a lot unless it equals the row's revision and the row's identity is current                                                                                                       |
| Group membership (`processing_attempt_lot`, existing)                                                                                                                       | The lot is one of the group's lots                                                                                                | The claim                                                                                                                | Skip, cancel, retire, failure, Start fresh, regroup, a binding that does not continue | Delivery lanes, the claim, settlement                                                                                                                    | Never ended by an identity change                                                                                                                                                                              |
| `identity_hold` changes in `agent_session_inbox` items on a group's lineage (new kind)                                                                                      | Stop work on this lot at the end of the turn; its identity is not current                                                         | `holdForIdentity`, keys `identity_hold:<lot>:rev:<revision>` and `identity_hold:<lot>:stale:<proposal>`                  | Never deleted; the group's control cursor acknowledges them                           | The control lane (`laneConditions`), steering, the control predicate in `session-reads.repository.ts:493`, history                                       | At most one per group, lot and key; sent only to a group whose active members include the lot                                                                                                                  |
| Stale notices (existing items on the lot's job lineage, reworded)                                                                                                           | What changed in the lot's identity and which of the session's outputs it staled                                                   | `observationCorrected`, `onLeadIdentity` (`identity:<proposal>`), `tellPartChoice`, `tellIdentity`                       | Never deleted; the lineage's cursor acknowledges them                                 | Delivery (parked while the lot waits), history                                                                                                           | Each stale row an item names was written in the same transaction                                                                                                                                               |
| Decision notices: `identity` and `proposal` changes in the `match` item; `identity:<proposal>:<lineage>` items for the same revision                                        | The lot runs again under this identity; decide on these outputs; these questions are open and may be closed; these flags are open | `sendMatchItem`; `onLeadIdentity` when an identity with equal content replaces a stale or current one                    | Never deleted; acknowledged by the cursor                                             | Delivery, `effectiveMatch` (the `match` item), history                                                                                                   | One per lineage, lot and settlement (`match` key) or replacing identity; lists every output to decide on                                                                                                       |
| `processing_question.identity_revision` (new column, nullable)                                                                                                              | The lot's identity revision when the question was asked                                                                           | `ask`, for a `/7` question about a lot, from the lot's Match row                                                         | Never                                                                                 | Review's "asked before the lot's identity changed" marker, the decision notice's question list, the answer item                                          | Set on every `/7` question about a lot; never above the lot's current revision                                                                                                                                 |
| `processing_question_closure` (new table: `question_id` primary key, reason `answered_by_change`, `invalid` or `redundant`, note, closing attempt, identity revision, time) | The asking session closed its own question, and why                                                                               | `close_question` (D8), with the question's state set to `superseded` in the same transaction                             | Never; immutable; removed with the batch                                              | Review's question history, the session's history, the sequence test                                                                                      | Only the asking attempt closes; a question has at most one of an answer, a replacement and a closure; a closed question blocks nothing                                                                         |
| `processing_proposal_kept` (new table: `proposal_id` primary key, `kept_from`, `lot_id`, `patch_bytes`, `patch_digest`)                                                     | This output is an earlier one kept for the lot's current identity, with the patch applied to it                                   | `keep_output`                                                                                                            | Never; immutable (`reject_authority_change`); removed with the batch                  | History, the Review record's source line, `keep_output`'s dedupe of a plain keep, the sequence test                                                      | Applying `patch_bytes` to `kept_from`'s value and replacing `relies_on` gives `proposal_id`'s value; both are `research/1` or `images/1` of the same kind, lot and job lineage; an empty patch is a plain keep |
| Proposal, message and `processing_proposal_match` rows `keep_output` writes (existing tables)                                                                               | The kept output, pinned to the outcome and identity revision it was kept under                                                    | `keep_output`, through `publish`'s store                                                                                 | Never                                                                                 | Every currentness reader, unchanged                                                                                                                      | As for any published output                                                                                                                                                                                    |
| Pack and guide rows for Research and Images, `shared-vm-agent/4`                                                                                                            | Their instructions                                                                                                                | Two migrations (PR-C, PR-D)                                                                                              | Never                                                                                 | Sealing, the claim's digest check, `read_guide`                                                                                                          | Their digests equal those pinned in `stage-policy.service.ts`                                                                                                                                                  |

- **Authority.** A session keeps only its own lot's earlier outputs, under the same checks as `publish`. No notice changes Capture or Match. Only the attempt that asked a question closes it; the operator answers it.
- **Failure.** Each step runs in its writer's transaction and fails with it: an identity publish whose hold cannot be written is refused whole.
- **Ordering.** `holdForIdentity` runs inside `requestSearch` after the Match row lock, before any stream head; `onLeadIdentity` already notifies under the same locks. Task 4.1 confirms the agent writer role's grants for the inbox writes on Examine's publish path.
- **Removed rows.** Batches and what hangs off them, at each pack cutover. Settings, credentials, profiles and the inventory binding stay.

## Verification strategy

- **Contract tests** (`contracts`): the `identity_hold` kind; `keep_output`'s arguments and result, and its patch operations, with refusals beside a valid control (no `proposal_id`, a path of nine segments, a segment with a capital letter, 65 operations, an over-long `relies_on`); `close_question`'s arguments with each reason and an unknown one refused; `unchanged` on the publish result; `kept_from` on the retained proposal; `identity_revision` and the closure on the retained question.
- **Unit tests** (`intake-server`): the identity content (equal for reordered aliases and different provenance, different for another alias kind or an undetermined manufacturer), with expected records written out in the test; `identityPinCurrent`'s decision table; `continuable`'s new table (started or not, binding continues or not, identity revision same or not); the outputs-to-decide-on selection; the patch applier (set, replace, append at the length, remove with later elements moving up, a missing parent and an index past the length refused, `schema_version`, `subject_id` and `relies_on` refused), with expected values written out in the test.
- **Integration tests** (`intake-server`, PostgreSQL), each refusal with a valid control: an identical identity storing nothing while the current one is current, the same content at High instead of Low being stored at the same revision with the citing outputs stale, the same-revision notice sent and no hold, and replacing a stale one at the same revision; an operator confirmation of Examine's identifiers keeping the revision; each writer of D4 keeping the lot in a running group with one hold and one decision notice; a lot before its group's first turn waiting instead of leaving; a binding change still requeuing (control); `close_question` on a blocking question clearing `question_unanswered`, refused for another lineage's question and for an answered one, and an identity change closing no question; an answer to a question asked under an earlier revision committing its quantity and naming both revisions to the session; `keep_output`'s checks, a plain keep's dedupe, a patch whose result `publish` would refuse being refused the same way, and BI-071's review kept by a plain keep and by a patch of an unused value, voided by a patch of a used one; Start fresh under the new check.
- **Functional tests:** `stage-briefs.functional.test.ts` and `lot-groups.functional.test.ts` extended with a group whose one lot's reading is corrected mid-turn: the lot stays, the other publishes, the held lot's session keeps one output whole and another with a patch, and closes one question.
- **Sequence test** (new, seeded; tasks 7 and 11): `intake-server/tests/processing/stale-lots-sequence.integration.test.ts`, in the pattern of `facts-identity-sequence.integration.test.ts`, run on the real server modules and PostgreSQL; the only stand-in is the owned fake inventory Match searches, which behaves as `tests/fixtures/README.md` describes. Events: the lead reading and publishing identities that are identical, have the same content with a different confidence or sources, or have different content; the operator correcting a reading, a region, a count and a same-item mark, choosing a Part, and moving the lot to another draft; Research publishing an amendment the app merges; Match settling with the same outcome, a new one, a question, a skip; a claim; group turns in which a session reads a lot and later publishes, keeps (plain or patched), asks with a blocking mark or closes a question, with events injected between that read and that store, and between turns; the operator answering a question, including one the session is closing in the same step order (answer then close, close then answer); `read_inbox`; an item steered into a turn; a session finishing; the wake sweep; Start fresh; retirement. Invariants after every step:
  - no stored identity is identical to the one it replaced while that one was current; every output citing a replaced identity proposal is stale;
  - after the same content is republished with another confidence, the lot's BI-071 outcome follows the newest identity's levels (no field stays asked on a level the current identity no longer gives);
  - no group membership ended because of an identity change: every ended membership has a cause in skip, cancel, retire, failure, Start fresh, regroup or a non-continuing binding;
  - every current `research/1` or `images/1` is pinned to the lot's current outcome and identity revision, and was published or kept by a session that had acknowledged that revision;
  - no store succeeded for a lot whose identity check failed at that moment;
  - two consecutive identities of a lot have equal revisions exactly when their D1 content is equal; an identical identity published while the current one is current stored nothing and sent nothing;
  - every lineage whose output on the lot stopped being current through an identity change has a decision notice naming it, unless the lineage is no longer live or the stage was skipped;
  - no idle session was woken by a hold or a parked stale notice alone;
  - every kept output's value is its source's with the stored patch applied and `relies_on` replaced, and validates against its kind;
  - no identity change closed a question: every closed question has an answer, a replacement, a closure by the attempt that asked it, or a later attempt of its job, and at most one of the first three;
  - no closed question blocks approval, and an open blocking question blocks it until answered or closed;
  - every open question a Research or Images session asked on a lot under an older identity revision than the lot's is listed in a decision notice delivered or pending for that session, unless the lot has left the session;
  - every flag survives an identity change;
  - the seed and the sequence are printed on failure.
- **Live VM check** (task 12, Mitch's go-ahead): one batch of three lots on `bench-agent-m1-local`, Research and Images in groups of at least two. Correct one lot's reading after both have published; see the lot stay in both groups, the hold reach the running turn, the decision notice after Match settles, and each session keep, patch or revise, and close the questions the change settled. Then have the lead publish the same identity again and see nothing happen.

Core flows touched:

| Flow                | What changes                                                                                           | Evidence                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing-rework` | An identity change keeps the lot and asks the session to decide                                        | `intake-server/tests/processing/facts-identity-sequence.integration.test.ts`, updated: a republish no longer releases; the new sequence test joins the flow |
| `processing-stages` | Research and Images continue through an identity change; `keep_output`                                 | `intake-server/tests/processing/stage-briefs.functional.test.ts`, extended                                                                                  |
| `processing-match`  | The identity revision follows content; settlement continues every live session whose binding continues | `intake-server/tests/processing/match.integration.test.ts`, extended with an equal identity keeping the revision and outcome                                |
| `processing-images` | Images keeps or revises its crops after a region correction                                            | `intake-server/src/agents/tools/image-tools.service.functional.test.ts`, extended with `keep_output` of an `images/1`                                       |

## Migration, rollout and recovery

- PR-C: a migration adding `processing_question.identity_revision` and `processing_question_closure` with its immutable trigger and grants, and replacing Research's and Images' pack and guide rows (the hold, decision and closing wording). PR-D: a migration adding `processing_proposal_kept` with its patch columns, immutable trigger and grants (agent writer insert, runtime select), and replacing the same pack rows again with the `keep_output` wording.
- Each of those pull requests states that existing batches must be removed first and names them; on a development machine `pnpm dev:wipe-batches` removes them. Nothing is backfilled. PR-B changes no stored shape: revisions written before it keep their numbers, and the next identity is compared by content.
- The server and the frontend ship the contract additions together.
- Rollback is reverting the pull requests and removing batches again.

## Risks and open decisions

- **Decided: RV-1 to RV-6** ([notes.md](notes.md#decisions)), on 2026-12-21.
- **Decided: RV-7.** An answer to a question asked before the identity changed commits as today, with no confirmation; Review marks the question (D8).
- **Risk: a session keeps an output that no longer holds.** Keeping is advice; the operator still reviews the lot, Match's decision and BI-071's outcome rules still gate approval. The live check reads what agents keep and why.
- **Risk: a lot held for long.** If the lead never publishes a new identity after a correction, the lot waits in its group. The claim's repair tells the lead; the operator can Start fresh. Unchanged from today's wait after the first turn.
- **Trade-off: content outside the identity core** (D1, D2). An identity that differs only outside D1's content (a confidence, a source, a reworded reason) is stored at the same revision, so its citing outputs go stale and the session plain-keeps them; only an identical identity is skipped. An operator identity confirming Examine's identifiers no longer advances the revision.
- **Unverified: where BI-071 records an undetermined identity field** for D1's content. Task 2.1.
- **Unverified: whether a hold steered as a turn ends is lost.** BI-072 task 12's (b) answers it for every steered item; D3 makes a lost hold harmless.
- **Dependency: BI-072.** This change's PR-C changes the paths BI-072 PR-B, PR-C and PR-D change, and its packs start from BI-072's text and digests. Its MODIFIED requirements are drafted from BI-072's delta text; PR-Z re-copies them from the main specs once BI-072 has synced.
- **Dependency: BI-071 PR-B** for the identity's `undetermined` fields.
