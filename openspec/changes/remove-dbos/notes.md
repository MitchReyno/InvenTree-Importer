# Notes: remove-dbos

## Plan review

One independent reviewer read each commit against the source and ran no tests. A finding blocked if building the plan would lose work, write twice, strand a run or drop a rule unsaid.

- **Round 1** (`ece0c191`): four blocking findings. A session that can't start held back the rest (D1, D2). Losing the runner's lock wasn't fenced (D4, D5). A refused start left the operator no way out (D7). The coordination delta lost rules without saying so. Seven smaller findings were taken too.
- **Round 2** (`1ebdd217`): two blocking findings in D7. The page had no way to cancel a refused run, and the migration missed some stuck dispatches. Four smaller findings were taken.
- **Round 3** (`0477cda2`): clean. One suggestion taken: an interrupted run can be cancelled whatever interrupted it, and an older cancellation never ends a later resume.

## Impact check before review

Documents only. Each round's fixes were checked against the deltas, the state table, the event table and the tasks of the PR that builds them.

## PR-A: sessions

### Surprises

- **A turn put back before it ran.** The plan set aside only claims that failed. A turn that finds every VM connection busy is claimed, then put back with its old turn count, so the new loop would have claimed it again every half second and published an event each time. The pass now tries it once more at once, then waits a minute (design D2).
- **A locked row.** A brief database failure ends the pass, so one session whose own row stays locked would have held back every other. Failing so twice running sets it aside (design D2).
- **A test that proved less than it said.** "A resumed lead session starts ahead of older queued per-lot sessions" never queued its lead, because the lead had nothing to answer. It now sends a message first.

### Departures

- **The sequence test uses an in-memory queue, not a database.** Hundreds of sequences against PostgreSQL would take minutes. The queue follows the real claim's order of checks, and one database test runs the real steps through a pass.

### Where each old rule went

| Rule                                                                  | Was tested in                                                              | Now                                                                                               |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A command runs only as it was retained                                | `session-execution.service.test.ts`                                        | The same file, for a first turn. The workflow name and queue checks went with DBOS                |
| One wake a minute, and a live workflow is left alone                  | `session-execution.service.test.ts`                                        | `session-starts.service.test.ts`: set aside for a minute, and no second turn while one runs       |
| A session waits up to 30 s for a slot                                 | `turn-claim.service.test.ts`, `turn-capacity.integration.test.ts`          | Gone. The next pass tries again                                                                   |
| Older sessions go first, leads before lots                            | `slots.service.test.ts` and its integration test                           | `session-starts.repository.integration.test.ts` and the slots integration test, by the order read |
| Held work keeps no place in the queue                                 | `slots.service.integration.test.ts`, `lot-groups-more.integration.test.ts` | The same files, by what is read and what is counted as waiting                                    |
| A lot group is one command in a pass                                  | `attempt-state.repository.integration.test.ts`                             | `session-starts.repository.integration.test.ts`                                                   |
| A worker refuses a bad scheduler database before it recovers sessions | `shared-vm-policy.functional.test.ts`                                      | The same file, for its own database                                                               |

### Impact check before review

- **Readers of what moved:** `queuedAhead`, `wakeCandidates`, `waitForClaim`, `executeSessionCommand` and `dispatchProcessingCommands` have no readers left. The version check is its own query, which Records never makes, because Records reads no session table.
- **Siblings:** the scan and the count of waiting sessions share one set of rules (`startable`).
- **Order:** a pass wakes idle sessions and then starts queued ones, so an answer is read within one pass. Instructions are relayed before both.
- **State:** the three maps in `sessionStarts` are in the design's table or explained beside it. Each entry ends by time, by a claim or with the process.
- **Left behind:** session commands still write an `outbox` row that nothing reads, and setup still makes the scheduler login. PR-C removes both.

### Review

**Round 1**, an independent reviewer on `3f6fc6ce8`: nothing blocking, seven minor findings, all introduced here and all fixed.

- The sequence test missed a reversed claim order and a second turn for a session still cleaning up. It now checks both, models a restart, archived sessions and withdrawn resumes, and catches both mutations.
- The plan said that test used a database. Corrected, with a database test added.
- A locked session held the others back for two passes, not one. Now one.
- A note landing as a turn started delayed it by up to a minute. It is now tried again at once.
- A session put back stopped counting as waiting for a slot, so lots were claimed early. It counts again.
- Two comments still named the wake sweep's scan.

It also found one pre-existing problem, [#1941](https://github.com/MitchReyno/InvenTree-Importer/issues/1941): a queued session that no worker can start still reads as about to start.

**Round 2**, the same reviewer on `f864081b0`: every finding closed and no new behaviour problem. One guide sentence and one test comment still described the old wait, and are corrected.

### CI after round 2

- **Records read a session table.** The version check had joined `agent_session` into the jobs query that Records shares, which `agent-hints` forbids. It is now a query of its own.
- **Two turns started together.** Until a guest reports the VM's memory it holds one turn. `concurrent-relay-turns` had relied on the claim's old wait for the second turn to start. It now tries again, as the worker's passes do.
- **The fixture's logins.** A test counted four, one of them the scheduler's. There are three.

**Round 3**, the same reviewer on `3f7fcc64a`: nothing blocking. Two of the three reads that show the version blocker had no test, and a caller could forget it silently. The argument is now required and both reads are tested. Two smoke-test comments still described the old wait.
