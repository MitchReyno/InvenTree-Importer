# Design assessment

## Context and grounding

Nontrivial: it reverses the rule that a session's lots are fixed at claim. Paths are under `intake-server/src`.

What already helps:

- The runtime reads a session's lots from `processing_attempt_lot`, not from the sealed `group.lot_ids`. Nothing outside the contract and `session-input.ts` reads that list.
- Each lot has its own sealed input with its own media list, and evidence tools check the lot's own list (`agents/tools/evidence-scope.service.ts`).
- The claim, a turn's claim, its send, its settlement and the wake all lock the batch row first: the claim for update, the others for share. So a claim can't interleave with any of them.
- `groupBrief` (`agents/session/group/group-opening.ts`) renders any set of lots within the opening's budget.

What assumes a fixed group:

- `claimTurn` builds lot sections only when the session has no provider conversation. A resumed turn is told only how many inbox items wait.
- `resumeOwed`, `resumeWithdrawn` and `selectPendingGroups` wake a session for inbox items, owed modes and broken identities, not for a new lot.
- `memberClaim` tells a lot's first turn from later ones by the session's turn count.

## Goals and constraints

Goals are in the [proposal](proposal.md). The invariants:

1. A lot is active in at most one session.
2. A lot joins only while its session has no turn in flight.
3. A joined lot stays owed a turn until a turn that was given its brief has run.
4. A session never serves more lots than its cap, counting every lot it has served.
5. A joined lot never waits on a session that only Start fresh can continue.
6. A join never leaves a done lot needing Start fresh.

## Decisions and alternatives

### D1. Join between turns only (JL-1)

`claimGroup` places each claimable lot on its own, oldest first. It looks at the sessions of the lot's batch and stage that can take it (D3) and still hold a lot, tries the rows below in order, and takes the oldest session within a row:

| Session state                                   | What the claim does                                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `queued`                                        | The lots join now. The session already waits for a slot, so no slot or quiet period is needed |
| `waiting_input`, or `finished` and allowed (D4) | The lots join under the rules for a new group: a slot to spare, and the quiet period          |
| `running`                                       | As many of these lots as the session has room for are set aside for this pass                 |
| any other                                       | Ignored                                                                                       |

Lots with none of these form a new group as today. So one that must have a new session (D3) never takes the others with it. Lots set aside are skipped, not returned as `waiting`, so other lots are still claimed in the same pass. The slot check and the early return for fewer lots than the cap run only once no lot can join a queued session. A lot stops being set aside when the turn ends: the session is then queued, waiting, finished or no longer usable, and the next pass, half a second later, applies the table again. A turn is stopped at 15 minutes. No lot is set aside for a session whose slot was claimed longer ago than that, as when its process can't be confirmed gone, so one stuck session can't hold lots. A session that goes straight into another turn can make a lot wait again.

Three writers change a session's state without the batch lock: the worker's start sweep, held-slot recovery and `settleCancelledIdleSessions`. They only stop a running session, or settle one that is cancelled or holds no lot. The claim therefore checks the attempt's state as well as the session's.

`interrupted` is left out. The wake sweep may resume it, but often the operator has to act first.

Rejected: starting a new session when a slot is free, which keeps the extra sessions Mitch reported; and joining mid-turn, which is [its own change](../join-lots-mid-turn/).

### D2. The next turn introduces the lot

A join writes, in the claim's transaction:

- the lot's sealed input, whose `group` names the session's active lots with the joining ones, and the session's own cap;
- its `processing_attempt_lot` row;
- its `processing_lot_join` row, not yet introduced;
- the job pointing at the attempt, and any chat handed to its next session (`claimLotWork`, `claimHandedChat`, `withdrawRetiredInstructions`), as for a new group.

It writes nothing on the session. The claim's database role can't change a session's state, and the wake sweep runs next in the same worker pass. The sweep, `resumeOwed` and `selectPendingGroups` count a runnable lot that hasn't been introduced as work owed, and `resumeWithdrawn` never idles a session that has one. A joined lot that Match holds counts for none of them, so it can't keep a session queued with nothing to do.

`claimTurn` reads every active lot not yet introduced, held ones included, as a first opening does:

- with no provider conversation, the opening covers every lot, as today;
- otherwise the prompt is the usual inbox line, then `groupBrief` of the joined lots, their IDs, and one sentence saying they joined this session and the rules it was given still apply.

`openingChanged` checks the joined lots' sections before the send, as it does a first opening's. The brief is in the prompt itself, so no notice has to carry it and nothing has to be acknowledged.

