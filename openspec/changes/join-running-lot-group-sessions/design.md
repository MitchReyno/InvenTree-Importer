# Design assessment

## Context and grounding

The change is nontrivial: it reverses a recorded rule and touches the claim, delivery, history and media boundaries of `intake-server`, plus one contract kind. Paths below are under `intake-server/src` unless they name another package.

How lot groups work today:

- `claimLotGroups` (`processing/lot-claim.service.ts`) runs on every pass of the session worker loop (`agents/session/session-worker-main.ts`). Per batch and stage, under the lot-claim advisory lock and the batch's capture lock, `claimGroup` picks claimable lots, seals one input per lot and calls `createLotGroupAttempt` (`processing/sessions/session-attempts.service.ts`).
- `createLotGroupAttempt` writes one input per member, one command naming the anchor's input, the command's media pin for the union of the lots' scopes, one attempt, a `processing_attempt_lot` row per member, the group lineage, `processing_lot_group` with the sealed cap, the queued `agent_session`, and claims each job.
- Each member's input is sealed from the agent settings read at that moment (`prepareSessionAttempt`): the profile, the resolved provider, sign-in method, model and effort, the web settings, the description style and the step text.
- A turn runs under one manifest, the session's (`current.manifest` in `agents/session/session-runner.service.ts`). Its provider route and public-page policy come from that manifest (`agents/shared-vm/turns/turn-policy.ts`), whatever the other members' inputs say.
- Membership is read fresh from `processing_attempt_lot` for the per-turn lot set (`agents/session/group-turn.service.ts`), delivery lanes (`agents/session/lot-delivery.service.ts`), the tool principal (`agents/tools/capability.service.ts`) and the session's lot list. Nothing at runtime reads the sealed `group.lot_ids`. One consumer does hold a snapshot: the synthetic driver works through the `lots` array captured when the turn was claimed (`agents/session/synthetic-turn.ts`).
- Each lot has its own inbox lane and cursor on its job lineage. The group lineage carries control items, `match_hold` and `lot_left`, read after `processing_group_control_cursor.acked_seq` (`agents/session/group-lanes.repository.ts`).
- `groupPendingInbox` counts the control lane and the lot lanes whenever at least one member is runnable, and counts nothing when none is (`agents/session/lot-delivery.service.ts`). The wake sweep's `selectPendingGroups` reads group-lineage items the same way (`agents/session/session-reads.repository.ts`).
- A turn ends idle. The session is `finished`, `waiting_input` or `queued` by what is pending, and a finished session is resumable (`agents/session/session-runner.service.ts`). A resume that finds the provider conversation gone settles the session as interrupted (`resume_unavailable`), which the failed-group requeue does not cover.
- The command's media pin cannot be widened: `pinCapturedCommand` refuses a second pin whose manifest or pin set differs (`media/locked-inputs.service.ts`), and pins are insert-only. `lockMediaInputScopes` resolves scopes from the batch's current Capture selection, not from what earlier inputs sealed (`media/inputs.service.ts`).
- Session history reads inbox items only from lineages that are member job IDs (`agents/tools/history.repository.ts`), so an item on the group lineage is not in a session's history, and a member's brief is dated at the group's queue time.

## Goals and constraints

The goals are those of [proposal.md](proposal.md) and the requirements in the [capability delta](specs/processing-agent-sessions/spec.md).

Constraints:

