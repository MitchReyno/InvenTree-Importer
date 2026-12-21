# revalidate-stale-lots-in-session

Status: brief only. No proposal, design or tasks yet. Split out of [`bi-072-notify-sessions-of-overrides`](../bi-072-notify-sessions-of-overrides/) on 2026-12-21, when Mitch decided its NS-3 and NS-7 ([notes](../bi-072-notify-sessions-of-overrides/notes.md#decisions)).

## Intended outcome

When a lot's identity goes stale because the operator corrected a reading or a region, the Research and Images sessions already working on the lot keep it. Each is told that the lot went stale and why, and decides whether to redo all of its work, part of it or none: it either marks its earlier output valid for the lot's new revision, or publishes a revised output. An identity that Examine publishes again unchanged causes no redo at all.

## Where this came from

Mitch's answer to NS-3 on 2026-12-21, in substance: count and same-item corrections should not make the identity stale, and `bi-072-notify-sessions-of-overrides` does that now. A reading or region correction still releases the lot there, but only as an interim. His intent for those is not release: notify the existing Research or Images session that the lot went stale and why, and let that session decide on a full or partial redo, either marking its previous output valid for the new revision or publishing a revised output.

His answer to NS-7 the same day deferred to this change the question of whether an identity Examine publishes again unchanged should still release the lot.

## What was agreed

- **No release for a stale identity.** A reading or region correction, or a republished identity, reaches the running or finished session as a notice, not a release and requeue.
- **The session decides the redo.** It may keep its output, mark it valid for the new revision, or publish a revised one.
- **An unchanged republish is not a change.** An identity published again with the same content causes no redo.
- **`bi-072-notify-sessions-of-overrides` keeps release for now.** Its release on a reading or region change is interim, owned by this change.

## What exists today that this builds on

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-21.

- **The release path.** When Examine publishes an identity for a `/7` lot whose Research or Images work has run, `onLeadIdentity` (`processing/stable-identity.service.ts:93`) releases that work: `releaseSuccessor` (line 308) marks its current proposals stale (`source_superseded`), tells the session in a revision, and the job is queued again from the new identity. `queueLotWork` with `requeue` (`processing/lot-work.service.ts:81`) makes whatever holds the lot leave it: `supersedeJobAttempts` (`processing/supersede.service.ts:21`) supersedes the job's attempts and their open questions, and in a lot group `leaveGroup` and `endGroupMembership` (`processing/lot-groups.service.ts:98`) end the membership and send the group a `lot_left` notice. The lot comes back as a new unclaimed job and is sealed into a new session.
- **The identity revision follows the proposal.** `nextIdentityRevision` (`processing/match/state.service.ts:198`) advances the lot's identity revision whenever `identityCore` (line 70) differs, and an Examine identity names its proposal (`contracts/src/match.ts`, `MatchIdentity`), so every republish is a new revision even when the MPN, manufacturer and keys are the same.
- **A stale identity before a first turn.** `claimGroupLots` (`agents/session/group/group-turn.service.ts:137`) releases a lot whose pin broke before its first turn.
- **Notices that settle and arrive in turn.** `bi-072-notify-sessions-of-overrides` adds `override` and `value` notices, the quiet period before they wake an idle session, a live check that steered notices reach a running agent (and, if needed, that an item accepted as a turn ends stays pending), and the session's ways to respond (a question that blocks approval, a suggestion, a flagged problem). Delivery itself is today's steering, `read_inbox` and resume.
- **Outputs pin the identity.** Research and Images outputs record the Match outcome and identity revision they were published under (`recordPublishedUnder` in `agents/tools/handlers.service.ts`), and the claim and Review check those pins.

## What is missing

- **A way for a session to say its output still holds.** No tool marks an earlier output valid for a newer identity revision; the only way back to current is publishing again.
- **A stale notice that keeps the lot.** Every `/7` identity change that reaches running work releases it.
- **A revision that follows content.** An identity's revision changes when its proposal does, not when what the lot is changes.
- **Not verified:** what a lot group does with one stale lot while its other lots stay current, and how a pinned media set follows a corrected region.

## Relation to other work

- Needs [`bi-072-notify-sessions-of-overrides`](../bi-072-notify-sessions-of-overrides/) (BI-072): its notices, quiet period, steering check and session responses.
- [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) (BI-068) lists this change as a prerequisite, since both change how lots stay in running sessions.

## Open decisions

- How a session marks an earlier output valid for a new revision: a new tool, or a `publish` that cites the earlier output.
- Whether a partial redo keeps the unaffected values of the earlier output current.
- What the identity revision follows: the MPN, manufacturer and keys only, or everything but the proposal ID.
- Whether a lot that has not had its first turn is still released, as `claimGroupLots` does today.
- What happens to a session's open questions and flags on a lot whose identity went stale.
