# Design assessment

## Context and grounding

The change is nontrivial: it reverses a recorded rule and touches the claim, delivery, wake and media boundaries of `intake-server`, plus one contract kind. Paths below are under `intake-server/src` unless they name another package.

How lot groups work today:

- `claimLotGroups` (`processing/lot-claim.service.ts`) runs on every pass of the session worker loop (`agents/session/session-worker-main.ts`). Per batch and stage, under the lot-claim advisory lock and the batch's capture lock, `claimGroup` picks claimable lots, seals one input per lot and calls `createLotGroupAttempt` (`processing/sessions/session-attempts.service.ts`).
- `createLotGroupAttempt` writes one input per member, one command naming the anchor's input, the command's media pin for the union of the lots' scopes, one attempt, a `processing_attempt_lot` row per member, the group lineage, `processing_lot_group` with the sealed cap, the queued `agent_session`, and claims each job.
- Membership is read fresh from `processing_attempt_lot` everywhere it matters: the per-turn lot set (`agents/session/group-turn.service.ts`), delivery lanes (`agents/session/lot-delivery.service.ts`), the tool principal (`agents/tools/capability.service.ts`) and the session's lot list. Nothing at runtime reads the sealed `group.lot_ids`.
- Each lot has its own inbox lane and cursor on its job lineage. The group lineage carries control items, `match_hold` and `lot_left`, read after `processing_group_control_cursor.acked_seq` (`agents/session/group-lanes.repository.ts`).
- A turn ends idle. The session is `finished`, `waiting_input` or `queued` by what is pending, and a finished session is resumable (`agents/session/session-runner.service.ts`).
- The command's media pin cannot be widened: `pinCapturedCommand` refuses a second pin whose manifest or pin set differs (`media/locked-inputs.service.ts`), and pins are insert-only.

What a join must add is therefore small in count: a way to pin a joined lot's media, a notice that a lot arrived, a wake for that notice, and the join itself in the claim.

## Goals and constraints

The goals are those of [proposal.md](proposal.md) and the requirements in the [capability delta](specs/processing-agent-sessions/spec.md).

Constraints:

