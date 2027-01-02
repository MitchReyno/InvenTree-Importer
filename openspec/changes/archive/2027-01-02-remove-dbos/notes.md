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

## PR-B: apply

### Surprises

- **A refused resume kept its source locked.** The sequence test found it. A resume takes the source again, and a refusal before the claim left it taken with nothing to send, so no other round of the batch could be approved until someone cancelled. The plan said it should stay. It is now released when the journal is settled, as an inspection already does, and the delta says so.
- **A host claim now waits.** Two tests used another writer's host claim to make a launch fail without a child. That claim now keeps the dispatch queued (design D5), so they call the launch off instead.

### Departures

- **The writer's lock is held for each settlement, not once for the whole inspection.** It needs no third connection, and a runner that dies holding it holds it for one short transaction. A child that takes the lock between two settlements finds its own dispatch settled or keeps the rest waiting.
- **Provenance files wait for a left host claim too.** The plan named only dispatches. Without this, each round's files would end as interrupted, one by one, after a crash.
- **File requests left `sending` are ended in the same inspection.** The plan left them to the next pass. That pass still ends one whose own end wasn't recorded.

### Where each old rule went

| Rule                                                                        | Was tested in                           | Now                                                                                                   |
| --------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Waits back off, are logged once and end at the first decision               | `dispatch-wait.test.ts`                 | `dispatch-loop.test.ts`                                                                               |
| A wait survives a crash, and the dispatch is decided once                   | `dispatch-wait.dbos.functional.test.ts` | `dispatch-loop.sequence.integration.test.ts`. A restart tries at once, since the pauses are in memory |
| A stop during a wait leaves the dispatch queued, and one during apply waits | `dispatch-wait.dbos.functional.test.ts` | `runner-main.functional.test.ts`                                                                      |
| A writer that returns as the runner stops isn't claimed                     | `dispatch-wait.dbos.functional.test.ts` | `runner.service.functional.test.ts`, which already had it                                             |
| A runner exits once its work has ended                                      | `runner-lifecycle.test.ts`              | The same file. Nothing of DBOS keeps the process open now                                             |
| One pass delivers the oldest commands                                       | `runner.service.test.ts`                | `dispatch-loop.test.ts`, by the order taken                                                           |
| The scheduler gets the retained command                                     | `manual-runner.functional.test.ts`      | Gone. An attempt still checks the command against its run                                             |

### Impact check before review

- **Readers of what moved:** `dispatchManualCommands`, `dispatchWhenReady`, `durableDispatch`, `dispatchWaits`, `drainRunner` and `exitOnceStopped` have no readers left.
- **Siblings:** the session worker and the runner share one lock and fence (`workers/process-lock.service.ts`). Provenance files follow the same rules as a dispatch: taking up needs the lock, settling needs that no other runner has it, and their child checks its request.
- **Order:** nothing is claimed and no file is sent before the inspection ends. Settling cancelled dispatches doesn't wait for it, and never touches a claimed one.
- **State:** no field is added. `interrupted` gains a second reader, the pass over cancelled runs, which takes only a run's latest dispatch.
- **Left behind:** commands still write an `outbox` row that nothing reads, and the runner's configuration still names the scheduler's URL. PR-C removes both.

### Review

**Round 1**, an independent reviewer on `3ca761c46`: no way found to a second write, a stuck run or an early release. Nine findings, all introduced here and all fixed.

- The plan said a runner waits out a lost database. Its lock is in that database, so a restart ends it, and the next runner settles what it left. The documents now say so, and a process test covers it.
- A refused dispatch's row was locked before the target, against the documented order.
- `runner.md` said every settlement checks the runner's lock. The pass over cancelled runs doesn't need to, and it now says why. A few other sentences were out of date.
- A start whose own command is damaged was said to be resumable. Only a resume's is.
- A reason for waiting stayed on the page after the writer check passed while a left host claim still held the run back. Files had the same fault.
- The page offered to cancel a complete round whose check was refused.
- The kill and restart test raced a 5 s deadline under load, and could skip its last step.

The sequence test makes no provenance-file events, no stop and no lock loss that the runner notices. Fixed cases in `runner-main.functional.test.ts`, `runner-lifecycle.test.ts` and the file pass's own sequence test cover those.

**Round 2**, the same reviewer on `59a1cfef3`: eight findings closed and no new behaviour problem. The new database scenario said the next runner always settles the dispatch. The first one often does, before it exits. The scenario, the design and the test now say when each does.

**Round 3**, the same reviewer on `7dcadf500`: closed, nothing new.

### CI after round 3

The full tiers failed on tests only.

- **Files sent without being taken up.** The support that sends a round's files went straight from asking to sending. The child now refuses a request no runner has taken up, so the support takes it up first, as a pass does.
- **The writer check's order.** A test expected the writer to be read for a dispatch that doesn't exist. Only a queued dispatch asks now.
- **The `dbos` schema in a restored backup.** A recovery test expected it. Nothing makes that schema any more.

