# Design

## The rule

An output belongs to its lot, not to its attempt. Its kind is its `schema_version`. An Examine identity gives two things, the identity and the markings. One of markings alone replaces only markings, so the identity before it stands, as it does in Match. The newest is from the attempt that took the lot last, then by message order. An attempt number can't order them: a lot group numbers its attempts on its first lot's job, so another lot's numbers don't compare.

| Output                                    | Processing and Review show it               | Offers and plans use it             |
| ----------------------------------------- | ------------------------------------------- | ----------------------------------- |
| Newest of its kind for its lot, not stale | As current                                  | Yes                                 |
| Newest of its kind, stale                 | Marked stale                                | No, it only credits accepted values |
| Older one of its kind                     | Only from the current attempt, marked stale | No                                  |
| Amendment, not stale and held by Match    | As current                                  | Yes                                 |
| Amendment, stale or dropped by Match      | Only from the current attempt, marked stale | No                                  |
| Output of a retired lot                   | Only from the current attempt, marked stale | No                                  |

Images is apart: it marks a stale crop as stale and still lets the operator confirm it, as before.

Amendments (`research-identity/1`) add to each other, so a newer one doesn't replace an older one. The other kinds do replace.

A kept output (`keep_output`) is a new output of its kind, whole or patched, so it is the newest and what it was kept from is replaced. Its source is never offered beside it.

A session decides by the same rule. A lot is finished in it only while the newest output it published for the lot holds (`finishedIn`). It is asked about the newest output of a kind when that one doesn't hold, though an older one still does, and keeping the older one stores a copy, which then counts. Both `selectOutputsToDecide` and `selectHeldCopy` take the newest first and then ask whether it holds. These two, `finishedIn` and the datasheet queries each checked only some of the reasons an output goes stale. They missed a changed Part, and a cited note rewritten since, which writes no stale row. They now ask `readsStaleSql`, which gives what Processing shows, in SQL.

Match holds an amendment while it is in the lot's identity, isn't settled yet, or has its question open. That is how one the operator refused, or that a newer Examine identity dropped, is told from one that still counts. A withdrawn or refused output therefore never counts, whatever its age.

The rule doesn't ask what state the job is in or which attempt is current. So:

- After Start fresh, the earlier output is used until the new session publishes one of that kind, unless it goes stale first. Start fresh is offered only for a failed, stopped or unresumable session, and keeps its accepted effects.
- If the new session finishes without publishing a kind, the earlier output of that kind stays.
- When the newest goes stale, the one before it does not come back.

## Which jobs are listed

| Job                                             | Listed                                  |
| ----------------------------------------------- | --------------------------------------- |
| Has an attempt                                  | Yes                                     |
| Waiting for a session                           | Yes, with its outputs                   |
| Ended with no attempt, and had a session before | Yes, in its own state, with its outputs |
| Ended with no attempt, and never had a session  | No                                      |
| Ended with no attempt, for a retired lot        | No                                      |

A listed job without an attempt has no attempt fields and can't be cancelled once it has ended. Its questions show as superseded, as a waiting job's do.

## Credit

A value the operator has accepted, on a Part or on a lot's stock, is credited per field, from outputs that count first and then from stale ones. The name follows the same rule. When a newer session's output gives a different value, the kept value matches no shown output and reads as the operator's. Within one session the earlier output is still shown, as stale, so it keeps the credit.

An MPN and manufacturer usually reach the Part through Match's merged identity, which gives only what the lot's identity says now, or nothing once that is stale, and Research's own values are proposed over it. So one that isn't proposed is credited straight from the lot's identity outputs (`creditedIdentity`), an MPN only under a maker those outputs name. Match joins an MPN and a maker from different outputs, so they needn't come from one.

An accepted quantity, approximate mark or stock note still reads as the operator's, as before ([#1713](https://github.com/MitchReyno/InvenTree-Importer/issues/1713)). Notes combine several steps, so one output can't be named for them.

A value whose output can't be found has no level. [#1700](https://github.com/MitchReyno/InvenTree-Importer/pull/1700) makes such a value provisional, and this change makes the output findable.

A stale output's credit leaves out the alternatives it listed, since Records offers to use each. A value picked from an output's alternatives reads as the operator's, as before ([#1726](https://github.com/MitchReyno/InvenTree-Importer/issues/1726)).

## Confirmed fills

The operator confirms a parameter value from a Research output, which the plan then fills. It stands while that output isn't stale and the lot's newest one is current and gives the same value. A newer output that gives another value, or goes stale, leaves the fill for the operator to confirm again (`proposalBacksFill`), as a stale source already did.

## Readers

Found by searching for `selectCurrentProposalsByJob`, `snapshot.jobs`, `proposals` and `current_attempt_id` in the server, contracts and frontend.

| Reader                                                                                         | What it does now                                                                                                                          |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `processingSnapshot` (`processing/read.service.ts`)                                            | Applies the rule once, in `shownOutputs`. Every reader below takes its result                                                             |
| Records (`contracts/src/records-projection.ts`)                                                | Offers from outputs that count, credits from those and then stale ones                                                                    |
| Lot fields, field questions, plans and preparation (`records-proposed.ts`, `value-outcome.ts`) | Use outputs that count, whatever the job's state                                                                                          |
| Header counts (`header/processing.service.ts`)                                                 | Counts a job that ended with no attempt in its step                                                                                       |
| Doubtful values (`selectDoubtfulBatches`)                                                      | Looks at every attempt of the lead for a batch worth reading in full. The count itself follows the rule                                   |
| The lot's datasheet (`research-datasheet.service.ts`)                                          | Takes the newest `research/1` in the same order (`NEWEST_FOR_LOT` in `lot-order.ts`), and none once that one is stale, by `readsStaleSql` |
| Confirmed fills (`records/fills.service.ts`)                                                   | Also ask whether the newest `research/1` is current and gives the value                                                                   |
| Images review (`images-review.service.ts`)                                                     | Unchanged. It already shows each lot's newest `images/1` in this order                                                                    |
| Whether a lot is finished (`finishedIn`)                                                       | Asks about the attempt's newest output for the lot                                                                                        |
| Decision notices and `keep_output`                                                             | Take the newest of a kind before asking whether it holds                                                                                  |
| Other session tools and notices                                                                | Unchanged. They read outputs by ID or by what a session published, not by current attempt                                                 |
| Session history                                                                                | Unchanged. It shows each attempt's own outputs                                                                                            |

## Limits

The old query numbered a job's outputs by random ID and kept the first 100, so a cap could drop the newest ([#1290](https://github.com/MitchReyno/InvenTree-Importer/issues/1290)). The read now takes every output of the batch, chooses, and only then checks a limit.

A batch's stored outputs are already bounded when they are published (`SESSION_RESULT_BUDGET_BYTES`, across all attempts), so reading them all is bounded too. A job shows at most 300 (`JOB_OUTPUTS_MAX`). More than that fails the read with `processing_capacity`, as the snapshot's size limit does, and never drops one silently.

## State

No field is added. Everything is worked out from stored outputs, their stale rows, lot memberships and Match's settlements.

## Risks

- Outputs of the same kind from different lots of one Part can still disagree in no useful order ([#1609](https://github.com/MitchReyno/InvenTree-Importer/issues/1609)). One lot's own outputs no longer can.
- A lot waiting in the queue is planned from its earlier output. That is intended: the operator could already prepare it from accepted values, and an output that no longer fits is stale.
