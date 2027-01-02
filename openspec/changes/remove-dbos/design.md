# Design assessment

## Context and grounding

Two loops replace two DBOS queues. The [proposal](proposal.md) has the evidence. Complexity is moderate: the code is small, and the risk is in what happens when a runner dies, loses its database or meets a second runner.

## Goals and constraints

- A job has one record, and every decision about it is made under that record's lock.
- Nothing about a double write changes: the journal, the host claim and the writer lock stay as they are.
- Each PR leaves `main` working. Between PR-A and PR-B only apply uses DBOS.

## Decisions and alternatives

### D1. A pass claims in order, then drives the turns beside it

Each pass reads up to 50 queued sessions in claim order and claims them one after another. A claimed turn is then driven in the background, as now.

- The turn is tracked (`drivingTurns`) from before its claim, so a held-slot recheck never sees a claimed slot with no turn. A session this worker is already driving is skipped.
- A claim that finds no free slot ends the pass's claims, because every session behind it would find none. The next pass tries again, so a freed slot is taken within about half a second, and the 30 s wait for a slot goes.
- Both reads, the scan and the slot order, take `claimOrder()` and only the profiles this worker runs. That fixes #753.

Rejected: starting every candidate at once, as DBOS did. Up to eight would each wait for a slot, and sessions that can't start would take those places.

### D2. A session that can't start waits a minute

A claim that ends in any way other than a started turn or "no free slot" puts that attempt aside for a minute, in memory. This keeps today's pace for a paused, held or failing session, and stops one from filling every pass. A restart forgets it, which costs one extra try.

A turn or claim that throws is caught and logged as one failure run for its attempt. The worker carries on.

### D3. First turns keep their version check

A session whose turn count is 0 starts only if its command names this worker's handler version, and its stored command passes the checks `executeSessionCommand` makes now: scope, attempt and payload digest. Later turns have no version check, as now.

### D4. One runner for a deployment

The runner takes a session advisory lock named for its deployment, on a connection it keeps for that alone, before it does anything else. It refuses to start with `apply_runner_already_running`.

If that connection is lost, the runner claims nothing more, tells its apply child to stop, waits for it to end and exits with an error. Its supervisor or the operator starts it again, as happens for the session worker.

Rejected: using the writer's lock for this. Apply's child holds that one, and holding it in the runner would block the child.

### D5. Inspect what was left running, holding the writer's lock

At start, if any dispatch of the deployment is `running`, the runner takes the writer's advisory lock on its own connection, trying again until it is free. It inspects each of them in order, then gives the lock back. Only then does it take new work.

- An apply child that outlived its runner holds that lock until it stops, and it stops at its next step once its parent is gone. So nothing is inspected while it can still send.
- A child forked but not yet connected finds the lock taken, or finds its parent gone. Either way it sends nothing.
- It can't wait on the host claim, which outlives a crash on purpose (#607).

An inspection that fails because the database is lost is tried again. Until every one is settled, no new dispatch starts.

### D6. One dispatch at a time, in order

The loop takes the oldest queued dispatch and tries it until it is decided, pausing 2 s to 1 min between tries (`retryDelayMs`). A waiting dispatch holds back those behind it, as now, because they need the same writer. Settling cancelled dispatches and sending provenance files run beside it, as now. A dispatch cancelled while it waits is settled by that pass, and the loop moves on at its next try.

The pauses are in memory. A restart tries at once.

### D7. A dispatch that can't run is settled

An attempt that throws settles its dispatch:

| The dispatch was | It becomes                                                       | Code                                        |
| ---------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| `queued`         | `finished`, with nothing sent                                    | `dispatch_refused`                          |
| `running`        | `interrupted`, or `finished` if its journal says the run is over | `original_run_inspection_required`, or none |

The error is logged. If settling fails too, the loop pauses and tries again.

One refusal is about the runner and not the dispatch: a profile that doesn't match its deployment (`apply_runner_profile_refused`). It stops the runner and leaves the dispatch queued for one with the right configuration. A `running` dispatch is inspected before the writer check, so this can't strand it.