Settlement marks as introduced exactly the lots the prompt held, and only when the turn ran to its end. A crash, a startup timeout or a put-back leaves them owed, and the next turn gives the brief again. A second copy is harmless.

A lot not yet introduced is before its first turn, whatever the session's turn count. Every reader that uses the turn count to ask that about a lot uses the helper instead: today `memberClaim`, and the same-revision decision item that `revalidate-stale-lots-in-session` adds (its D5).

Rejected: an inbox notice telling the agent to call `read_lot`. It can be acknowledged without the lot being read, which was #1009's fourth finding.

### D3. Which session matches

The session's first lot's input is compared with what a new session would seal from the settings saved now. One field differs: a lot seals the step text saved when it was queued (`step_instructions`), so that text is compared with the session's, not the setting now. The comparison needs only the settings, that text and the lot's Match mode, not a prepared input, so the page can use it too (D7). These must be equal: profile, provider, sign-in method, model, effort, instruction and stage pack digests, step text, description style, web settings and Match mode. A turn runs under the session's own input, so any difference would run the lot under settings it wasn't sealed with. `settings_revision` is not compared, since any save changes it.

The settings are read without a lock, as the claim does now. A save that lands just after is the same race as for a new session.

Room is the lower of the session's sealed cap and the setting now, less every lot it has served. A cap of 1 therefore never joins.

A lot is not joined to a session when:

- it has been in that session before (the membership key allows one row for each);
- it must have a new session: its latest membership ended as `failed`, or ended before the lot was introduced, or Start fresh queued it since that membership. Start fresh is told by a `processing_lot_restart` row later than the membership's `joined_at`. Its `ended_at` won't do: Start fresh writes both in one transaction, with the same time.

### D4. Finished sessions are a setting (JL-2)

`agent_settings.late_lots_finished_sessions` is `always` (the default), `recent` or `never`. `recent` means `agent_session.finished_at` is within the last hour. The claim reads it on each pass and nothing seals it, so a save applies at once. A session waiting for an answer always takes lots.

`always` is the default because it is what Mitch first asked for, and a message already wakes a finished session of any age. Its cost is that the provider reads the whole earlier conversation again. Task 4 measures it.

Rejected: a window in minutes. It adds a second control for a choice nobody has data on yet.

### D5. No media pin for a joined lot

A command's media pin can't grow, which #1009 tried to work around. It doesn't need to. The pin only stops a file being collected, and `media_version` already does that: its rows can't be deleted, and a file one names is never collected (`selectBlobReferenced`). The only reader of a session command's pin is the Examine lead's evidence check, which isn't about lot groups.

So a joined lot's own input is checked against one input's media limits, and the limit on a new group's combined media doesn't apply to a join. The claim still locks the lot's files while it seals.

### D6. A session that can't go on

- **`failed`:** `settleFailedGroup` settles every lot, joined ones included, with no change.
- **`resume_unavailable` or `waiting_for_login`:** `revalidate-stale-lots-in-session` lists the only causes a lot leaves for, and this adds one. Only Start fresh continues these, so a lot not yet introduced would be stuck. The same sweep, on the claim's connection, releases each one and queues it again with the step text it had. It gets a new session (D3), so it can't go on to use up one finished session after another. A lot that is done leaves as finished, and its job reads `ready`, by the check `settleFailedGroup` uses (`finishedIn`). Without that, a join would turn it from Done into waiting or failed. Introduced lots that aren't done stay, and need Start fresh as today.
- **Cancelled by the operator:** its lots are cancelled with it, as today.

A new group whose sign-in is missing holds its lots in `waiting_for_login` as today, because those lots have no join row. So a released lot can't go round in a loop.

Cancel must accept a lot whose job is `queued` while its session's attempt is still `ready` or waiting: the moment between a join and the sweep, which a paused batch can stretch. `canCancelProcessingAttempt` covers only a held lot today.

### D7. What the operator sees

- Settings › Agents › Sessions gains "Add late lots to finished sessions": Always, If it finished in the last hour, Never. The two cap helps stop saying that sessions keep the lots they have.
- The session's history gains an entry, "<lot> joined this session", at the join's time, from `processing_lot_join`. The entry reads the same through every lot.
- A lot set aside shows as queued, as any unclaimed lot does. Its reason says it is waiting for a session to finish its turn. The Processing read works it out with the claim's own choice function, and only when a running session of that batch and stage has room.

## State, authority and failure behavior

