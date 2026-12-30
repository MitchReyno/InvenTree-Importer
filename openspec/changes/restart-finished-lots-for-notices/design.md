# Design assessment

## Context and grounding

The session worker's claim pass (`claimLotGroups`, `lot-claim.service.ts`) first settles failed groups and then claims waiting lots. Every change of a lot's work goes through `lot-work.service.ts`.

## Goals and constraints

- No notice may be left with no session to read it, whenever it comes.
- One rule for every kind of notice, since a fix for each would miss the next kind.
- A lot whose sessions keep failing must stop, and the operator must see it.

## Decisions and alternatives

### DA-1. The claim pass looks for the lots, whenever the notice came

After settling failed groups, each pass finds the lots that are `ready`, were `finished` by a failed attempt that is still their current one, and have an unread item that would wake a session (`selectNoticedFinishedLots`). It queues each again as recovery queues unfinished lots, keeping the mode and step instructions. The next pass sees what this one missed, so a notice before, during or after the failure, or during recovery, needs no case of its own.

Each lot is read again under the batch's Capture lock, which every notice shares, so a notice is either seen or left for the next pass.

**Rejected:** deciding in `settleFailedGroup`. It would miss every later notice, which the issue is mainly about. **Rejected:** requeueing where a notice is sent. Every sender, now and later, would have to do it.

### DA-2. The limit is the one unfinished lots have

If the lot's group before this one failed too, with no Start fresh since, the notice leaves the lot Failed (`previousGroupFailed`). Here a failed group counts even if it had finished the lot. For unfinished work the rule is unchanged, so a lot started again for a notice still gets its one retry: at most three sessions run in a row without the operator.

At the limit the job goes from `ready` to `failed` and keeps its attempt. Processing and Needs you then show it as failed, and its output stands. A notice that comes later waits with the others.

A queued lot whose inputs have grown past the limits fails before a session takes it. It then keeps its last attempt when that one's session failed (`updateFailedJobAttempt`), so it is shown as Failed like a lot at the limit. This also covers unfinished lots queued again after a failure.

**Rejected:** leaving the lot Done at the limit. Nothing would show that a notice went unread. **Rejected:** ending the queue entry instead, as the claim does for a lot over the input limits. That clears the attempt, and Processing doesn't list such a lot ([#454](https://github.com/MitchReyno/InvenTree-Importer/issues/454)).

### DA-3. Start fresh takes a lot its failed session finished

`replaceableSession` accepts a `finished` membership once the session has failed. The lot at the limit needs it, and it also lets the operator repeat a Done lot whose session is gone. Match's own checks still refuse a stage it skips or holds.

### DA-4. A lot Match wouldn't start is left alone

The pass asks what Start fresh asks of a lot with no session (`preclaimRestartRefusal`). While Match holds the lot, or its identity isn't current, the lot stays as it is, as a held lot of a live group isn't woken. A later pass starts it.

## Architecture, contracts and state

Nothing new is stored. The existing state is read and changed as follows.

| Field                                                            | Meaning                                               | Set by                                                         | Cleared by                                                            | Read by                                               | Invariant                                                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `processing_job.state` of a finished lot                         | `ready` is Done; `failed` waits for the operator      | `settleFailedGroup` (`ready`); `restartFinishedLot` (`failed`) | `restartFinishedLot`, Match or Start fresh, which queue the lot again | The pass, Match, Processing and Needs you             | After a pass, a lot Match lets start is not `ready` with a failed session and an unread notice that would wake one |
| `processing_job.current_attempt_id` of a lot failed while queued | The failed attempt the operator sees                  | `endUnclaimedLot`                                              | Start fresh or Match, which queue the lot again                       | Processing, Start fresh                               | Set only when the lot's last attempt's session failed                                                              |
| `processing_attempt_lot.state` `finished`                        | The lot's part in that group ended with its work done | `settleFailedGroup`; Match when it skips the stage             | Never                                                                 | The pass, `previousGroupFailed`, `replaceableSession` | Final once set                                                                                                     |
| `processing_lot_restart`                                         | The operator started the lot fresh                    | Start fresh                                                    | Never                                                                 | `previousGroupFailed`                                 | Failures before it don't count towards the limit                                                                   |

- **Concurrency:** the batch's Capture lock orders the pass against Start, cancel, regroup and Match. If Match queued the lot first, the read under the lock finds nothing.
- **Slot:** a queued lot waits until its failed worker's slot is released, as `selectClaimableJobs` already requires.
- **Paused and archived batches** are skipped, as the wake sweep skips them.

## Verification strategy

- Unit: the limit, the mode and step text kept, Start fresh for a finished lot, and a pass over a noticed lot.
- PostgreSQL: a notice that leaves the output in force, a count correction, a value notice before and after it settles, a first notice between recovery's steps, a paused batch, the limit with Start fresh, and inputs grown too large.
- Sequence: `intake/finished-lot-notices` runs random orders of reads, publishes, turn ends, failures, passes, notices, count corrections, new identities and Start fresh. Notices also land before each read and transaction of a pass. It checks that no notice is left without a session, that no work still standing is lost and that the limit holds.

Core flows touched: None. No registered flow covers a failed group's recovery.

## Migration, rollout and recovery

None needed. The first pass starts lots that are already waiting this way.

## Risks and open decisions

- A session that acted on a notice and failed before acknowledging it leaves the notice unread, so the lot is started once more. That repeats work and loses none.
- Match can start such a lot once more past the limit when a search settles, with the decision unchanged, before the next pass ([#1637](https://github.com/MitchReyno/InvenTree-Importer/issues/1637)).
- Two failures count as in a row even when Match queued the lot for a new identity between them. The lot is then Failed one session early, and Start fresh starts it.
