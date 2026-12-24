# bi-072-notify-sessions-of-overrides

Status: proposed. The [proposal](proposal.md), [design](design.md), [delta specs](specs/) and [tasks](tasks.md) take over from this brief, which keeps the discussion they come from. It is the third of four changes agreed on 2026-12-18; [`bi-070-confidence-and-sources-on-every-value`](../archive/2026-12-20-bi-070-confidence-and-sources-on-every-value/proposal.md) lists all four. Legacy ID: [BI-072](.openspec.yaml).

## Intended outcome

When the operator overturns or overrides an agent's value, or answers a question so that a different or new value is accepted, the session that gave the value is told so it can follow up. Every session that depended on the value is then told as well.

## Where this came from

The last line of Mitch's notes of 2026-12-18:

> All operator overturns/overrides or answers which lead to a different or new value becoming accepted should notify the originating agent, so it can perform any necessary follow-up. Then any other agents which depended on or used the value should also be notified so that they can make any needed changes.

## What was agreed

- **Two audiences, in order.** First the originating session, then the sessions that used the value.
- **Reliance per value, not per proposal.** A later output records which fact or identity revision it read, for identity and quantity first.
- **A changed fact becomes a notice, not a release.** A changed quantity or date code reaches the running session as a notice, and release is left for real identity changes.

## What exists today that this builds on

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-18.

- **Reliance is recorded per proposal.** Every proposal carries `relies_on` (`contracts/src/processing.ts`, `ProcessingReliance`): coarse field names plus sources, which can be a note, a media version, an evidence observation at a revision, a lot's observation set at a version, an inbox item or another proposal.
- **Staleness already cascades and notifies.** When a source is superseded, `markStale` and `cascadeAll` (`processing/currentness.service.ts`) mark what was built on it, by lineage, and `notifyRevision` sends each affected session one `bench-intake-revision/2` item naming the fields, a reason and the changes. `onLeadIdentity` (`processing/stable-identity.service.ts`) does this when Examine republishes an identity.
- **A revision item carries who made the change** (`contracts/src/sessions.ts`): the operator, a session with its stage and attempt, Match or the app.
- **Delivery and wake-up exist.** A new inbox item resumes a session that is waiting, finished or interrupted (`RESUMABLE` in `agents/session/session-runner.service.ts`, `queueSessionResume`, and the wake sweep in `session-execution.service.ts`). A running turn is fed pending items mid-turn (`nextGroupDelivery` in `agents/session/lot-delivery.service.ts`): the group's control lane first, then each runnable lot's lane. Settlement acknowledges each lane only through what the provider accepted.
- **The blunt case this replaces.** Today a changed identity releases the lot from its Research and Images sessions and requeues it: `queueLotWork` with `requeue`, then `supersedeJobAttempts`, `endGroupMembership` and a `lot_left` notice to the group (`processing/lot-work.service.ts`, `lot-groups.service.ts`). The lot comes back as a new unclaimed job and is sealed into a new session. In the batch studied on 2026-12-17, one lot took that path once and produced two extra sessions.
- **Operator corrections are already facts in a brief.** A brief carries `correction` and `lot_edit` entries, and stage packs weigh human-provided facts first.

## What is missing

- **The originating session may not be told.** A notice goes to sessions whose proposals relied on the changed source, which is not the same as the session that gave the value. Not verified: which operator overrides in Review already reach the session that gave the value. Planning this change starts by listing them.
- **Reliance is too coarse to target readers.** `relies_on.fields` says "identity" or "quantity", not which value. A session that used only the date code cannot be told apart from one that used the MPN.
- **An observation edit makes the identity stale whatever was edited.** The identity keeps each member observation's revision, so correcting a visible count marks the identity stale and releases the lot, even though `bi-070-confidence-and-sources-on-every-value` moves the quantity out of the identity. That change defers this limit to here.
- **A session is not told when a lot's fact changes.** After `bi-070-confidence-and-sources-on-every-value`, a fact Examine republishes reaches a working session only through its brief's current view. That change defers this limit to here too.
- **The lead is not told when the operator settles a field.** Once [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) lands, an operator's quantity no longer makes Examine's facts stale, so the lead gets no stale notice for it (its design D7), and a field question's answer is stored only as the operator's edit, so the lead is never sent it (its design D6).

## Relation to other work

- Needs `bi-070-confidence-and-sources-on-every-value` (a lot's facts recorded apart from its identity) and [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) (answers that set an accepted value).
- Its notice delivery is what [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) builds on: a notice that carries new work to a running or finished session and wakes it.
- [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) builds on it, replacing the interim release on a reading or region change.
- A fuller version of per-value reliance was discussed as a "fact ledger": every fact its own record with value, level, sources, origin session and state, and every later stage recording the fact revisions it read. `bi-070-confidence-and-sources-on-every-value` records Examine's fields with their own levels and sources, as one facts record for each lot; this change adds the reading side.

## Open decisions

Mitch decided these four, and four more the plan raised, on 2026-12-21. [notes.md](notes.md#decisions) records them as NS-1 to NS-8:

- Which values get per-value reliance beyond identity and quantity (NS-1: quantity, packaging, date code and condition).
- Whether a notice wakes a finished session or waits for its next turn (NS-2: it wakes after a quiet period).
- Which observation edits should still make an identity stale, once reliance is per value (NS-3: reading and region, as an interim owned by [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/)).
- Whether the originating session is told of every override, or only of one that changes the value (NS-4: only one that changes it).