| Field                                                 | Meaning                                         | Set by                               | Cleared by   | Read by                                                                                   | Invariant                                                           |
| ----------------------------------------------------- | ----------------------------------------------- | ------------------------------------ | ------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `processing_lot_join` row (attempt, job, `joined_at`) | The lot joined after its session was formed     | The claim, with the membership       | Never        | History; the readers below                                                                | Its membership row exists                                           |
| `processing_lot_join.introduced_turn`                 | The turn that was given the lot's brief and ran | Settlement of that turn, once        | Never        | `claimTurn`, `openingChanged`, `memberClaim`, the wake readers, session reads, D6's sweep | While null and the membership is active, the session is owed a turn |
| `agent_settings.late_lots_finished_sessions`          | Whether a finished session takes late lots      | A settings save; `always` by default | A later save | The claim                                                                                 | One of three values                                                 |

One helper says whether a lot is waiting to be introduced: active membership, a join row, and no `introduced_turn`. Every reader uses it, with one SQL twin for the scans.

Events that can land between the steps, and what each does:

| Gap                | Event                                                 | Result                                                                                  |
| ------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Join to wake       | Worker stops                                          | The next pass wakes the session: the row says it is owed                                |
| Join to wake       | Match holds the lot                                   | Not runnable, so it wakes nothing. Its `match` item does later                          |
| Join to turn claim | The lot leaves, or is retired                         | No lot is owed. The turn's claim puts the session back as it was                        |
| Turn claim to send | The lot leaves or its evidence changes                | `openingChanged` puts the turn back                                                     |
| Send to settlement | The lot leaves                                        | The session is told, as today. Settlement marks the row, which no longer matters        |
| Send to settlement | Another lot becomes ready                             | It is set aside (D1)                                                                    |
| Send to settlement | The turn crashes                                      | Not introduced. The next turn gives the brief again, and three crashes fail the session |
| Any                | The conversation can't be resumed, or needs a sign-in | D6 releases the lot to a new session, and done lots stay done                           |

## Verification strategy

- **Unit:** the choice for each lot (D1, D3, D4) as a pure function over candidate sessions, covering every row of D1's table and every compared field, with the step text changed on either side of the queueing; the joined prompt's text.
- **PostgreSQL:** the claim's writes and refusals, the wake readers, settlement's marking, D6's sweep under the claim's own role, and Cancel in the gap before the wake.
- **Seeded sequence test:** random orders of a lot becoming ready, joining, being held, released, retired, corrected or cancelled, with turns that end, crash, time out or lose their conversation, settings changes, and events in each gap above. It checks the six invariants after every step, and that every lot is finally introduced, released or ended.
- **Live VM check:** a joined lot on a resumed Claude session gets its own published output, and earlier lots' outputs are untouched. Token use is recorded for a join to a finished session and for the same lot in a new one. Codex too when it is signed in; otherwise recorded as not run.

Core flows touched:

- `processing-stages`: a late lot may join a session. Evidence: `intake-server/tests/processing/lot-groups.functional.test.ts`, extended, and added to the flow's server tests.
- `agent-turn`: a resumed turn may open with lots. Evidence: the same test, through a worker process.
- `settings-agents`: one more setting. Evidence: `e2e/journeys/settings.spec.ts`, extended.

## Migration, rollout and recovery

One additive migration: the table, its guard (identity fixed, `introduced_turn` set once), and the settings column with its default. The grants, which `grants.ts` lists by column:

| Role                       | Needs                                                                   |
| -------------------------- | ----------------------------------------------------------------------- |
| Claim (`grantAgentWriter`) | Select and insert on the join table                                     |
| Session worker             | Select and update of `introduced_turn`                                  |
| API                        | Select on the join table, and update of the new `agent_settings` column |

Existing sessions have no join rows and read as before, so no batch needs wiping. Setting the cap to 1 stops joins and grouping; "Never" stops only joins to finished sessions.

## Risks and open decisions

- **A lot can wait for a turn, usually minutes and at most 15 for each turn, with a slot free.** Accepted by JL-1. The reason is shown (D7).
- **One more turn can end a session whose other lots are done,** by failing, losing its conversation or needing a sign-in. Those lots stay done with their outputs, and lose only the conversation. While a sign-in is missing, each late lot can end one finished session this way.
- **A long conversation may lower quality or cost more than a new one.** Room counts every lot served, which bounds it, and task 4 measures it. If a join to a finished session clearly costs more, the default is worth asking Mitch about again.
- **Done lots read as working while the session works on a late one.** It happens today when a message wakes the session, and joins make it more common. Not changed here.
- **`revalidate-stale-lots-in-session` changes `memberClaim` and the release paths.** This starts after it, and task 1 rechecks D2 and D6 against what it merged.

No decision is open.
