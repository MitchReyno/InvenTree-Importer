# bi-068-join-running-lot-group-sessions

Status: proposed. The [proposal](proposal.md), [design](design.md), [delta spec](specs/processing-agent-sessions/spec.md) and [tasks](tasks.md) take over from this brief, which keeps the history they come from. It is the last of four changes agreed on 2026-12-18; [`bi-070-confidence-and-sources-on-every-value`](../archive/2026-12-20-bi-070-confidence-and-sources-on-every-value/proposal.md) lists all four. Legacy ID: [BI-068](.openspec.yaml).

## Intended outcome

A Research or Images lot that becomes ready after a session was formed joins an existing session of its batch and stage, when the mode and step text match and the session has room under its cap, instead of starting a new session.

## Where this came from

Mitch reported on 2026-12-17 that batches ran several Research and Images sessions when fewer than ten lots were uploaded, and said that lots "should be adding items onto existing sessions if the cap hasn't been reached" and "should join a running session".

## What the batch showed

One batch of eight lots, read from the development database that day (the batch has since been removed):

- Match cleared the eight lots over 27 seconds: one at 12:35:03, then seven between 12:35:25 and 12:35:30, about a second apart.
- The claim sealed six Research and six Images sessions between 12:35:03 and 12:36:28. The largest held four lots. The caps were 10 for Research and 20 for Images, and neither was reached.
- Session concurrency was 2. The first lot's two sessions took both slots at 12:35:03, so the other ten sessions were sealed with nowhere to run.
- Two lots were in identify mode and could not share a session with the six in full mode.
- One lot's identity changed after it was sealed. It was released from both its groups and sealed again, alone, a second later: two more sessions.

## Why it happened

Paths are under `intake-server/src`.

- A lot is put on a session in one place only: `claimGroup` (`processing/lot-claim.service.ts`), in the transaction that creates the session. The rule was decided on 2026-11-23 and is in the main spec and `intake-server/src/processing/ARCHITECTURE.md`: a session never takes a lot after its claim, so its inputs stay sealed. The main spec says a lot that becomes ready after the claim goes to a new session.
- The claim sweep ran on every pass of the session worker, about twice a second, and sealed whatever was unclaimed at that instant.
- Match settles lots one at a time, each after its own inventory reads, so a batch's lots become ready about a second apart.
- `sameGroupTerms` requires the same Match mode and the same step text.
- A released lot returns to the queue as a new unclaimed job and cannot rejoin the session it left: its membership row for that attempt already exists.

## What is already fixed, and what is left

A direct fix outside any OpenSpec change (#1041) makes the claim wait: it seals a group only when a session queued now could take a slot, and the stage's queue has had no new lot for 20 seconds or the claim can fill a group to the cap. That covers lots that arrive seconds apart or while every slot is busy.

It does not cover a lot that arrives minutes later while a slot is free. That lot still gets a session to itself. The earlier changes in this set make that case more common:

- A Match question holds a lot's Research and Images until the operator answers.
- [`bi-050-match-provisional-answers`](../bi-050-match-provisional-answers/) queues a lot's stages at once and releases the lot again if the operator later changes the answer.
- [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) adds field holds on later stages.

## What a join has to change

What one claim writes today, all of it fixed when the session is created:

- One sealed input for each lot, which names every lot of the group (`group: { lot_ids, lots_per_session }`) and is hashed whole.
- One command for the session, which names only the first lot's input.
- One media pin for the command, covering the union of the lots' media. A later pin with other bytes or versions is refused (`media_command_pin_scope_changed`).
- The session's opening message, built once, on the turn that opens the provider conversation, from the lots it has then. Its brief budget is shared evenly across those lots.

At runtime the member list is always read from the membership rows, not from the sealed `lot_ids`, and each tool call acts as one lot. So the runtime already follows membership; it is the sealed input, the media pin and the opening that assume a fixed group.

## The earlier plan and what review found

A full plan for this change was drafted in #1009 and stopped after two review rounds that did not converge. That pull request is superseded by this brief. Round one's four blocking findings were addressed. Round two found six more of the same kind, each about a lot arriving at a session that has already started:

1. **Media size.** The byte limit applies to a whole sealed input, so comparing sets of version IDs cannot show that a joined lot still fits.
2. **Settings lock.** The claim's database role cannot take the row lock the plan used on agent settings; a settings save takes an advisory lock instead.
3. **Instruction.** A lot joining mid-turn arrives without its instruction. The join notice itself has to carry it.
4. **Late acknowledgement.** An acknowledgement that arrives late can leave a joined lot marked ready with no work done.
5. **Proof of delivery.** The group's control cursor cannot prove that a session never saw a lot.
6. **Recovery.** Recovery was planned on a connection that cannot requeue a lot, and it treated a lost provider conversation as an interruption.

Findings 3 to 5 are about delivering new work to a running session and knowing it arrived. That is the delivery [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) builds, which is why this change comes after it.

## Relation to other work

- Needs [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) and [`revalidate-stale-lots-in-session`](../archive/2027-01-02-revalidate-stale-lots-in-session/): both change how lots stay in running sessions.
- The direct fix's quiet period and slot check stay in place. A join is tried first for a late lot, and the claim's wait covers the rest.

## Open decisions

All settled on 2026-12-29:

- **Joining mid-turn:** no. The lot waits for the turn to end, and [`join-lots-mid-turn`](../join-lots-mid-turn/) follows (Mitch, JL-1).
- **Finished sessions:** a setting: always, within an hour of finishing, or never (Mitch, JL-2).
- **A session that has lost its provider conversation:** goes back to how it was, and the lot gets a new session ([D6](design.md#d6-a-failed-introduction-leaves-no-trace-on-the-session)).
- **A released lot rejoining the session it left:** no ([D3](design.md#d3-which-session-matches)).
- **How the media pin grows:** it doesn't need to ([D5](design.md#d5-no-media-pin-for-a-joined-lot)).
