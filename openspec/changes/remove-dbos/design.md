# Design assessment

## Context and grounding

Two loops replace two DBOS queues. The [proposal](proposal.md) has the evidence. Complexity is moderate: the code is small, and the risk is in what happens when a runner dies, loses its database or meets a second runner.

## Goals and constraints

- A job has one record, and every decision about it is made under that record's lock.
- Nothing about a double write changes: the journal, the host claim and the writer lock stay as they are.
- Each PR leaves `main` working. Between PR-A and PR-B only apply uses DBOS.

## Decisions and alternatives

### D1. The pass is the only order sessions start in

Each pass reads up to 50 queued sessions in claim order and claims them one after another. A claimed turn is then driven in the background, as now.

- Only the worker holding the supervisor lock starts sessions, and only its pass does. So the pass's order is the slot order. `claimSessionSlot` checks that a slot is free, and no longer asks who is ahead. With both, a session the pass skips would still hold its place in the other.
- The scan leaves out, before its limit: another profile's sessions, a first turn of another handler version (D3), attempts that aren't current, and sessions set aside (D2). That fixes #753.
- `sessionSlotsToSpare`, which paces how many lots are sealed, counts waiting sessions by the same rule.
- The turn is tracked (`drivingTurns`) from before its claim, so a held-slot recheck never sees a claimed slot with no turn. A session this worker is already driving is skipped.
- A claim that finds no free slot ends the pass's claims, because every session behind it would find none. The next pass tries again, so a freed slot is taken within about half a second, and the 30 s wait for a slot goes.
- No claim starts once shutdown has begun.

Rejected: starting every candidate at once, as DBOS did. Up to eight would each wait for a slot, and sessions that can't start would take those places.

A lead queued while a pass is running waits for the next one. Today it would go ahead of a lot session claimed in that half second. If that session takes the last slot, the lead waits until one is free, which can be a whole turn. That is rare enough to accept.

### D2. A session that can't start waits a minute

A claim that ends in any way other than a started turn or "no free slot" sets the session aside for a minute, in memory. This keeps today's pace for a session that fails. A restart forgets it, which costs one extra try.

- It is set aside under its attempt and the time it was queued, so one queued again by an answer or a resume is tried at once. Paused, archived and held sessions are left out of the scan and never set aside, so Resume and a freed hold are acted on by the next pass.
- A turn put back before it ran, as when every VM connection is busy, keeps its turn count. Put back once, it is tried again at once, because a note or photo that lands as a turn starts puts it back too. Put back twice running, it waits a minute from its last claim, or a busy VM would have it claimed every pass. It still counts as waiting for a slot, since only room is missing, so no lot is claimed into its place.
- A brief database failure ends the pass and sets nobody aside, unless the same session fails so twice running. That one has a trouble of its own, such as a locked row, and would hold back the rest. A lost supervisor lock ends the worker.
- A turn or claim that throws is caught and logged as one failure run for its attempt. The worker carries on.

### D3. First turns keep their version check

A session whose turn count is 0 starts only if its command names this worker's handler version, and its stored command passes the checks `executeSessionCommand` makes now: scope, attempt and payload digest. Later turns have no version check, as now.

A first turn of another version never starts, so its job shows `worker_version_conflict`. The spec asks for that today, but the code shows it only for another profile.

### D4. One runner for a deployment

The runner takes a session advisory lock named for its deployment, on a connection it keeps for that alone, before it does anything else. It refuses to start with `apply_runner_already_running`.

A lock alone isn't enough, because a runner can lose it without noticing. So it is fenced as the session worker's is (`agents/supervisor-fence.service.ts`):

- Every transaction that claims a dispatch or takes up a request for provenance files first checks that this runner's connection still holds the lock, and refuses if not.
- A new runner waits for any such transaction to end before it looks at a dispatch. After that, each dispatch is either claimed or will never be claimed by the old runner.

The fence's helper takes the lock's name, so both workers share it.

If the lock's connection is lost, the runner claims nothing more, tells its apply child to stop, waits for it to end and exits with an error. Its supervisor or the operator starts it again. The stop is remembered, so a child that hasn't been forked yet never is.

Rejected: using the writer's lock for this. Apply's child holds that one, and holding it in the runner would block the child.

### D5. Inspect what was left running, holding the writer's lock

At every start, the runner inspects each `running` dispatch in order, and ends each provenance-file request left `sending`. Each settlement is a transaction that holds the writer's advisory lock until it commits, tried again until that lock is free. Only then does the runner take new work.

- An apply child that outlived its runner holds that lock until it stops, and it stops at its next step once its parent is gone or tells it to. So nothing is inspected while it can still send.
- A child that has been forked but doesn't hold the lock yet is closed off from the other side. Once it has the lock, and before its first request, an apply child checks that its dispatch is still `running`, and a provenance-file child that its request is still `sending`. Either ends if not. The apply child is given its dispatch's ID for this. Inspection and this check both happen under the writer's lock, so one always sees the other.
- A child left sending provenance files holds the same lock, so it is waited for too, even with no dispatch `running`.
- It can't wait on the host claim, which outlives a crash on purpose (#607).

