# Change proposal

## Problem and intended outcome

A batch of fewer than ten lots runs many Research and Images sessions instead of one or two. Each session starts its own provider conversation and waits its turn for a slot, so the batch costs more and takes longer than its lot count suggests.

The intended outcome: a Research or Images lot that becomes ready while a session of its stage already exists in the batch joins that session, whether the session is still queued, is running a turn or is idle between turns, as long as the session has room under its cap. A new session is created only when no existing one can take the lot.

Mitch asked for this on 2026-12-17 ("it should be adding items onto existing sessions if the cap hasn't been reached", then "it should join a running session"). It replaces the rule recorded on 2026-11-23 that a lot never joins a running session.

## Change identity and linked items

- Canonical change name: `join-running-lot-group-sessions` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: [BI-068](../../../docs/PLANNED_FUNCTIONALITY.md#bi-068--join-ready-lots-to-an-existing-session). The item that built lot groups, [BI-022](../../../docs/PLANNED_FUNCTIONALITY.md#bi-022--agent-stage-inputs-and-outputs) (`agent-stage-inputs-outputs`), is Done.

## Current behavior and evidence

- The session worker groups lots on every pass of its loop: `claimLotGroups` (`intake-server/src/processing/lot-claim.service.ts`) is called from the worker loop in `intake-server/src/agents/session/session-worker-main.ts`. Each pass seals whatever lots are unclaimed at that moment into a new group.
- Membership is fixed when the group is created. The main spec says "A lot that becomes ready after the claim SHALL go to a new session" (`openspec/specs/processing-agent-sessions/spec.md`, "Research and Images sessions serve lot groups"), and `docs/agent-sessions.md` says a lot "never joins a running one, so inputs stay sealed".
- Sealing does not wait for a free slot, so groups are fixed long before they run.
- Examine publishes lots one at a time and may revise a lot after publishing it. A revised lot is released from its group and requeued on its own.

Observed on batch `aeaf6772-bcb7-4790-9aab-330ab5731c44` in the local dev database on 2026-12-17 (8 lots, caps 10 and 20, session concurrency 2):

| Fact                         | Value                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------- |
| Lots cleared by Match        | 12:35:03, :25, :25, :26, :27, :27, :28, :30                                     |
| Sessions created             | 6 Research and 6 Images, between 12:35:03 and 12:36:28                          |
| Sessions that started        | 2 (the first lot's Research and Images, taking both slots)                      |
| Sessions needed with joining | 2 Research (one per mode) and 1 Images, plus one each for a lot Examine revised |

What the code already does that a join can rely on (read on 2026-12-17, not yet exercised by a join):

- Each member has its own sealed input and its own inbox lane and cursor.
- Membership is read fresh from `processing_attempt_lot` on every turn claim, delivery and tool call. No runtime code reads the sealed `group.lot_ids`.
- A finished or waiting session is resumable, and control items wake it when at least one of its lots is runnable.

What assumes fixed membership:

- The group's media is pinned once on its command, and a second pin with a different scope is refused (`media_command_pin_scope_changed`, `intake-server/src/media/locked-inputs.service.ts`).

- The session is told only when a lot leaves (`lot_left`) or is held (`match_hold`); no notice says a lot arrived.

- The opening brief is sent once, to a new provider conversation.

- A turn takes its model, effort, sign-in route and web policy from the session's one sealed manifest, while each member's input is sealed from the settings at that moment (`agents/shared-vm/turns/turn-policy.ts`, `processing/sessions/session-attempts.service.ts`).

- Session history reads only per-lot lineages, so a notice on the group lineage would not appear (`agents/tools/history.repository.ts`).

- The synthetic driver works through the lot list captured when its turn was claimed (`agents/session/synthetic-turn.ts`).

- A membership is keyed by attempt and job, so a lot cannot hold two memberships of one attempt.

## Scope and non-goals

In scope:

- A ready lot joins an existing session of its batch and stage when the session can take it: same mode, step text and agent settings as the session was created with, room under the cap, combined sealed media within one input's limits, and a session that is queued, running, waiting or finished.

- The session is told about the lot with a new `lot_joined` notice and reads the lot's brief with `read_lot`. An idle session is woken.

- The joined lot's media is retained for as long as the session's command is.

- Session rows and the session page show a joined lot like any other member, and session history shows the join.

- A joined lot the session never saw is requeued when the provider conversation cannot be reopened.

- Specs, `docs/agent-sessions.md` and the architecture notes are updated to the new rule.

Non-goals:

- A lot rejoining a session it has left. A released lot joins another session or a new one. Design.md records this as a deferred limit.
- Moving lots between sessions, or merging two existing sessions.
- Delaying a session's creation until a slot is free. With joining, an early session is no longer a cost.
- Examine's lead session, and profiles before `/7`.
- Changes to slots or concurrency: a session still holds one slot whatever its lot count.

Compatibility: no stored shape changes for existing rows. The change adds one table and one notice kind. Until real batches exist, no backfill is designed ([AGENTS.md](../../../AGENTS.md#database-contents)).

Authorization: this proposal is planning only. It grants no provider usage or live inventory operation. Evidence on a real VM session needs Mitch's go-ahead for that run.

## Reuse and dependency assessment

External packages do not apply: the change is a rule inside the app's own session and claim code, with no library that could supply it.

| Option and relevant version                                        | Goal fit and strengths                                                                                                                | Limitations, risks and total adoption cost                                                                                                                                                 | Primary evidence and date checked                                                                                     | Unknowns / proof of fit                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Extend the existing claim sweep to join a live group (recommended) | Meets the goal for queued, running and idle sessions. Reuses per-lot sealed inputs, lanes, fresh membership reads and the resume path | Needs a notice kind, an add-only media pin for joined lots, a wider rule for which lots may share a session, and a history read. Touches the claim, delivery, history and media boundaries | `lot-claim.service.ts`, `session-attempts.service.ts`, `lot-delivery.service.ts`, `group-turn.service.ts`, 2026-12-17 | Whether every reader of the command's media pin can take a second source; task 1 confirms |
| Seal groups only when a slot is free                               | Small change in one place; no new notice                                                                                              | Does not join a running session, which is the request. A lot ready one second after a session starts still gets its own                                                                    | `lot-claim.service.ts`, 2026-12-17                                                                                    | None                                                                                      |
| Join only sessions that have not started                           | No notice or wake rule needed; the opening already lists current members                                                              | Misses the running case, which is the request and the common case once slots are free                                                                                                      | `session-runner.service.ts` opening build, 2026-12-17                                                                 | None                                                                                      |

Recommended: extend the claim sweep. It is the only option that joins a running session, and most of the runtime already reads membership fresh, so the new code is limited to the places listed under "What assumes fixed membership".

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: "Research and Images sessions serve lot groups", "Lots per session settings" and "Lots leave a group individually" change; "A ready lot joins an existing session", "When a session can take a lot", "A session is told when a lot joins", "A joined lot is a full member", "Session history shows a join" and "An unseen joined lot moves on when the conversation is gone" are added.

## Impact and dependencies

- `intake-server`: the claim sweep, group attempt and membership writes, group delivery, session guidance and resume text, session history, the synthetic driver, media pins and their readers.
- `contracts`: one new change kind on `bench-intake-revision/2`.
- `frontend`: session rows and the session page already list members from the server; fixtures and any text that assumes a fixed lot list are checked.
- Database: one new table for joined lots' media pins, with a migration. No existing row changes.
- Docs: `docs/agent-sessions.md`, `intake-server/src/processing/ARCHITECTURE.md`, `intake-server/src/agents/ARCHITECTURE.md`.
- Five other active changes have deltas on `processing-agent-sessions` (`catch-version-skew-early`, `explicit-agent-turn-state`, `match-with-examine`, `name-agent-failure-causes` and `push-agent-activity-live`). `pnpm openspec:overlap --change join-running-lot-group-sessions` reported no conflict with them or the main specs on 2026-12-18; it runs again before sync.

## Open decisions and assumptions

No decision is waiting on Mitch. Assumptions made, each recorded in design.md:

- A finished session can take a new lot and is woken for it, not only a queued or running one.

- A session's room is the lower of its sealed cap and the current setting, counted over every lot it has ever held.

- When several sessions can take a lot, the oldest one takes it.

- A lot does not rejoin a session it has left.

- A lot queued after a change to the stage's agent settings does not join a session created before it.

- Start fresh moves a lot to another session that can take it, or to a new one.
