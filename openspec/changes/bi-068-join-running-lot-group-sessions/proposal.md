# Change proposal

## Problem and intended outcome

A Research or Images lot that becomes ready after a session was formed always gets another session, even when one of its batch and stage has room. Mitch reported this on 2026-12-17: a batch of fewer than ten lots ran several of each, and lots "should be adding items onto existing sessions if the cap hasn't been reached".

After this change such a lot joins an existing session that has room. It joins between turns, never during one, and the session's next turn opens with the lot's brief.

## Change identity and linked items

- Canonical change name: `bi-068-join-running-lot-group-sessions`.
- Prerequisite: [`revalidate-stale-lots-in-session`](../archive/2027-01-02-revalidate-stale-lots-in-session/), which changes when a lot leaves its session and the claim's per-lot checks. Archived.
- Builds on [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/), delivered.
- Follow-up: [`join-lots-mid-turn`](../join-lots-mid-turn/), which would hand a lot to a turn already running.
- Replaces the plan in #1009, which did not converge in review.

## Current behavior and evidence

- `claimGroup` (`intake-server/src/processing/lot-claim.service.ts`) is the only place a lot is put on a session, in the transaction that creates the session. The main spec says a lot that becomes ready later goes to a new session.
- \#1041 made the claim wait for a free slot and for 20 quiet seconds. That covers lots that arrive seconds apart, not minutes apart.
- On 2026-12-29 the batch used for BI-072's live check sealed three Research sessions, of 1, 2 and 1 lots under a cap of 5, and four Images sessions, of 1, 1, 1 and 3 lots under a cap of 8, in 18 minutes. The three Images sessions that ran one turn settled 2 to 3 minutes after they were queued. It is one small batch driven by a test, so it shows the shape, not a rate.
- Nobody has measured what resuming a finished session costs against starting a new one.

## Scope and non-goals

In scope:

- A late lot joins a session that is queued, waiting for an answer or finished.
- A lot waits for a session that is mid-turn and has room, then joins when the turn ends.
- A setting for finished sessions: always, only within an hour of finishing, or never.
- The session's history says when each late lot joined, and a waiting lot says what it waits for.

Not in scope:

- Joining during a turn ([`join-lots-mid-turn`](../join-lots-mid-turn/)).
- A lot rejoining a session it has left. It joins another, or gets a new one.
- Moving lots between sessions, or merging sessions that already exist.
- How a finished lot reads while its session works on another. It shows the session's state, as it already does when a message wakes the session.

## Reuse and dependency assessment

No external package applies: this extends the app's own claim, opening and wake rules.

| Option                                          | Goal fit and strengths                                                                | Limitations, risks and total adoption cost                                                                                                      | Primary evidence and date checked          | Unknowns / proof of fit                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| Join between turns, introduced by the next turn | Reuses the opening's lot sections and at-least-once turns. One new table, one setting | A lot can wait for a turn to end, at most 15 minutes                                                                                            | Runner, claim and opening code, 2026-12-29 | How well a resumed agent takes up a new brief |
| Join at any time, told by a notice (#1009)      | No wait                                                                               | Needs proof that the running turn saw the lot, its instruction in the notice, and recovery when it did not. Ten blocking findings in two rounds | #1009, 2026-12-18                          | Left to the follow-up                         |
| Lengthen the claim's quiet period               | Very small                                                                            | Every lot waits longer, and lots minutes apart still split                                                                                      | `LOT_CLAIM_QUIET_PERIOD_MS`, 2026-12-29    | None                                          |

Recommended: the first. A lot never arrives in the middle of anything, which removes the cases that stopped #1009.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`

## Impact and dependencies

- `intake-server`: the claim, the turn's claim, opening and settlement, the wake scan, the failed-group sweep, agent settings, session history and one migration.
- `contracts`: one agent setting and one history entry.
- `frontend`: one control in Settings › Agents › Sessions and one history line.
- No change to InvenTree writes, provider instructions or stage packs.

## Open decisions and assumptions

Decided by Mitch on 2026-12-29:

- **JL-1.** A lot that finds a session mid-turn waits, then joins. Joining mid-turn is a follow-up change.
- **JL-2.** Whether a finished session takes a late lot is a setting with all three choices.

Assumptions, open to change in review:

- The setting covers Research and Images together, starts as "Always", and "recently" is one hour, which is not itself a setting.
- Room counts every lot the session has served, including those done or gone, because each adds to its conversation.
- A lot queued by Start fresh, or after its session failed, gets a new session, so one bad conversation can't take it twice. So does a lot whose introduction to a session failed.