- Every lot's input stays sealed. A join seals a new input for the joining lot and changes no existing input, command or pin.
- A session still holds one slot.
- The rule for which lots may share a session is one rule, used both when a session is created and when a lot joins it.
- No backfill or old-row handling ([AGENTS.md](../../../AGENTS.md#database-contents)).

## Decisions and alternatives

### 1. The claim joins before it creates

`claimGroup` first tries each claimable lot, oldest first, against the batch and stage's existing sessions, oldest session first. Lots that no session can take then form a new group by the existing path.

- Rationale: the claim already holds the locks that Start, cancel and regroup take, and already computes each lot's mode, step text and media. A join is a second outcome of the same decision.
- Rejected: a separate join sweep. It would need the same locks and candidate checks, and two sweeps could disagree about one lot.
- Trade-off: one claim transaction does more work. A pass joins at most the cap's worth of lots per batch and stage, as a new group does now.

### 2. One helper decides whether lots may share a session

`sameGroupTerms` today compares a candidate with the first chosen lot. It becomes a helper that compares a candidate with a session's terms: the mode and step text. For a new group the terms come from the first chosen lot. For an existing session they are read from its anchor member's sealed input, which holds both.

- Rationale: the terms are derived from the sealed input that already records them, so no copy can go stale, and a fix to the rule reaches both paths.
- Rejected: storing the terms on `processing_lot_group`. It would be a second copy of sealed facts.
- Note: a lot's mode can change inside a session after it joins, as it can today. The comparison is always against the terms the session was created with, not the current modes of its members.

### 3. Which sessions can take a lot

A session can take a lot when its attempt is `queued`, `running`, `waiting_for_user` or `ready`, it has at least one active member, and it has never held the lot.

- A `ready` session is included, so a photo added after the agents finish reuses the conversation that already knows the batch. The join wakes it.
- `interrupted` and failed sessions are excluded: an interrupted session waits for a person or for recovery, and a failed one requeues its lots.
- A session with no active member is excluded, because it settles as cancelled or replaced on its next claim (`groupLive`).
- A lot never rejoins a session it has held. The membership key is the attempt and the job, and the session was told the lot left.

### 4. Room is the lower of the sealed cap and the current setting

A session has room while the lots it has ever held number fewer than the lower of `processing_lot_group.lots_per_session` and the current setting for its stage.

- Counting every membership, ended ones included, matches what the conversation has seen and the contract's `MAX_SESSION_LOTS` bound on a session's lot list.
- Taking the lower value lets the operator stop a session from growing by lowering the setting, and keeps the sealed cap as the ceiling when the setting is raised.
- Rejected: the sealed cap alone, which would ignore a lowered setting until the session ends.

### 5. A joining lot is sealed like a claimed one

The join calls `prepareSessionAttempt` for the lot with the session's sealed cap and `group.lot_ids` set to the session's members at that moment plus the lot. `group.lot_ids` therefore means "the members when this input was sealed". No runtime code reads it, and the contract's shape does not change. The join then inserts the membership, claims the job by its queue generation (`claimLotWork`) and sets the job to the state the attempt's current state maps to.

- Rejected: dropping `group` from joined inputs. Keeping it preserves one input shape for every member and records the session's size at the join.

### 6. Joined lots get their own add-only media pins

A new table, `media_member_pin`, records the versions a joined lot's input needs, keyed by attempt, job and version. The command's own pin and binding are not touched. Blob retention reads both tables.

Before a join, the claim checks that the session's media and the lot's fit one input together, using the same scope lock the claim uses for a new group (`lockMediaInputScopes` over the union of the lot's scope and the scope of every lot the session has ever held, ended memberships included, as the room rule counts them). A lot that does not fit is not joined.

- Rationale: the command's pin set equals its manifest by a checked invariant, and a retried pin of the same command must still match. Adding rows to the command's pin set would break that check.
- Rejected: a second command per join. A command is dispatched and owns an attempt; a join has neither.
- Rejected: no pin for joined lots. Their blobs could then be collected while the session still reads them.

### 7. The session is told with a `lot_joined` control item

A join appends a `bench-intake-revision/2` item to the group lineage with one change, `{kind: 'lot_joined', lot_id}`, in the join's transaction. The control lane's filter gains this kind, so a running turn receives it on its next delivery, ahead of the lot's own lane, and `read_inbox` returns it between turns. The item carries no brief text: the session calls `read_lot`, which already serves sealed brief pages for any active member.

- Rationale: `lot_left` already travels this way, so ordering between a lot arriving and leaving follows inbox sequence on one lane.
- Rejected: sending the lot's brief section inside the notice. It would duplicate the brief when the opening already lists the lot, and would need its own byte budget.
- Trade-off: a session that has not sent its opening receives the notice as well as an opening that lists the lot. The guidance text tells it that a lot already in the opening needs no second read. Suppressing the notice would need a lock shared by the join and the opening build, which this change does not add.
- The opening's group guidance (`GROUP_GUIDANCE` in `agents/session/session-runner.service.ts`) gains one sentence on `lot_joined`. It is sent with every group opening, so every session that could later be joined has it. Stage instruction packs are not edited.

### 8. An undelivered `lot_joined` wakes an idle session

Today group-lineage items alone never wake a parked session. The rule gains one case: an undelivered `lot_joined` item whose lot is an active, runnable member counts as pending, both in `groupPendingInbox` and in the wake sweep's `selectPendingGroups`.

- Rationale: the wake is derived from the inbox and the membership each time, so a join that commits just after a session settles as finished is still seen by the next sweep. No wake flag is stored.
- A `lot_joined` item for a lot that has since left, or that Match now holds, does not wake the session. It is still delivered with the next turn.

## State, authority and failure behavior

### State table

| Field                                                                                                           | Meaning                                                                                   | Set by                                                                   | Cleared by                                                                                              | Read by                                                                                | Invariant                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_attempt_lot` row with `joined_at` after the attempt was created (existing table, new writer)        | The lot is a member of the session from this time                                         | The join, in the claim transaction                                       | Never deleted; `state` and `ended_at` are set by the existing release, finish, cancel and failure paths | Per-turn lot set, delivery lanes, tool principal, session lot list, failure settlement | At most one active membership per job. At most one membership per attempt and job. The attempt's memberships never number more than its sealed cap |
| `processing_job.current_attempt_id` and `state` (existing)                                                      | The attempt that holds the lot, and the lot's state                                       | The join, through `claimLotWork`, then set to the attempt's mapped state | The existing requeue path (`updateJobUnclaimed`)                                                        | Claim scan, Processing reads, Start and cancel                                         | An active member's job names its attempt, and its state is the one the attempt's state maps to                                                     |
| `media_member_pin` (new): attempt, job, batch, version, blob digest                                             | A joined lot's input needs this media version, so its blob is kept                        | The join, once per version, in the claim transaction                     | Never; pins are insert-only, as command pins are                                                        | Blob retention                                                                         | Every version in a joined member's sealed input has a row. Rows exist only for an attempt and job that have a membership                           |
| `agent_session_inbox` revision item with a `lot_joined` change, on the group lineage (existing table, new kind) | The session has not yet been told about this lot until the control cursor passes the item | The join, in the claim transaction                                       | Passing `processing_group_control_cursor.acked_seq`, as for `lot_left`                                  | Control lane delivery, `read_inbox`, `groupPendingInbox`, `selectPendingGroups`        | Exactly one item per join. It precedes, in sequence, any `lot_left` for the same membership                                                        |
| Sealed input `group.lot_ids` (existing field, meaning narrowed)                                                 | The session's members when this input was sealed                                          | Claim and join                                                           | Never                                                                                                   | Tests only                                                                             | Includes the input's own lot. At most the sealed cap                                                                                               |
| `processing_lot_group.lots_per_session` (existing, unchanged)                                                   | The session's sealed cap                                                                  | Group creation                                                           | Never; the column rejects change                                                                        | Claim, when it checks room                                                             | Immutable                                                                                                                                          |

### Order and locks

The join runs inside `claimGroup`'s transaction, after the lot-claim advisory lock and the capture lock. It then locks the target attempt's row, and takes media and job locks in the existing global order.

The last step before the writes works the decision out again from a fresh read under those locks: the attempt's state, its active and total member counts, its terms against the lot's, the lot's claimability and the media fit. The join proceeds only if the fresh result equals the plan in full. Otherwise the lot is left unclaimed for the next pass.

Events that can land around a join, and the outcome:

| Event                                        | Before the join commits                                                                                                         | After the join commits                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The session fails                            | The fresh read sees the failure; no join                                                                                        | Failure settlement requeues the lot with the other unfinished members                 |
| The session's turn settles as finished       | The join proceeds; the wake rule queues the session                                                                             | Same                                                                                  |
| A turn is claimed                            | The turn's lot set includes or excludes the lot by commit order; either way the notice is delivered on a later delivery or turn | Same                                                                                  |
| The lot's identity changes                   | The lot is no longer claimable; no join                                                                                         | The existing release path ends the membership and sends `lot_left` after `lot_joined` |
| The operator cancels or starts the lot fresh | The capture lock orders it; the lot is not claimable, or is requeued after                                                      | The existing path ends the membership                                                 |
| The operator lowers the cap                  | The fresh read uses the new setting                                                                                             | The membership stays                                                                  |
| The batch is archived or paused              | The claim's existing checks apply to a join as to a new group                                                                   | Unchanged                                                                             |

A failed join rolls back with its transaction: no membership, pin or notice remains.

### Authority

A join grants the session nothing it could not already be given at creation: the lot's own sealed input and media scope, through the same tool checks (`principalForLot`, `groupLotCurrent`, the lot's own evidence scope). The media tools' lot inference already works per active member.

### Compatibility

No existing row changes shape. A session opened before this change lacks the `lot_joined` sentence in its opening; until real batches exist that is test data and is not handled.

## Verification strategy

- **Unit**: the terms helper; the room rule (sealed cap, lowered and raised setting, ended memberships counted); the joinable-state rule.
- **Contract**: `lot_joined` validates as a `bench-intake-revision/2` change; fixture replies stay within contract limits.
- **PostgreSQL integration** (`tests/processing/lot-groups.functional.test.ts` and siblings): each scenario in the delta, including the join that loses to a failure, the media-limit refusal, pin rows for a joined lot and blob retention through a member pin.
- **Seeded sequence test**: a new randomised test beside `agents/session-continuation-groups.integration.test.ts`. Events: lot becomes ready, identity change, Match hold and release, operator cancel, Start fresh, cap change, turn claim, turn settle (idle, failed, interrupted), and control or lot delivery. The generator also injects events between the session's tool calls within a turn. After every step it checks:
  1. each job has at most one active membership, and an active member's job names its attempt;
  2. no attempt has more memberships than its sealed cap, and none has two for one job;
  3. every member that joined after its attempt was created has exactly one `lot_joined` item, ahead of any `lot_left` for it;
  4. after a wake sweep, no idle session has a runnable member with an undelivered `lot_joined` or lane item;
  5. every version in a member's sealed input is pinned by the command or by a member pin;
  6. every member's sealed mode and step text at its join equal the session's terms.
     The test prints its seed and sequence on failure, and each bug found keeps a hand-written regression.
- **Simulated server behaviour** in tests cites the `intake-server/src` code it follows, as [AGENTS.md](../../../AGENTS.md#testing) requires.
- **Frontend**: a session row and the session page show a lot that joined after creation; fixtures validate against the contract.
- **Real VM**: one small batch on the agent VM showing a later lot joining a running Research session. It needs Mitch's go-ahead for the run. Mock sessions do not establish provider behaviour.
- The full PostgreSQL and process tiers run in CI, not locally.

## Migration, rollout and recovery

- One new migration adds `media_member_pin` with its grants. Applied migrations are left as they are.
- No rows are removed: existing sessions and batches stay readable.
- No flag. The change is delivered in PRs that each leave `main` working: the pin table and the notice kind land first with no writer, then the join.
- Rollback is a revert of the join PR. Memberships, pins and notices written by joins stay valid rows for the reverted code, which reads membership fresh and ignores `media_member_pin`; a reverted control lane would not deliver `lot_joined` items, so revert the notice PR only after the join PR.

## Risks and open decisions

- **Deferred limit: no rejoin.** A lot released from a session cannot join it again, so a lot Examine revises after publishing still needs another session. Allowing it means changing the membership key and every reader keyed by attempt and job (modes, cursors, proposals), which is out of proportion to this change. If the extra session proves common once joining ships, it becomes its own backlog item.
- **Redundant notice before the opening** (decision 7): accepted; guidance covers it.
- **A long-lived session's context grows** with each lot it takes. The cap bounds it, and a full session takes no more lots.
- **Readers of the command pin**: `processing/attempts/attempt-state.repository.ts` reads `media_command_pin` for lead evidence coverage. Task 1 confirms those reads concern only Examine's command, and adds the member pin to them if not.
- **Stale identity after the first turn**: `claimGroupLots` releases a member with a stale pin only before the session's first turn; later it waits on the identity path's release. A lot that joins after the first turn always takes the later route. Task 3 confirms that route releases it, and the sequence test's identity-change event covers it.
- Unresolved decisions for Mitch: None.