**Round 4**, the same reviewer on `dd41362cc`, the test fixes and the merge of `main`: nothing blocking. Two gaps the change had left in the tests are closed: an attempt reads a designated writer before it claims, and a child refuses files no runner has taken up.

## PR-C: the leftovers

### Surprises

- **A mock app's runner configuration is compared exactly.** `app.json` and the runner's own file must agree, the retired scheduler URL included. Both readers now accept the URL and ignore it, and the comparison is unchanged, so an app set up earlier still starts as long as neither copy is edited alone.
- **Tests of earlier migrations need the old columns.** Their databases stop before migration `0135`, so the shared job rows still fill `workflow_id`, `queue_name` and `outbox` there.
- **A lock wait was read from every database.** `runner-main.functional.test.ts` waited for any ungranted lock on the server, so another test's wait could make it kill the runner too early. It failed once beside other files, and passed twice on its own database. It now looks only at its own database's `fake_stock`.

### Decisions

- **The packaged Apply service still has no restart policy.** Starting it is what allows writes, so a person does it. It ends with its database, since its lock is there, and the deployment guide now says to start it again.
- **The `dbos` schema stays until an operator drops it.** Its owner is the scheduler's login, which the migration role may not be. The operations guide gives the commands.

### Impact check before review

- **Readers of the removed columns and table:** found by typecheck after the schema lost them, then by searching for `outbox`, `workflow_id`, `queue_name` and `scheduler`. Raw SQL in the tests and the grants was found by the search and by the tests. One grant over two lines was missed at first, and a test caught it.
- **Siblings:** every reader of a dispatch or an attempt's command now uses the command's ID. `agent_session_outbox` is another table and stays.
- **Order:** an older process fails on a database with migration `0135`, as with any migration.
- **State:** two columns and one table go, and no field is added. Existing commands keep their rows.
- **Retained files:** both configuration readers and all three `app.json` versions are tested with the URL present.
- **Mutations:** refusing the URL, accepting a `/1` archive and keeping `workflow_id` each fail a test.

### Where each old rule went

| Rule                                                                                      | Was tested in                                                 | Now                                                                     |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A killed child's unknown create isn't sent again, and a confirmed one survives            | `executor-dbos.functional.test.ts`                            | `supervisor.host-claim.functional.test.ts`, unchanged                   |
| A held host claim refuses a second child, whatever ended the connection or the supervisor | `executor-dbos.functional.test.ts`                            | `supervisor.host-claim.functional.test.ts`, unchanged                   |
| A create whose commit is never acknowledged isn't sent, and is unknown                    | `executor-dbos.integration.test.ts`                           | `executor.integration.test.ts`                                          |
| An approval whose commit is never acknowledged adopts the original run                    | `executor-dbos.integration.test.ts`                           | `approve-preparation.service.integration.test.ts`, which already had it |
| A command is delivered once, with its full payload and version                            | `delivery.service` tests, `executor-dbos.integration.test.ts` | Gone. An attempt still checks the command against its run               |
| A recovery's workflow is named for its dispatch                                           | `recovery-command.test.ts`                                    | Gone, with the workflow ID                                              |
| Migration `0134` settles the dispatches DBOS took                                         | `dispatches-dbos-took-migration.integration.test.ts`          | Gone. Its statements can't run again after `0135`, and it can't change  |

### Review

**Round 1**, an independent reviewer on `88cdaf266`: the code, migration and grants are sound. Two blocking findings, both introduced here and fixed.

- `executor-dbos.functional.test.ts` was deleted for its name. It uses nothing of DBOS, and it alone, among the suites run, failed when a supervisor was made to steal a held claim. It is back under its subject's name, with the lost acknowledgement case.
- BI-033 still counted eight role kinds.

Three small corrections to guides and notes went with them.

**Round 2**, the same reviewer on `7452fd1bf`: closed, nothing blocking. Every other deleted test file was compared with the table above. Two wording nits in these notes are corrected.

### CI after round 2

The full tiers failed on one test. `effects-fixture.integration.test.ts` counted the four logins a fixture makes, and the scheduler's has gone.

## PR-Z: sync and archive

The overlap check warned about five active changes that share a spec with this one. Only BI-068 changes a requirement this one does, the lot group one. Its copy has this change's correction, so syncing it later keeps both.

The plan missed six requirements, and each has a delta added here. The second review round searched all 40 main specs for the rest.

- "Exact approval command" in approval-preparation still said an approval commits an outbox row.
- "Apply single physical writer" in apply-execution still said a held host claim refuses a dispatched check. Since PR-B it waits. The review of this PR found it, and that the purpose of processing-coordination still named command dispatch.
- Three in processing-agent-sessions. Since PR-A, a queued session that can't start doesn't keep lots from being sealed or later sessions from starting, and the worker's step is called start, not dispatch. BI-068's copy of the lot group requirement has the same correction.
- "Provider web process never launches inference" in provider-runtime said a worker claims the command. It claims the queued work.

"Sessions that can't start hold nothing back" now also says that a turn put back twice running waits up to a minute.

## Open items

None left by this change. #607 was there before it: a host claim left by a crash is still cleared by hand, and queued runs now wait for that instead of failing.
