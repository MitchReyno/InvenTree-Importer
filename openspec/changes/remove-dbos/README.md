# remove-dbos

A decision record for [#1228](https://github.com/MitchReyno/InvenTree-Importer/issues/1228): does the intake server keep DBOS? **Proposed: remove it, sessions first and apply second.** Nothing here authorises the work until the owner agrees.

Read from `main` at `7e9cc12c` with DBOS 5.4.0, on 2027-01-02.

## What DBOS does today

The app commits each job in its own tables. A dispatcher copies it to DBOS, a DBOS worker picks it up, and the handler claims it in the app's tables again. Every workflow step has retries off.

| DBOS provides              | Sessions                                                                                                                                                         | Apply                                                                                                                                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recovery after a crash     | **Not used.** The worker takes its supervisor lock and interrupts running turns before DBOS launches. A turn DBOS then recovers fails with `session_not_queued`. | **Needed.** Nothing else tries a dispatch left `running` again. The state is the app's own: the new attempt reads the dispatch row and only inspects it. |
| A limit on jobs at once    | **Repeated.** The queue allows 8, and `claimSessionSlot` allows at most 8, lowered by the setting and the VM's size.                                             | **Needed.** One at a time, in order.                                                                                                                     |
| Waiting and trying again   | **Repeated.** `wakePendingSessions` finds queued sessions itself. Its one wake a minute is also what slows down a session that fails before its claim.           | **Needed.** `DBOS.sleep` resumes a pause after a restart. Trying at once after a restart would do as well.                                               |
| A bounded wait at stop     | **Repeated.** The worker waits for its turns before it stops DBOS.                                                                                               | **Repeated.** `lifecycle.settled()` waits for every attempt, with no limit.                                                                              |
| Check of the job's content | **Repeated.** The handler compares the payload with the command row.                                                                                             | **Repeated.** `checkedDispatch` does the same.                                                                                                           |

So sessions need nothing from DBOS. Apply needs a loop that takes the next dispatch, and something to try one left `running` after a crash.

## What it costs

- `deliverCommand` reads each workflow back and compares it, and `wakePendingSessions` asks after up to three workflow IDs for each session.
- A second schema, login, connection URL and up to nine connections. Backups, restores and the development wipe each handle that schema.
- [BI-033](../bi-033-provision-grants-once/design.md) plans a scheduler login kind, checks that one login owns the schema, and a restore step that hands it over. None of that is needed without DBOS.
- A failure DBOS records is invisible to the app. A dispatch whose attempt throws before its claim stays `queued` and is never tried again, and one that throws while inspected stays `running` ([#1352](https://github.com/MitchReyno/InvenTree-Importer/issues/1352)).
- DBOS's recovery assumes one runner, and nothing enforces it. A second apply runner takes over a dispatch the first is still applying ([#1916](https://github.com/MitchReyno/InvenTree-Importer/issues/1916)).

## Options

| Option                            | For                                                                          | Against                                                                                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Remove it** (recommended)       | One record of each job. No second schema or login. #1352 and #1916 get fixed | The apply loop and its restart behaviour have to be written and tested again                                                                                 |
| Keep it                           | No work and no new risk                                                      | Every cost above stays, and BI-033 builds more on it                                                                                                         |
| Remove it for sessions only       | Leaves the code that leads to InvenTree writes alone                         | The schema, login, backup steps and BI-033's work all stay                                                                                                   |
| Use more of it                    | `enqueueInTransaction` in 5.4.0 could replace the app's outbox               | The web API's login would need access to DBOS's tables. Slots, Match's holds, pauses and the supervisor lock stay in the app, so there are still two records |
| Swap it for another queue library | None that matters here                                                       | It would be another copy of the same jobs                                                                                                                    |

## Why removing it is safe enough

DBOS doesn't protect InvenTree from a double write. The request journal, the host claim and the writer's advisory lock do, and they don't change. If the new loop is wrong, a run can wait, or ask for an inspection it didn't need. The rules that stop a second send are untouched.

`attemptManualDispatch` already takes everything from the dispatch row, so the new loop calls the same function.

No batch counts as real yet, so the tables can change without carrying old rows over. That gets harder later.

## How it would work

**Sessions.** Each pass starts a turn for queued sessions in claim order, skipping those this worker is already driving, up to the free slots. A session that fails before its claim waits a minute, as it does now. Reading in claim order also settles the scan half of [#753](https://github.com/MitchReyno/InvenTree-Importer/issues/753).

**Apply.** The runner:

1. Takes an advisory lock for its deployment, and refuses to start without it. If it loses the lock, it claims nothing more.
2. Inspects any dispatch left `running`, before anything else.
3. Takes the oldest queued dispatch and tries it until it is decided, pausing 2 s to 1 min between tries.
4. Settles a dispatch that can't pass with a reason, so none waits for ever.

**Leftovers.** The outbox, the workflow columns, the scheduler login and URL, and the DBOS cases in backup, wipe and tests go last. The `processing-coordination` spec names DBOS in "Processing durable command dispatch" and needs a delta.

## Order

| PR | Work                                        | Why there                                                                             |
| -- | ------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1  | Sessions                                    | DBOS gives them nothing, so it is the safe place to prove the pattern                 |
| 2  | Apply, with the runner's lock               | The risk is here. It needs crash tests with real processes and a seeded sequence test |
| 3  | Leftovers, and the changes to BI-033's plan | Only once nothing starts DBOS                                                         |

Stopping after PR 1 leaves the "sessions only" option, which works but saves little.

## What would change the recommendation

- Work spread over several machines, or jobs with many steps that must each resume. Neither is planned.
- PR 2's crash tests finding a state the dispatch row can't describe.

## To decide

- Remove DBOS as above, or keep it?
- If it goes: should BI-033 wait for PR 3, or start with its parts that don't touch the scheduler?
- An existing database keeps its `dbos` schema after PR 3. Drop it in a migration, which needs the migration login to own it, or leave it to the operator?
