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

After settling failed groups, each pass finds the lots that are `ready`, were `finished` by a failed attempt that is still their current one, have no output in force from that attempt, and have an unread item that would wake a session (`selectNoticedFinishedLots`). It queues each again as recovery queues unfinished lots, keeping the mode and step instructions. The next pass sees what this one missed, so a notice before, during or after the failure, or during recovery, needs no case of its own. In force means that Processing shows the output as current. `readsStaleSql` gives in SQL what `proposalCurrentnessFacts` gives that read, and Match's check of stale amendments uses the same SQL. A stale row alone isn't enough: a replaced note writes none.

Settling a failed group still asks the narrower question of `finishedIn`, which ignores a replaced note. The lot is then left Done with its output shown as stale, and the pass starts it again if it has a notice.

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

The pass asks what Start fresh asks of a lot with no session (`preclaimRestartRefusal`). While Match holds the lot, or its identity isn't current, the lot stays as it is, as a held lot of a live group isn't woken. A later pass starts it, as DA-5 says.

### DA-5. A lot gives up its attempt only once its input is sealed and fits

The pass seals the lot's input as the claim would, with the same media, identity, mode and step instructions (`fitsSession`, which shares `sealable` and DA-6's rule with the claim), in the transaction that would queue the lot. There are three answers:

- **It fits:** the lot is queued, or is Failed at the limit in DA-2.
- **It is over a limit:** the job goes from `ready` to `failed` on its existing attempt, as at the limit in DA-2, so it is never queued and the operator still sees it.
- **It can't be sealed now:** nothing changes. The lot stays Done on its attempt. This is so while Match holds it, its Part has a selected attachment, a photo is still being decoded, it has no photo or note left, or no provider has been set up.

So a lot whose Part has a selected attachment keeps showing its out-of-date output until the operator clears the attachment. The output reads as stale, and Start fresh is refused with the attachment as its reason.

