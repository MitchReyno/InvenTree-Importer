# Design assessment

## Context and grounding

The session worker's claim pass (`claimLotGroups`, `lot-claim.service.ts`) first settles failed groups and then claims waiting lots. Every change of a lot's work goes through `lot-work.service.ts`.

## Goals and constraints

- A finished lot whose output is no longer in force must not be left with an unread notice and no session, whenever the notice comes.
- Output still in force must stay visible.
- One rule for every kind of notice, since a fix for each would miss the next kind.
- A lot whose sessions keep failing must stop, and the operator must see it.

## Decisions and alternatives

### DA-1. The claim pass looks for the lots, whenever the notice came

After settling failed groups, each pass finds the lots that are `ready`, were `finished` by a failed attempt that is still their current one, have no output in force from that attempt, and have an unread item that would wake a session (`selectNoticedFinishedLots`). It queues each again as recovery queues unfinished lots, keeping the mode and step instructions. The next pass sees what this one missed, so a notice before, during or after the failure, or during recovery, needs no case of its own. In force means what it means when the group is settled (`inForceLotProposalSql`): not stale, and published under the lot's outcome and identity now.

Each lot is read again under the batch's Capture lock, which every notice shares, so a notice is either seen or left for the next pass.

**Rejected:** deciding in `settleFailedGroup`. It would miss every later notice, which the issue is mainly about. **Rejected:** requeueing where a notice is sent. Every sender, now and later, would have to do it.

**Rejected for now:** starting the lot for notices that leave the output in force. Processing, Records and Review show only the current attempt's output, so queueing the lot would hide output that still stands, for good if the new session publishes nothing. Those reads must first show the last output in force ([#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638)).

### DA-2. The limit is the one unfinished lots have

If the lot's group before this one failed too, with no Start fresh since, the notice leaves the lot Failed (`previousGroupFailed`). Here a failed group counts even if it had finished the lot. For unfinished work the rule is unchanged, so a lot started again for a notice still gets its one retry: at most three sessions run in a row without the operator.

At the limit the job goes from `ready` to `failed` and keeps its attempt. Processing and Needs you then show it as failed. A notice that comes later waits with the others.

**Rejected:** leaving the lot Done at the limit. Nothing would show that a notice went unread. **Rejected:** ending the queue entry instead, as the claim does for a lot over the input limits. That clears the attempt, and Processing doesn't list such a lot ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)).

### DA-3. Start fresh takes a lot its failed session finished

`replaceableSession` accepts a `finished` membership once the session has failed. The lot at the limit needs it, and it also lets the operator repeat a Done lot whose session is gone. Match's own checks still refuse a stage it skips or holds.

### DA-4. A lot Match wouldn't start is left alone

The pass asks what Start fresh asks of a lot with no session (`preclaimRestartRefusal`). While Match holds the lot, or its identity isn't current, the lot stays as it is, as a held lot of a live group isn't woken. A later pass starts it.

### DA-5. The pass checks that the lot fits before queueing it

The pass asks what the claim would ask: the same media, and an input sealed with the same identity, mode and step instructions (`fitsSession`, which shares `sealable` with the claim). When either is over its limit, the job goes from `ready` to `failed` on its existing attempt, as at the limit in DA-2, so it is never queued and the operator still sees it. Anything else that holds the lot back, such as a selected attachment, leaves it to wait in the queue with its reason, like any other lot.

**Rejected:** queueing the lot and restoring its last attempt when the claim finds it too large. An old attempt put back for display then also decided how Start fresh treats the lot, which refused it after a new identity and could strand a message moved by an earlier Start fresh.

### DA-6. A lot too large only for its group goes alone

A lot's input also names every lot of its group, about 39 bytes each, so a lot that passed DA-5's check alone could still be refused in a group. When the claim refuses one of several lots for its size, it seals that lot again alone, as it already did for the first lot when the group's combined media was too much (`sealGroup`). Only a lot refused alone fails. The others are claimed in the next round. The lot going alone waits out the quiet period, unless the group's oldest lot has waited long enough.

**Rejected:** checking the lot in DA-5 against the largest possible group. That would mark Failed a lot that a session of its own can take, and leave the same defect for every other lot ([#1266](https://github.com/MitchReyno/InvenTree-Importer/issues/1266)).

## Architecture, contracts and state

Nothing new is stored. The existing state is read and changed as follows.

| Field                                     | Meaning                                               | Set by                                                         | Cleared by                                                            | Read by                                               | Invariant                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_job.state` of a finished lot  | `ready` is Done; `failed` waits for the operator      | `settleFailedGroup` (`ready`); `restartFinishedLot` (`failed`) | `restartFinishedLot`, Match or Start fresh, which queue the lot again | The pass, Match, Processing and Needs you             | After a pass, a lot Match lets start is not `ready` with a failed session, no output in force and an unread notice that would wake one |
| `processing_attempt_lot.state` `finished` | The lot's part in that group ended with its work done | `settleFailedGroup`; Match when it skips the stage             | Never                                                                 | The pass, `previousGroupFailed`, `replaceableSession` | Final once set                                                                                                                         |
| `processing_lot_restart`                  | The operator started the lot fresh                    | Start fresh                                                    | Never                                                                 | `previousGroupFailed`                                 | Failures before it don't count towards the limit                                                                                       |

- **Concurrency:** the batch's Capture lock orders the pass against Start, cancel, regroup and Match. If Match queued the lot first, the read under the lock finds nothing.
- **Slot:** a queued lot waits until its failed worker's slot is released, as `selectClaimableJobs` already requires.
- **Paused and archived batches** are skipped, as the wake sweep skips them.

## Verification strategy

- Unit: the limit, the mode and step text kept, Start fresh for a finished lot, and a pass over a noticed lot.
- PostgreSQL: a count correction, a value notice before and after it settles, a notice that leaves the output in force alone and before one that doesn't, a new identity, a first notice between recovery's steps, a paused batch, the limit with Start fresh, an input and media grown too large, and a lot whose input fits alone but not in its group.
- Sequence: `intake/finished-lot-notices` runs random orders of deliveries, acknowledgements, publishes, turn ends, failures, passes, answers that confirm the quantity, count corrections, changed quantities, new identities and Start fresh. Notices also land between a delivery and its acknowledgement, and before each read and transaction of a pass. It checks that output in force stays on the lot's current attempt, that a notice left without a session is only ever beside such output or on a Failed lot, that an acknowledgement covers only the items the read returned, and that the limit holds.

Core flows touched: None. No registered flow covers a failed group's recovery.

## Migration, rollout and recovery

None needed. The first pass starts lots that are already waiting this way.

## Risks and open decisions

- A notice that leaves the output in force waits until the stage next starts, and nothing shows it ([#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638)).
- A lot over the media limit is Failed, but reads as superseded until its media fits ([#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639)).
- A lot that fits when it is queued and grows too large before its claim fails without being listed in Processing, as any queued lot does ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)). So does an unfinished lot that is requeued after a failure.
- A session that acted on a notice and failed before acknowledging it leaves the notice unread, so the lot is started once more. That repeats work and loses none.
- Match can start such a lot once more past the limit when a search settles, with the decision unchanged, before the next pass ([#1637](https://github.com/MitchReyno/InvenTree-Importer/issues/1637)).
- Two failures count as in a row even when Match queued the lot for a new identity between them. The lot is then Failed one session early, and Start fresh starts it.
