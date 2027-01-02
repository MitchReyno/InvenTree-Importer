# remove-dbos

A decision record for [#1228](https://github.com/MitchReyno/InvenTree-Importer/issues/1228): does the intake server keep DBOS? **No. Remove it, sessions first and apply second.** The owner agreed on 2027-01-02. The full plan comes next, and is reviewed before any code changes.

Read from `main` at `7e9cc12c` with DBOS 5.4.0, on 2027-01-02.

## What DBOS does today

The app commits each job in its own tables. A dispatcher copies it to DBOS, a DBOS worker picks it up, and the handler claims it in the app's tables again. Every workflow step has retries off.

| DBOS provides                   | Sessions                                                                                                                                                                                                                                         | Apply                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recovery after a crash          | **Not needed.** The worker takes its supervisor lock and interrupts running turns before DBOS launches, so a recovered turn usually fails with `session_not_queued`. One still waiting for a slot runs, and the wake scan would start it anyway. | **Needed.** Nothing else tries a dispatch left `running` again. The state is the app's own: the new attempt reads the dispatch row and only inspects it. |
| A limit on jobs at once         | **Repeated.** The queue allows 8, and `claimSessionSlot` allows at most 8, lowered by the setting and the VM's size.                                                                                                                             | **Needed.** One at a time, in order, for each runner.                                                                                                    |
| Waiting and trying again        | **Repeated.** `wakePendingSessions` finds queued sessions itself. Its one wake a minute is also what slows down a session whose turn ends without a claim.                                                                                       | **Needed.** `DBOS.sleep` resumes a pause after a restart. Trying at once after a restart would do as well.                                               |
| Keeping work to its own version | **Needed for first turns.** DBOS and the dispatcher hold back a command from an older handler.                                                                                                                                                   | **Repeated.** Loading the run refuses another build.                                                                                                     |
| Catching a job that throws      | **Needed.** DBOS records the error, and the worker carries on.                                                                                                                                                                                   | **Needed.** The same.                                                                                                                                    |
| A bounded wait at stop          | **Repeated.** The worker waits for its turns before it stops DBOS.                                                                                                                                                                               | **Repeated.** `lifecycle.settled()` waits for every attempt, with no limit.                                                                              |
| Check of the job's content      | **Repeated.** The handler compares the payload with the command row.                                                                                                                                                                             | **Repeated.** `checkedDispatch` does the same.                                                                                                           |

Sessions would need a version check and an error handler. Apply would also need a loop that takes the next dispatch, and something to try one left `running` after a crash.

## What it costs

- `deliverCommand` reads each workflow back and compares it, and `wakePendingSessions` asks after up to three workflow IDs for each session.
- A second schema, login, connection URL and up to nine connections. Backup and restore check that both URLs name one database, and the development wipe handles the schema.
- [BI-033](../bi-033-provision-grants-once/design.md) plans a scheduler login kind, checks that one login owns the schema, and a restore step that hands it over. None of that is needed without DBOS.
- A failure DBOS records is invisible to the app. A dispatch whose attempt throws before its claim stays `queued` and is never tried again. Unless it can be cancelled, it also holds back every provenance file for that deployment and target.

Two defects sit beside DBOS and **could be fixed without removing it**: a dispatch that stays `running` after a failed inspection ([#1352](https://github.com/MitchReyno/InvenTree-Importer/issues/1352)), and a second runner that takes over a dispatch the first is still applying ([#1916](https://github.com/MitchReyno/InvenTree-Importer/issues/1916)).

## Options

| Option                                 | For                                                                     | Against                                                                                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Remove it** (recommended)            | One record of each job. No second schema or login, and a smaller BI-033 | The apply loop and its restart behaviour have to be written and tested again. Five specs change                                                                             |
| Keep it, and fix the two defects       | A small change. Apply's tested restart path stays                       | The second record, schema, login and BI-033's extra work all stay                                                                                                           |
| Remove it for sessions only            | Leaves the code that leads to InvenTree writes alone                    | The schema, login, backup checks and BI-033's work all stay                                                                                                                 |
| Use more of it                         | `enqueueInTransaction` in 5.4.0 could replace the app's outbox          | Every login that commits a command would need access to DBOS's tables. Slots, Match's holds, pauses and the supervisor lock stay in the app, so there are still two records |
| Swap it for pg-boss or graphile-worker | Maintained, and both can add a job in the app's own transaction         | Each keeps jobs in its own schema, so the second record and BI-033's work stay. See below                                                                                   |

Keeping it with the two fixes is the real alternative. Removal wins on the second record and on BI-033, and it costs more now.

## Packages

Checked on 2027-01-02. None is worth adding, because the new code is small and most of the work is proving restarts.

- **[pg-boss](https://pgboss.io/) 12.44.1 and [graphile-worker](https://worker.graphile.org/docs) 0.18.1** (both MIT). Their docs show no way to run jobs from an existing table. By default a killed worker's job counts as stale after 15 minutes in pg-boss, and after 4 hours in graphile-worker.
- **p-queue, p-limit, cockatiel and advisory-lock.** The app already has what they offer: slots in the database, `retryDelayMs`, and a lock held on its own connection.

Reuse instead: `lockAgentSupervisor` as the model for the runner's lock, `drivingTurns`, `runnerLifecycle`, `runWorkerPasses`, and `fast-check` through the test kit.

## The risk

DBOS takes no part in stopping a double write. The request journal, the host claim and the writer's advisory lock do, and they don't change.

If the new apply loop is wrong, a run can wait, stop part way, or ask for an inspection it didn't need. Inspecting a run that is still going can release its source, and its next step is then refused. The run can be recovered, and nothing is sent twice.

No batch counts as real yet, so the tables can change without carrying old rows over. That gets harder later.

## How it would work

**Sessions.** Each pass starts a turn for queued sessions, skipping those this worker is already driving, up to the free slots.

- It reads in claim order, and only the profiles this worker runs. That settles the scan half of [#753](https://github.com/MitchReyno/InvenTree-Importer/issues/753). A first turn also needs this worker's handler version, and still goes through `executeSessionCommand`'s checks. Later turns don't, as now.
- A session whose turn ends without a claim, for any reason, isn't tried again for up to a minute, and doesn't count against the free slots meanwhile. Otherwise sessions that can't start would keep later ones out.
- A turn that throws is caught and logged, and the worker carries on.

**Apply.** The runner:

1. Takes an advisory lock for its deployment, and refuses to start without it. If it loses the lock, it claims nothing more and stops its apply child.
2. Inspects any dispatch left `running`, holding the deployment's writer lock while it does, so no apply child is still sending. It can't wait on the host claim, which outlives a crash on purpose.
3. Takes the oldest queued dispatch and tries it until it is decided, pausing 2 s to 1 min between tries. Settling cancelled dispatches and sending provenance files carry on beside this, as now.
4. Settles a dispatch whose attempt throws for good: a queued one as `finished` with a reason, and a `running` one as `interrupted` unless its journal says the run is over. `attemptManualDispatch` has to change for this, because its writer check throws before it reads the dispatch.

**Leftovers.** The outbox, the workflow columns, the scheduler login and URL, and the DBOS cases in backup, wipe and tests go last.

**Specs.** `processing-coordination` and `apply-execution` name DBOS's delivery and recovery. `operations-backup-restore` and `provider-runtime` name the scheduler's URL or database. `processing-agent-sessions` needs a wording change.

## Order

| PR | Work                                        | Why there                                                                                                       |
| -- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 1  | Sessions                                    | DBOS gives them least, so it is the safer place to prove the pattern                                            |
| 2  | Apply, with the runner's lock               | The risk is here. It needs crash tests with real processes and a seeded sequence test                           |
| 3  | Leftovers, and the changes to BI-033's plan | Only once nothing starts DBOS. It changes the archive format, so it has to say what happens to existing backups |

Stopping after PR 1 leaves the "sessions only" option, which works but saves little.

## What would change the recommendation

- Work spread over several machines, or jobs with many steps that must each resume. Neither is planned.
- PR 2's crash tests finding a state the dispatch row can't describe.

## Decided

- Remove DBOS, and add no package in its place.
- BI-033 doesn't wait. Its scheduler login, ownership check and restore step are held, and PR 3 takes them out of its plan.
- Backups made before PR 3 need not stay restorable, because no batch counts as real yet.

## Left for the plan

- An existing database keeps its `dbos` schema after PR 3. Drop it in a migration, which needs the migration login to own it, or leave it to the operator?
