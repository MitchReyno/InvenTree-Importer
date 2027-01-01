# revalidate-stale-lots-in-session

Status: in progress. The [proposal](proposal.md), [design](design.md), [delta specs](specs/) and [tasks](tasks.md) take over from this brief, which keeps the discussion they come from. Mitch decided RV-1 to RV-7 on 2026-12-21; RV-8 was decided on 2026-12-29 ([notes](notes.md#decisions)). Split out of [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) on 2026-12-21, when Mitch decided its NS-3 and NS-7 ([notes](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/notes.md#decisions)).

## Intended outcome

When a lot's identity goes stale because the operator corrected a reading or a region, the Research and Images sessions already working on the lot keep it. Each is told that the lot went stale and why, and decides whether to redo all of its work, part of it or none: it either marks its earlier output valid for the lot's new revision, or publishes a revised output. An identity that Examine publishes again unchanged causes no redo at all.

## Where this came from

Mitch's answer to NS-3 on 2026-12-21, in substance: count and same-item corrections should not make the identity stale, and `bi-072-notify-sessions-of-overrides` does that now. A reading or region correction still releases the lot there, but only as an interim. His intent for those is not release: notify the existing Research or Images session that the lot went stale and why, and let that session decide on a full or partial redo, either marking its previous output valid for the new revision or publishing a revised output.

His answer to NS-7 the same day deferred to this change the question of whether an identity Examine publishes again unchanged should still release the lot.

## What was agreed

- **No release for a stale identity.** A reading or region correction, or a republished identity, reaches the running or finished session as a notice, not a release and requeue.
- **The session decides the redo.** It may keep its output for the new revision, whole or with a patch of what changed, or publish a new one.
- **An unchanged republish is not a change.** An identity published again with the same content causes no redo.
- **`bi-072-notify-sessions-of-overrides` keeps release for now.** Its release on a reading or region change is interim, owned by this change.

## What exists today that this builds on

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-21.

- **The release path.** When Examine publishes an identity for a `/7` lot whose Research or Images work has run, `onLeadIdentity` (`processing/stable-identity.service.ts:93`) releases that work: `releaseSuccessor` (line 308) marks its current proposals stale (`source_superseded`) and tells the session in a revision, then `supersedeJobAttempts` (`processing/supersede.service.ts:21`) supersedes the job's attempts and their open questions, and in a lot group `endGroupMembership` (`processing/lot-groups.service.ts:98`) ends the membership and sends the group a `lot_left` notice. When Match's search settles, `reconcileOutcomeStages` (`processing/match/queue.service.ts:151`) queues the stage again (`queueJob`, then `queueLotWork` with `requeue`, `processing/lot-work.service.ts:81`), unless `continuable` finds the session's sealed identity proposals still in the lot's identity; that is also how an operator's identity correction and another session's amendment release a lot. The lot comes back as a new unclaimed job and is sealed into a new session. (Corrected 2026-12-21: the brief first said `onLeadIdentity` requeues through `queueLotWork`, and placed `leaveGroup`, which is in `lot-work.service.ts:205`, in `lot-groups.service.ts`.)
- **The identity revision follows the proposal.** `nextIdentityRevision` (`processing/match/state.service.ts:198`) advances the lot's identity revision whenever `identityCore` (line 70) differs, and an Examine identity names its proposal (`contracts/src/match.ts`, `MatchIdentity`), so every republish is a new revision even when the MPN, manufacturer and keys are the same.
- **A stale identity before a first turn.** `claimGroupLots` (`agents/session/group/group-turn.service.ts:137`) releases a lot whose pin broke before its first turn; after it, the lot waits in the group (`memberBlock`, block `identity`) while the others run.
- **Notices that settle and arrive in turn.** `bi-072-notify-sessions-of-overrides` adds `override` and `value` notices, the quiet period before they wake an idle session, a live check that steered notices reach a running agent (and, if needed, that an item accepted as a turn ends stays pending), and the session's ways to respond (a question that blocks approval, a suggestion, a flagged problem). Delivery itself is today's steering, `read_inbox` and resume.
- **Outputs pin the identity.** Research and Images outputs record the Match outcome and identity revision they were published under (`recordPublishedUnder` in `agents/tools/handlers.service.ts`), and Review and the in-force reads check those pins. The claim and publish check something else: the identity proposals the session's input sealed (`pinned_proposal_ids`).

## What is missing

- **A way for a session to say its output still holds.** No tool marks an earlier output valid for a newer identity revision; the only way back to current is publishing again.
- **A stale notice that keeps the lot.** Every `/7` identity change that reaches running work releases it.
- **A revision that follows content.** An identity's revision changes when its proposal does, not when what the lot is changes.
- **Checked during planning:** after its first turn, a lot group already keeps its other lots running while one lot waits on its identity; a region correction cannot change the observation's evidence version (`observation_version_mismatch`, `capture/evidence-observations.service.ts:1148`), so a pinned media set still covers it.

## Relation to other work

- Needs [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) (BI-072): its notices, quiet period, steering check and session responses.
- [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) (BI-068) lists this change as a prerequisite, since both change how lots stay in running sessions.

## Decisions

Planning drafted each with a recommendation, and added a sixth (RV-6: which identity changes keep the lot). [notes.md](notes.md#decisions) records them as RV-1 to RV-6, all decided by Mitch on 2026-12-21: a `keep_output` tool, taking a patch of the changed fields; a revision that follows what the identity says; a lot before its first turn waits in its group; the session closes only the questions the identity change answered, made invalid or made redundant; every identity change keeps the lot (Examine's, an operator's identity correction, an amendment), while a Part choice that relinks the lot is a Match decision and still requeues. The revision raised RV-7, decided the same day: an answer to a question asked before the identity changed commits as today.

- How a session marks an earlier output valid for a new revision: decided, RV-1 (a `keep_output` tool).
- Whether a partial redo keeps the unaffected values of the earlier output current: decided, RV-2 (`keep_output` takes a patch).
- What the identity revision follows: decided, RV-3 (what the identity says).
- Whether a lot that has not had its first turn is still released: decided, RV-4 (it waits in its group).
- What happens to a session's open questions and flags on a lot whose identity went stale: decided, RV-5 (the session closes the ones the change settled; flags stay).