- Every lot's input stays sealed, and says truthfully what governs the lot's work. A join seals a new input for the joining lot and changes no existing input, command or pin.
- A session still holds one slot.
- The rule for which lots may share a session is one rule, used both when a session is created and when a lot joins it.
- No backfill or old-row handling ([AGENTS.md](../../../AGENTS.md#database-contents)).

## Decisions and alternatives

### 1. The claim joins before it creates, one session per transaction

`claimGroup` first looks for the oldest existing session of the batch and stage that can take at least one claimable lot, and joins to it every claimable lot it can take, oldest first. That is one transaction with one recipient session. The sweep's existing rounds (`GROUPS_PER_PAIR`) repeat this, and a round that finds no session to join forms a new group by the existing path.

- Rationale: the claim already holds the locks that Start, cancel and regroup take, and already computes each lot's mode, step text and media. One recipient per transaction keeps the lock order below provable.
- Rejected: a separate join sweep, which would need the same locks and candidate checks and could disagree with the claim about one lot.
- Rejected: joining to several sessions in one transaction, which would hold one session's attempt while taking another's jobs.

### 2. One helper decides whether lots may share a session

`sameGroupTerms` today compares a candidate's mode and step text with the first chosen lot's. It becomes one helper over a session's **terms**: the mode, the step text, and the execution settings that a turn takes from the session's manifest. Those are the profile, the resolved provider, sign-in method, model and effort for the stage, the web settings, the description style and the stage instruction pack digest.

- For a new group, the terms are the first chosen lot's, as now. Lots claimed together are sealed from one settings read, so their settings already agree.
- For an existing session, the terms are read from its anchor member's sealed input. A lot joins only when the input it would be sealed with now has the same terms. The joining lot's input is then sealed from the current settings in the ordinary way, and matches what the session runs under.
- Rationale: this extends the existing step-text rule ("a session never mixes guidance from either side of an edit") to every setting a turn takes from the session. A lot queued after the operator turns public pages off, or changes the model, goes to a new session that runs with the new setting.
- Rejected: sealing the joining lot with the session's older settings. The lot would run under settings the operator has since changed.
- Rejected: storing the terms on `processing_lot_group`, a second copy of sealed facts.
- Note: a lot's mode can change inside a session after it joins, as it can today. The comparison is always against the terms the session was created with.

### 3. Which sessions can take a lot

A session can take a lot when its attempt is `queued`, `running`, `waiting_for_user` or `ready`, it has at least one active member, and it has never held the lot.

- A `ready` session is included, so a photo added after the agents finish reuses the conversation that already knows the batch.
- `interrupted` and failed sessions are excluded: an interrupted session waits for a person or for recovery, and a failed one requeues its lots.
- A session with no active member is excluded, because it settles as cancelled or replaced on its next claim (`groupLive`).
- A lot never rejoins a session it has held. The membership key is the attempt and the job, and the session was told the lot left.

### 4. Room is the lower of the sealed cap and the current setting

A session has room while the lots it has ever held number fewer than the lower of `processing_lot_group.lots_per_session` and the current setting for its stage. The join reads agent settings with the settings lock, so a cap save is ordered before or after the join.

- Counting every membership, ended ones included, matches what the conversation has seen and the contract's `MAX_SESSION_LOTS` bound on a session's lot list.
- Rejected: the sealed cap alone, which would ignore a lowered setting until the session ends.

### 5. A joining lot is sealed like a claimed one

The join calls `prepareSessionAttempt` for the lot with the session's sealed cap and `group.lot_ids` set to the session's members at that moment plus the lot. `group.lot_ids` therefore means "the members when this input was sealed". The contract's shape does not change. The join then stores the input and its brief pages, inserts the membership, and claims the job by its queue generation (`claimLotWork`).

The job then takes the state the existing rules give a member of that attempt. A member's job follows the attempt's state except where the existing rules already differ, as for a lot Match holds.

### 6. Joined lots get their own add-only media pins, and the fit is checked from sealed media

A new table, `media_member_pin`, records the versions a joined lot's input needs, keyed by attempt, job and version. The command's own pin and binding are not touched. Blob retention reads both tables.

The fit check does not ask Capture what the earlier lots hold now. It takes the union, by version ID, of:

- the versions in the command's sealed pin set;
- the versions in `media_member_pin` for the attempt;
- the versions in the joining lot's newly locked input.

The union is checked against the limits one input must meet (`MEDIA_INPUT_MAX_VERSIONS` and the byte limits the sealing path applies), through one function the sealing path also uses. A lot that does not fit is not joined.

- Rationale: the session's media is what was sealed into it. A photo an earlier lot lost in Review is still in the conversation, and a replacement photo that was never sealed is not.
- Rationale for the table: the command's pin set equals its manifest by a checked invariant, and a retried pin of the same command must still match.
- Rejected: `lockMediaInputScopes` over the members' current scopes. It would drop versions the session still holds and could refuse a lot because unrelated replacement media was still being prepared.
- Rejected: a second command per join. A command is dispatched and owns an attempt; a join has neither.

### 7. The session is told with a `lot_joined` control item

A join appends a `bench-intake-revision/2` item to the group lineage with one change, `{kind: 'lot_joined', lot_id}`, in the join's transaction. The control lane's filter gains this kind. A running turn receives it on its next delivery, ahead of the lot's own lane, and `read_inbox` returns it between turns. The item carries no brief text: the session calls `read_lot`, which already serves sealed brief pages for any active member.

- The list of control kinds is written in the delivery filter and in the wake SQL. Both read it from one helper.
- The instruction travels with the notice, not only with the opening. The group guidance in the opening gains one sentence on `lot_joined`, and the resume prompt gains the same sentence whenever a `lot_joined` item is pending. A conversation opened before this change therefore gets it too.
- The synthetic driver re-reads the session's members when it reads a `lot_joined` item, so a lot that joins after the turn was claimed is worked in that turn or stays owed one.
- Rejected: sending the lot's brief section inside the notice. It would duplicate the brief when the opening already lists the lot, and would need its own byte budget.
- Trade-off: a session that has not sent its opening receives the notice as well as an opening that lists the lot. The guidance says a lot already in the opening needs no second read.

### 8. Waking uses the existing rule

No new wake rule is added. A `lot_joined` item is a control item, so it is pending under the rule that already governs `lot_left`: it counts when at least one member of the session is runnable.

- A joined lot is runnable when it joins, so its notice wakes an idle session.
- If the joined lot is the only runnable member and Match then holds it, nothing is pending until its mode arrives. The notice is delivered with that turn.
- If the joined lot has left and another member is runnable, the session is woken and receives `lot_joined` then `lot_left`, as it would be woken for the `lot_left` alone today.
- The wake is derived from the inbox and the membership each time, so a join that commits just after a session settles as finished is seen by the next sweep. No wake flag is stored.
- A paused or archived batch's sessions are not woken, as now.

### 9. Session history shows the join

The history read includes group-lineage `lot_joined` items for the session they were sent to, in the session's view and in the joined lot's own view. A member's brief is dated when its membership began, not when the session was first queued. The entry has a readable summary ("Lot B joined this session"). This is built with the join, so the notice and its history arrive together.

### 10. A joined lot that was never delivered is requeued when the conversation cannot be reopened

A finished session may take a lot and then find, on resume, that the provider conversation is gone (`resume_unavailable`). The session settles as interrupted, as now. A member whose `lot_joined` item was never delivered is then released and requeued, so it goes to another session. Members the session had already been told about keep the existing behaviour and wait for Start fresh.

- Rationale: the session never saw the lot, so no work is lost by moving it, and the operator is not asked to restart a lot they just added.
- Rejected: requeueing every unfinished member of an interrupted session. That changes existing recovery for lots this change does not touch.

## State, authority and failure behavior

### State table

| Field                                                                                                           | Meaning                                                                                                             | Set by                                                                                                  | Cleared by                                                                                                                  | Read by                                                                                         | Invariant                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing_attempt_lot` row with `joined_at` after the attempt was created (existing table, new writer)        | The lot is a member of the session from this time                                                                   | The join, in the claim transaction                                                                      | Never deleted; `state` and `ended_at` are set by the existing release, finish, cancel and failure paths, and by decision 10 | Per-turn lot set, delivery lanes, tool principal, session lot list, history, failure settlement | One row per attempt and job, by the table's key. At most one active membership per job, kept by the job's row lock and `claimLotWork`'s queue-generation check. No more memberships per attempt than its sealed cap, kept by the attempt's row lock |
| `processing_attempt_lot.input_id` (existing)                                                                    | The sealed input that governs this member's work                                                                    | The join                                                                                                | Never                                                                                                                       | Tool principal, mode binding, history                                                           | Names an input sealed for this job, whose terms equal the session's                                                                                                                                                                                 |
| `processing_input` row and its brief pages (existing tables, new writer)                                        | The joining lot's sealed input and the pages of its brief                                                           | The join, through `prepareSessionAttempt` and `storeInputPages`                                         | Never                                                                                                                       | `read_lot`, the tool principal, history                                                         | Immutable once written. `group.lot_ids` includes the input's own lot                                                                                                                                                                                |
| `processing_job.current_attempt_id`, `state`, `unclaimed_since` and `revision` (existing)                       | The attempt that holds the lot, the lot's state, and when it last became unclaimed                                  | The join, through `claimLotWork`: it sets the attempt, clears `unclaimed_since` and advances `revision` | The existing requeue path (`updateJobUnclaimed`)                                                                            | Claim scan, Processing reads, Start and cancel                                                  | An active member's job names its attempt. Its state is the one the existing rules give a member of that attempt, which differs from the attempt's own for a lot Match holds                                                                         |
| `media_member_pin` (new): attempt, job, batch, version, blob digest                                             | A joined lot's input needs this media version, so its blob is kept                                                  | The join, once per version, in the claim transaction                                                    | Never; pins are insert-only, as command pins are                                                                            | Blob retention, the media fit check                                                             | Every version in a joined member's sealed input has a row. Rows exist only for an attempt and job that have a membership                                                                                                                            |
| `agent_session_inbox` revision item with a `lot_joined` change, on the group lineage (existing table, new kind) | The session has been sent this notice                                                                               | The join, in the claim transaction                                                                      | Never deleted                                                                                                               | Control lane delivery, `read_inbox`, `groupPendingInbox`, `selectPendingGroups`, history        | Exactly one item per join. It precedes, in sequence, any `lot_left` for the same membership                                                                                                                                                         |
| `processing_group_control_cursor.acked_seq` (existing, new role)                                                | Control items up to this sequence have been delivered. It now also says which joins the session has been told about | The existing control acknowledgement                                                                    | Never; it only advances                                                                                                     | Control lane delivery, the wake rule, decision 10                                               | Advances only past items the provider accepted                                                                                                                                                                                                      |
| Sealed input `group.lot_ids` (existing field, meaning narrowed)                                                 | The session's members when this input was sealed                                                                    | Claim and join                                                                                          | Never                                                                                                                       | Tests only                                                                                      | At most the sealed cap                                                                                                                                                                                                                              |
| `processing_lot_group.lots_per_session` (existing, unchanged)                                                   | The session's sealed cap                                                                                            | Group creation                                                                                          | Never; the column rejects change                                                                                            | Claim, when it checks room                                                                      | Immutable                                                                                                                                                                                                                                           |

### Order and locks

The join runs inside `claimGroup`'s transaction, with one recipient session. Its lock order is:

1. the lot-claim advisory lock for the batch and stage;
2. the batch's capture lock, which the turn claim and turn settlement also take, so they are ordered with the join;
3. the agent settings lock;
4. media, for the joining lots;
5. the joining lots' job rows;
6. the recipient attempt's row, then its session row.

Jobs come before the attempt because held-slot recovery (`agents/held-capacity.service.ts`) takes a group's member jobs and then its attempt without the batch lock. The join takes only jobs that are unclaimed, which recovery of another group does not hold for that group, and takes one attempt. Task 3 confirms this order against each path that locks an attempt or a job, and changes it in this document first if any path differs.

The last step before the writes works the decision out again from a fresh read under those locks: the attempt's state, its active and total member counts, its terms against each lot's, each lot's claimability and the media fit. The join proceeds only if the fresh result equals the plan in full. Otherwise the lots are left unclaimed for the next pass.

Events that can land around a join, and the outcome:

| Event                                        | Before the join commits                                                                                                                       | After the join commits                                                                                      |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The session fails                            | The fresh read sees the failure; no join                                                                                                      | Failure settlement requeues the lot with the other unfinished members                                       |
| The session's turn settles as finished       | Ordered by the capture lock; the existing wake rule queues the session                                                                        | Same                                                                                                        |
| A turn is claimed                            | Ordered by the capture lock; the turn's lot set includes the lot or the notice reaches it on a later delivery                                 | Same                                                                                                        |
| The lot's identity changes                   | The lot is no longer claimable; no join                                                                                                       | The existing release path ends the membership and, when a peer remains, sends `lot_left` after `lot_joined` |
| The operator cancels or starts the lot fresh | The capture lock orders it; the lot is not claimable, or is requeued after                                                                    | The existing path ends the membership                                                                       |
| The operator saves agent settings            | The settings lock orders it; the fresh read uses the saved values for the terms and the cap                                                   | The membership stays                                                                                        |
| The batch is paused                          | The claim's existing checks apply to a join as to a new group                                                                                 | The session is not woken while paused                                                                       |
| The batch is archived                        | As a new group: the claim waits, or fails with `batch_archived` when the archive lands between its scan and the capture lock (#809, existing) | Unchanged                                                                                                   |
| The provider conversation cannot be reopened | Not applicable                                                                                                                                | Decision 10                                                                                                 |

A failed join rolls back with its transaction: no input, membership, pin or notice remains.

### Authority

A join grants the session nothing it could not already be given at creation: the lot's own sealed input and media scope, through the same tool checks (`principalForLot`, `groupLotCurrent`, the lot's own evidence scope). A joined lot gets the same eligibility and validation as a lot the session was created with: a held lot, an invalid proposal or an ambiguous shared photo is still refused. Because of decision 2, the settings in a joined lot's input are the settings its turns run under.

### Compatibility

No existing row changes shape. A conversation opened before this change gets the `lot_joined` instruction from the resume prompt (decision 7).

## Verification strategy

- **Unit**: the terms helper, with each setting differing in turn; the room rule (sealed cap, lowered and raised setting, ended memberships counted); the joinable-state rule; the media fit over sealed version sets.
- **Contract**: `lot_joined` validates as a `bench-intake-revision/2` change; fixture replies stay within contract limits, with evidence and version IDs pinned wherever the code sorts by them.
- **PostgreSQL integration** (`tests/processing/lot-groups.functional.test.ts` and siblings): each scenario in the delta. Named cases beyond the scenarios:
  - settings saved between two lots, including public pages turned off: the second lot does not join;
  - an earlier lot's photo removed in Review before the join: the removed version still counts toward the fit;
  - replacement media still being prepared for an earlier lot: the join is not refused for it;
  - one member runnable while the joined lot is held, and while it has been released;
  - the real history endpoint returns the join through the session's view and the joined lot's view;
  - the synthetic driver works a lot that joins after its turn was claimed;
  - a resume with the conversation gone requeues an undelivered joined lot.
- **PostgreSQL barrier tests** for lock order and lost updates, which event injection cannot reach: a join against held-slot recovery of the recipient and of another group, and a cap save between the join's settings read and its commit.
- **Seeded sequence test**: a new randomised test beside `agents/session-continuation-groups.integration.test.ts`. Events: lot becomes ready, identity change, Match hold and release, operator cancel, Start fresh, settings save, turn claim, turn settle (idle, failed, interrupted, conversation gone), and control or lot delivery. The generator also injects events between the session's tool calls within a turn. After every step it checks:

  1. each job has at most one active membership, and an active member's job names its attempt;
  2. no attempt has more memberships than its sealed cap, and none has two for one job;
  3. every member that joined after its attempt was created has exactly one `lot_joined` item, ahead of any `lot_left` for it;
  4. after a wake sweep, no idle session in a live batch has a runnable member with an undelivered control or lane item;
  5. every version in a member's sealed input is pinned by the command or by a member pin;
  6. every member's sealed terms equal the session's;
  7. a ready lot that an existing session can take is a member of an existing session after the claim, not of a new one.

  Invariant 7 is the one that fails before the join exists. The test prints its seed and sequence on failure, and each bug found keeps a hand-written regression.
- **Simulated server behaviour** in tests cites the `intake-server/src` code it follows, as [AGENTS.md](../../../AGENTS.md#testing) requires.
- **Frontend**: a session row and the session page, given a first response and then a refreshed one in which a lot has joined, show the lot and the join entry. Fixtures use the existing session DTOs and validate against the contract.
- **Real VM**: one small batch on the agent VM showing a later lot joining a running Research session. It needs Mitch's go-ahead for the run. Mock sessions do not establish provider behaviour.
- The full PostgreSQL and process tiers run in CI, not locally.

## Migration, rollout and recovery

- One new migration adds `media_member_pin` with its grants. Applied migrations are left as they are.
- No rows are removed: existing sessions and batches stay readable.
- No flag. The change is delivered in PRs that each leave `main` working: the pin table and the notice kind land first with no writer, then the join.
- Rollback is a revert of the join's writer only. The pin table with its retention read, the notice kind with its delivery, and the history read stay installed, so memberships, pins and notices already written by joins remain valid and readable. Reverting those readers as well would leave stored notices that nothing interprets.

## Risks and open decisions

- **Deferred limit: no rejoin.** A lot released from a session cannot join it again, so a lot Examine revises after publishing still needs another session. Allowing it means changing the membership key and every reader keyed by attempt and job (modes, cursors, proposals), which is out of proportion to this change. If the extra session proves common once joining ships, it becomes its own backlog item.
- **Fewer joins after a settings save.** Under decision 2, lots queued after any change to the stage's provider, model, effort, web settings or description style start a new session. This is the intended reading of a settings save, and matches the step-text rule.
- **Redundant notice before the opening** (decision 7): accepted; guidance covers it.
- **A long-lived session's context grows** with each lot it takes. The cap bounds it, and a full session takes no more lots.
- **Readers of the command pin**: `processing/attempts/attempt-state.repository.ts` reads `media_command_pin` for lead evidence coverage. Task 1 confirms those reads concern only Examine's command, and adds the member pin to them if not.
- **Stale identity after the first turn**: `claimGroupLots` releases a member with a stale pin only before the session's first turn; later it waits on the identity path's release. A lot that joins after the first turn always takes the later route. Task 3 confirms that route releases it, and the sequence test's identity-change event covers it.
- Unresolved decisions for Mitch: None.