Meanwhile, settling cancelled dispatches carries on and provenance files don't start. The wait is logged once. An inspection that loses the database is tried again.

A killed runner also leaves its host claim behind, and today every later dispatch is then claimed and ends `interrupted`, one by one. The loop checks for a held host claim before it claims, and leaves the dispatch queued, logged as waiting. It checks once this runner's own provenance files have given way, so it never waits for itself. The live app guide already says runs stay queued after such a crash, and this makes it true.

### D6. One dispatch at a time, in order

The loop takes the oldest queued dispatch and tries it until it is decided, pausing 2 s to 1 min between tries (`retryDelayMs`). A waiting dispatch holds back those behind it, as now, because they need the same writer. Settling cancelled dispatches and sending provenance files run beside it, as now. A dispatch cancelled while it waits is settled by that pass, and the loop moves on at its next try.

The pauses are in memory. A restart tries at once.

### D7. A dispatch that can't run is settled

An attempt that throws settles its dispatch:

| The dispatch was | It becomes                                                                                               | Code                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `queued`         | `interrupted`, with nothing sent, and its source released if the journal is settled                      | `dispatch_refused`                          |
| `running`        | `finished` if its journal says the run is over, and `interrupted` if not or if the journal can't be read | none, or `original_run_inspection_required` |

The run then reads "Needs checking", and the operator can resume it or cancel it. `finished` would be wrong for a refused start: the run would read "waiting to be queued", with a Start that does nothing. The reason is in the log and the row, not on the page, so the browser contract doesn't change.

Cancelling such a run must be possible and must end it:

- The page offers **Request cancellation** for a run whose dispatch is `interrupted` and which has no unknown result. Today it offers that only for a run that is queued, stopping or running. It already has what it needs to tell.
- The pass that settles cancelled dispatches also takes a run whose latest dispatch is `interrupted`, for either reason, and was revoked by a cancellation newer than its selection (`selectionRevoked`). So an older cancellation never ends a later resume. Under the run's decision lock, it checks that this is still the latest dispatch, releases the source where the journal is settled, and settles the dispatch as `finished` with `dispatch_cancelled`. The run then reads as stopped, and a resume made meanwhile keeps its source.

If settling fails too, the loop pauses and tries again.

One refusal is about the runner and not the dispatch: a profile that doesn't match its deployment (`apply_runner_profile_refused`). It stops the runner and leaves the dispatch queued for one with the right configuration. A `running` dispatch is inspected before the writer check, so this can't strand it.

**Dispatches already stuck.** Under DBOS, a dispatch that failed for good stays `queued`. The new loop would start it at once, perhaps months later, and write to InvenTree. The app's tables can't tell such a dispatch from one that is waiting, since a reason for waiting stays on the row after a failure. So PR-B's migration settles every `queued` dispatch that DBOS took, or whose delivery conflicted, as `interrupted` with `dispatch_refused`. This also stops dispatches that were waiting for their writer or behind another. Nothing is sent, and the operator resumes what they still want. One that DBOS never took stays queued.

Rejected: trying an unknown failure for ever. It would hold back every later dispatch with nothing on screen to explain it.

### D8. What goes last

- `outbox`, and `workflow_id` and `queue_name` on `command`. Readers use the command's ID. `handler_version` stays.
- The scheduler login, its URLs and its connection budget.
- The archive's `scheduler` field. The format becomes `bench-intake-archive/2`, and `/1` is refused, since no batch counts as real yet.
- The `dbos` schema stays in an existing database. Its owner is the scheduler login, so a migration may not be allowed to drop it. The operations guide gives the command.
- Retained setup keeps its scheduler URLs, and a live app's record of what it wrote can't be replaced, so each reader ignores them: the runner's config, `app.json` in all three versions (`dev/state.ts`) and the launcher (`tooling/dev/stack.cjs`). Version 1 compares its runner file with its state exactly, so both ignore the key or neither does.

## State, authority and failure behavior

No persisted field is added. These change:

| State                                  | Meaning                                                                              | Set by                             | Cleared by                                                                | Read by                               | Invariant                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `agent_session.session_state = queued` | A turn is owed                                                                       | Start, resume, requeue (unchanged) | The claim                                                                 | The pass                              | The only record that a turn is owed                                                                                               |
| Sessions set aside (memory)            | Can't start yet                                                                      | A claim that didn't start          | One minute, being queued again, or a restart                              | The scan and `sessionSlotsToSpare`    | Never holds back another session                                                                                                  |
| Last started turn (memory)             | The turn count an attempt's last turn was claimed at, and how often it started there | A claim that started a turn        | One minute, or a restart                                                  | The scan                              | A turn put back twice running waits a minute                                                                                      |
| Claims cut short (memory)              | The last claim met a brief database failure                                          | That failure                       | The next claim of the same entry that gets an answer, or setting it aside | The pass                              | One session holds the rest back for one pass at most                                                                              |
| `manual_dispatch.state`                | The dispatch's progress                                                              | Start, the claim, settling         | Never                                                                     | The loop, apply's child, the run view | `running` only while this runner's attempt has it, or until the next runner inspects it. A child sends only while it is `running` |
| `manual_dispatch.safe_code`            | Why it waits or ended                                                                | The attempt, D7                    | The claim                                                                 | The run view                          | Every settled dispatch that was never claimed has one                                                                             |
| Runner lock                            | One runner for a deployment                                                          | Start                              | Exit or a lost connection                                                 | The next runner, every claim          | No claim commits without it                                                                                                       |

