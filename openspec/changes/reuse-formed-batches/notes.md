# Notes

## 2026-12-18

A resumed lead reads `synthetic-lead.json` from its session directory, which is not in the database. The seal keeps that file and each clone starts with a copy. Without it, the legacy regroup case leaves the research attempt `queued`.

The sealed database is renamed and left with no sessions. Each copy creates its own roles. Sharing the source's roles would put several live copies on a role whose connection limit is 5, and one continuation case holds several copies. The source's roles stay until the sealed database is dropped. `DROP OWNED` on them removes objects the lead created, and the copies then resume a lead that does not regroup.

The protected-host peer wait and the no-receipt reap budget are task 2. Splitting `lot-groups` and `stage-briefs` is task 3, and duration-balanced shards are task 4. A split does not remove the repeated lead. The clone does that. The 64-version preparation, the large question-figure previews and the 16 fresh-batch-start orders stay as they are.

## 2026-12-18T18:41+11:00

Review of `8851ebaea` left four items below the bar. Task 2's PR fixes them.

Vitest runs global teardown before it stops workers, then stops a fork with SIGTERM, so `beforeExit` never drops that worker's sealed databases. The worker registers the drop on Vitest's stop hook, which runs while the process is still alive. Global teardown still drops a sealed database whose pid is already gone.

A seal that fails after the lead returns closes the tool server and removes the state directory before disposing the fixture. Opening a clone registers that cleanup before the checkpoint or the server, so a failure does not wait until a later process to drop the attempt.

The `DROP ROLE` comment no longer says the role goes when the copy does. The reuse test checks that the two copies use different api and runner roles.

A short `toolWorkerPeerWaitMs` left the malformed protected-host case at 46s. The guest already has the connection; aborting the turn starts the 45s removal proof, which ignores the turn signal. The case now calls `endProofWaits()`, the same end a bridge close uses, and that case took 1.1s. The 45s bound stays. The no-receipt worker sets `INTAKE_TEST_REAP_CHECK_MS` to 6000 and that case took 27s, down from 39s. Unset, `STARTUP_REAP_CHECK_MS` stays 45s. The 12s shutdown delay, the late-proof case and `FAST_CLOCK_SPEED` stay as they are.