Rejected: trying an unknown failure for ever. It would hold back every later dispatch with nothing on screen to explain it.

### D8. What goes last

- `outbox`, and `workflow_id` and `queue_name` on `command`. Readers use the command's ID. `handler_version` stays.
- The scheduler login, its URLs and its connection budget.
- The archive's `scheduler` field. The format becomes `bench-intake-archive/2`, and `/1` is refused, since no batch counts as real yet.
- The `dbos` schema stays in an existing database. Its owner is the scheduler login, so a migration may not be allowed to drop it. The operations guide gives the command.
- A retained runner config keeps its `schedulerDatabaseUrl`. The reader ignores that one key, so a live app, whose record of what it wrote can't be replaced, still starts.

## State, authority and failure behavior

No persisted field is added. These change:

| State                                  | Meaning                     | Set by                             | Cleared by                | Read by                | Invariant                                                                               |
| -------------------------------------- | --------------------------- | ---------------------------------- | ------------------------- | ---------------------- | --------------------------------------------------------------------------------------- |
| `agent_session.session_state = queued` | A turn is owed              | Start, resume, requeue (unchanged) | The claim                 | The pass               | The only record that a turn is owed                                                     |
| Attempts set aside (memory)            | Can't start yet             | A claim that didn't start          | One minute, or a restart  | The pass               | Never stops a session for good                                                          |
| `manual_dispatch.state`                | The dispatch's progress     | Start, the claim, settling         | Never                     | The loop, the run view | `running` only while this runner's attempt has it, or until the next runner inspects it |
| `manual_dispatch.safe_code`            | Why it waits or ended       | The attempt, D7                    | The claim                 | The run view           | Every `finished` dispatch that sent nothing has one                                     |
| Runner lock                            | One runner for a deployment | Start                              | Exit or a lost connection | The next runner        | Held for as long as the runner can claim                                                |

What each failure leads to:

| Failure                                      | Result                                                            |
| -------------------------------------------- | ----------------------------------------------------------------- |
| The worker dies in a turn                    | As now: the next one confirms the slot and interrupts the session |
| The worker dies between a claim and its turn | The same, since the claim recorded the turn                       |
| The runner dies before a claim               | The dispatch is still queued                                      |
| The runner dies after a claim                | The next one inspects it once the writer lock is free (D5)        |
| The runner loses its lock                    | D4                                                                |
| The intake database is lost as apply ends    | The attempt waits and then inspects, as now                       |
| A second runner starts                       | It refuses                                                        |
| The app stops between a commit and a start   | Nothing to repair, since the commit is the record                 |

## Verification strategy

- **Sessions:** a seeded sequence test of passes against a real database. It mixes queuing, pausing, cancelling, holding, slot changes, failures, a worker restart and events between two claims of a pass. It checks that no session runs twice at once, slots are never exceeded, order is kept, and every session that may run does within a bounded number of passes.
- **Apply:** a seeded sequence test of the loop with the same kind of events, including a kill at each point of an attempt. It checks that apply is launched at most once for a dispatch, none stays `running` or queued for ever, and the source is released only when nothing can still send.
- **Processes:** the real runner, killed while apply runs and started again; a second runner; a runner whose lock connection is ended during apply; a stop during a wait and during apply. The real worker, killed with queued and running sessions.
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

PR-A and PR-B have no migration. Work queued before either is found in the app's own rows. DBOS rows left behind are never read again.

Both PRs need the old process stopped before the new one starts, as an update already does. An old runner doesn't take the new lock, so a deployment must not run one of each.

PR-C's migration drops what nothing reads. Going back past it isn't supported.

## Risks and open decisions

- **An apply child that never stops** keeps the writer lock, so the next runner waits before it inspects. It logs that it is waiting. Today the run would be inspected while the child may still send.
- **Long claims.** Claims now run one after another in the pass. Each is one short transaction, and a pass ends its claims at the first that finds no slot.
- **Tests that start DBOS** are many. PR-A and PR-B move only those whose loop changes, and PR-C removes the rest of the support.