What each failure leads to:

| Failure                                      | Result                                                                                                                                                                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The worker dies in a turn                    | As now: the next one confirms the slot and interrupts the session                                                                                                                                                                                 |
| The worker dies between a claim and its turn | The same, since the claim recorded the turn                                                                                                                                                                                                       |
| The runner dies before a claim               | The dispatch is still queued                                                                                                                                                                                                                      |
| The runner dies after a claim                | The next one inspects it once the writer lock is free (D5)                                                                                                                                                                                        |
| The runner loses its lock and notices        | It stops its child and exits (D4)                                                                                                                                                                                                                 |
| The runner loses its lock and doesn't notice | Its claims are refused, and its child ends before sending if the next runner has inspected the dispatch (D4, D5)                                                                                                                                  |
| The intake database is lost as apply ends    | The attempt waits and then inspects, if the runner keeps its lock. A database restart takes the lock with it, so the runner exits. It settles first if the database is back and no other runner has the lock, and otherwise the next one inspects |
| A second runner starts                       | It refuses                                                                                                                                                                                                                                        |
| The app stops between a commit and a start   | Nothing to repair, since the commit is the record                                                                                                                                                                                                 |

## Verification strategy

- **Sessions:** a seeded sequence test of passes over an in-memory queue that follows the real claim's rules. It mixes queuing, pausing, cancelling, holding, slot changes, failures, a worker restart and events between two claims of a pass. It checks that no session runs twice at once, slots are never exceeded, order is kept, and every session that may run does within a bounded number of passes. Fixed cases: one slot with a failing session at the head, and the same with a first turn of an older handler. One database test runs the real read, claim and turn through a pass, with a cancel and a pause landing between the read and the claim.
- **Apply:** a seeded sequence test of the loop with the same kind of events, including a kill at each point of an attempt, a lock lost without the runner noticing, and a recovery of a partly applied run. Fixed cases: a host claim left by a killed runner, and a run cancelled, resumed and then refused. It checks that apply is launched at most once for a dispatch, none stays `running` or queued for ever, and the source is released only when nothing can still send.
- **Processes:** the real runner, killed while apply runs and started again; a second runner; a runner whose lock connection is ended during apply; a child held between its fork and its writer lock while another runner inspects; a stop during a wait and during apply. The real worker, killed with queued and running sessions.
- **Ported:** each rule the DBOS tests prove today is proved on the loops. The PR lists where each went.
- **Archive:** a round trip on `/2`, and `/1` refused.
- **Upgrade:** a database with queued work and a `dbos` schema from before the change, for each PR.

Core flows touched, each with its existing evidence kept and extended where named:

| Flow                    | What changes                         | Evidence                                           |
| ----------------------- | ------------------------------------ | -------------------------------------------------- |
| `processing-start`      | How the command reaches the worker   | `session-worker-main.functional.test.ts`, extended |
| `agent-cancel-recover`  | The same worker restart without DBOS | `stale-slots.functional.test.ts`                   |
| `agent-question-answer` | How an answered session wakes        | `sessions.service.functional.test.ts`              |
| `apply-run`             | How a dispatch is taken              | `manual-runner.functional.test.ts`                 |
| `apply-cancel-recover`  | Recovery after a crash               | `manual-runner.functional.test.ts`, extended       |

## Migration, rollout and recovery

PR-A has no migration, and PR-B's only settles dispatches already stuck (D7). Other work queued before either is found in the app's own rows. DBOS rows left behind are never read again.

Both PRs need the old process stopped before the new one starts, as an update already does. An old runner doesn't take the new lock, so a deployment must not run one of each.

PR-C's migration drops what nothing reads. Going back past it isn't supported.

## Risks and open decisions

- **An apply child that never stops** keeps the writer lock, so the next runner waits before it inspects. It logs that it is waiting. Today the run would be inspected while the child may still send.
- **The runner login's connections.** The runner lock takes one of its pool's four for good, and each settlement at a start holds the writer lock on one more. The loop, the pass over cancelled runs and the file pass each use one at a time.
- **Long claims.** Claims now run one after another in the pass. Each is one short transaction, and a pass ends its claims at the first that finds no slot.
- **Tests that start DBOS** are many. PR-A and PR-B move only those whose loop changes, and PR-C removes the rest of the support.