**A new Match outcome.** Match queues a lot itself when its outcome changes, whatever failed before, but not while the lot's media can't be used (`lotsMedia`). For a lot with an unread notice the pass then does it instead, once the input fits, and DA-2's limit doesn't apply. Without one the lot stays Done, with its output shown as stale, until Start or Start fresh ([#1652](https://github.com/MitchReyno/InvenTree-Importer/issues/1652)). Nothing has failed under the new outcome, so such a lot isn't marked Failed for its size. It stays Done and waits like one that can't be sealed, and starts by itself once it fits.

**A lot its session kept.** A live session keeps its lot through a new identity (`reconcileOutcomeStages`) and is told of it in a `match` item. The pass leaves that lot alone, because it takes only lots a *failed* session had *finished*. If the session fails before it publishes under the new identity, the lot counts as unfinished, and gets the one retry any unfinished lot gets, unless its group before that failed without finishing it, with no Start fresh since. The next session's input has the new identity. It is given the item only if no session has acknowledged it.

**Looking again.** Passes run about twice a second, so a lot that couldn't be sealed isn't sealed again each time (`restart-looks.ts`). It is looked at again once its batch's event stream or the agent settings have moved, at most every 20 seconds, and every 10 minutes if neither has, in case something changed without an event. In between, a pass runs only the query that finds such lots and reads the stream heads and the settings. It takes no lock and opens no transaction. The record is in the worker's memory. After a restart each lot is looked at once more.

**Rejected:** queueing such a lot to wait with its reason, like a lot that never had an attempt. That clears the attempt before anything has checked the size, so a lot already too large would fail unlisted once the attachment was cleared. **Rejected:** queueing the lot and restoring its last attempt when the claim finds it too large. An old attempt put back for display then also decided how Start fresh treats the lot, which refused it after a new identity and could strand a message moved by an earlier Start fresh.

### DA-6. One rule says whether a lot fits

A claim's input names its group even for one lot, which adds about 80 bytes. Start fresh used to seal without the group, so a lot within that of the limit was accepted, gave up its attempt and then failed unlisted at its claim. The identity, mode and step text could differ from the claim's in the same way.

`sessions/claim-input.service.ts` now holds the rule. `claimTerms` says what a claim seals of the lot's Match state, and `sealClaimInput` seals one lot of a claimed group. `sealLotAlone` puts both together for a lot that isn't queued yet, as a group of one. The claim uses the first two. The pass in DA-1, the Start fresh command and Processing's offer of it use the third.

A lot that fits alone may still not fit in a group. The claim then seals it alone, once it is the oldest. That was [#1266](https://github.com/MitchReyno/InvenTree-Importer/issues/1266), delivered on its own in [#1661](https://github.com/MitchReyno/InvenTree-Importer/pull/1661).

**Rejected:** checking the lot against the largest possible group. That would refuse a lot that a session of its own can take.

## Architecture, contracts and state

Nothing new is stored in the database. The existing state is read and changed as follows.

| Field                                     | Meaning                                               | Set by                                                         | Cleared by                                                            | Read by                                               | Invariant                                                                                                                                              |
| ----------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `processing_job.state` of a finished lot  | `ready` is Done; `failed` waits for the operator      | `settleFailedGroup` (`ready`); `restartFinishedLot` (`failed`) | `restartFinishedLot`, Match or Start fresh, which queue the lot again | The pass, Match, Processing and Needs you             | After a pass, a lot is not `ready` with a failed session, no output in force and an unread notice that would wake one, unless DA-4 or DA-5 has it wait |
| `processing_attempt_lot.state` `finished` | The lot's part in that group ended with its work done | `settleFailedGroup`; Match when it skips the stage             | Never                                                                 | The pass, `previousGroupFailed`, `replaceableSession` | Final once set                                                                                                                                         |
| `processing_lot_restart`                  | The operator started the lot fresh                    | Start fresh                                                    | Never                                                                 | `previousGroupFailed`                                 | Failures before it don't count towards the limit                                                                                                       |

- **Concurrency:** the batch's Capture lock orders the pass against Start, cancel, regroup and Match. If Match queued the lot first, the read under the lock finds nothing.
- **Slot:** a queued lot waits until its failed worker's slot is released, as `selectClaimableJobs` already requires.
- **Paused and archived batches** are skipped, as the wake sweep skips them.

## Verification strategy

- Unit: the limit, the mode and step text kept, Start fresh for a finished lot, a pass over a noticed lot, how often a lot that can't be sealed is looked at, and that sealing a lot alone gives the very bytes its claim then seals.
- PostgreSQL: a count correction, a value notice before and after it settles, a notice that leaves the output in force alone and before one that doesn't, a replaced note that the output cites, a new identity, a first notice between recovery's steps, a paused batch, the limit with Start fresh, an input and media grown too large, a lot that can't be sealed yet, both when it fits and when it is already too large, and Start fresh at the exact size limit for a finished lot and for one that failed unfinished.
- Sequence: `intake/finished-lot-notices` runs random orders of deliveries, acknowledgements, publishes, turn ends, failures, passes, answers that confirm the quantity, count corrections, changed quantities, new identities and Start fresh. A new identity also comes while a session holds the lot, which must keep it and be told. A Part's attachment is selected and cleared, a photo is added and later decoded, and a note grows past the limit and shrinks. Every other output cites that note, so replacing it takes the output out of force. Notices and these changes also land between a delivery and its acknowledgement, and before each read and transaction of a pass. After every step it checks that Processing still lists the lot, unless it outgrew the limit while queued (#1644), and that every notice not explicitly acknowledged is still unread. It also checks that output in force stays on the lot's current attempt, that a notice left without a session is only ever beside such output, on a Failed lot or on one that can't be sealed yet, that an acknowledgement covers only the items the read returned, and that the limit holds.

Core flows touched: None. No registered flow covers a failed group's recovery.

## Migration, rollout and recovery

None needed. The first pass starts lots that are already waiting this way.

## Risks and open decisions

- A notice that leaves the output in force waits until the stage next starts, and nothing shows it ([#1638](https://github.com/MitchReyno/InvenTree-Importer/issues/1638)).
- A lot over the media limit is Failed, but reads as superseded until its media fits ([#1639](https://github.com/MitchReyno/InvenTree-Importer/issues/1639)).
- A finished lot whose Part has a selected attachment keeps its out-of-date output, and its notice waits, until the attachment is cleared. This is chosen (DA-5).
- A lot already Failed when a new outcome came while its media couldn't be used still gets no new session from Match, and nor does a Done lot without a notice. Start fresh and Start queue them ([#1652](https://github.com/MitchReyno/InvenTree-Importer/issues/1652)).
- A lot that fits when it is queued and grows too large before its claim fails without being listed in Processing, as any queued lot does ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)). So does an unfinished lot that is requeued after a failure.
- A lot queued for a notice that stops waiting before a session claims it has no attempt, so Processing lists neither its job nor its earlier, out-of-date output ([#454](https://github.com/MitchReyno/InvenTree-Importer/issues/454)). Every such end goes through `endUnclaimedLot`:

  | What ends the wait                                        | What happens next                                                                           |
  | --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
  | The operator cancels                                      | Unlisted until Start queues it again                                                        |
  | The lot's observations are regrouped                      | Unlisted until its new identity settles and Match queues it again                           |
  | Match decides the stage is skipped, or the lot is retired | Stays unlisted, with nothing left to do                                                     |
  | It grew too large while waiting                           | Failed and unlisted ([#1644](https://github.com/MitchReyno/InvenTree-Importer/issues/1644)) |

  Any lot queued again can meet these. This change adds the notice as a way to reach them.
- While such a lot has no attempt, Review shows a value the operator confirmed from its earlier output as the operator's, without its sources, until a later output gives the same value ([#1682](https://github.com/MitchReyno/InvenTree-Importer/issues/1682)). The value and the stored output don't change. Match and Start fresh already do this. This change adds the notice.
- A session that acted on a notice and failed before acknowledging it leaves the notice unread, so the lot is started once more. That repeats work and loses none.
- Match can start such a lot once more past the limit when a search settles, with the decision unchanged, before the next pass ([#1637](https://github.com/MitchReyno/InvenTree-Importer/issues/1637)).
- Two failures count as in a row even when Match queued the lot for a new identity between them. The lot is then Failed one session early, and Start fresh starts it.
