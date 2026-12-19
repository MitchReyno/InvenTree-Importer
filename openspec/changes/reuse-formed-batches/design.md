# Design assessment

## Context and grounding

`formedBatch` is the shared setup for the long processing and continuation files. `isolatedDatabase` shows the clone: `CREATE DATABASE ... TEMPLATE` while the source has no other session. A `processingFixture` then creates its own roles and grants them. That grant step is what a clone needs too, because a copied grant names the source's roles, and those roles' connection limits are a handful of sessions (`PROCESSING_CONNECTION_LIMIT` is 5). One continuation case holds several copies at once, so the copies cannot share a role.

This is test support. No new production boundary.

## Goals and constraints

See `proposal.md`. A reused batch is the database the lead left, including its ids. An edit on one copy stays there. The source has no sessions, so PostgreSQL can copy it. Calls that change the lead, or that keep bytes outside the database, do not use the copy.

## Decisions and alternatives

### Seal, then clone

The first call with a given option key runs the lead on a private database, keeps the lead's `synthetic-lead.json`, disconnects, and renames the database to `intake_formed_<pid>_<id>`. Each clone starts with a copy of that checkpoint. Without it a later turn treats the lead as new and does not extend the lots the seal formed. Its roles stay: dropping them would revoke the grants in the sealed database, and `DROP OWNED` would remove objects the lead created. The call then clones that database for the test. A later call clones it again and does not run the lead. Each clone creates and grants its own roles, as `processingFixture` already does, and drops those roles with the clone. The sealed database's roles are dropped with it, once no copy still grants them.

Rejected: handing the test the sealed database and dumping it for later. The test writes, so the dump would have to happen before the return, and a later clone would still need new grants. The template copy is the same shape `isolatedDatabase` already uses.

Rejected: raising the shared role's connection limit. Several copies in one case would then share one limit, and a parallel file could open more sessions than the test server allows.

### What is part of the key

The key is stage inputs, identify, the note, the profile and the lots per session. `images`, a given store, a given fixture and the three lead hooks are not reused. Image bytes are files. A hook runs before the lead returns, so the sealed database would not be the one the hook saw.

Copies share the source's media store id. `isolatedDatabase` regenerates that id because two empty clones must not share a blob directory. This path does not write blobs. Regenerating it would also change `agent_credential_owner`, which is the actor id the sealed rows name.

### Two waits that outlive the refusal

The malformed protected-host case ends the coordinator's removal-proof wait. The guest throws `invalid_turn` as soon as it reads the command, and the test then aborts the turn. That abort starts the 45s proof, which does not follow the turn signal. `endProofWaits()` is the end a bridge close already uses, so the case returns once the refusal is known. The 45s bound stays. A short `toolWorkerPeerWaitMs` left the case at 46s: the connection is already open by then.

The no-receipt stale-slot case sets `reapCheckMs` through an env the worker reads. Unset, `STARTUP_REAP_CHECK_MS` stays 45s. The 12s delay that outlasts DBOS shutdown, the late-proof case that asserts the 30s bound, and `FAST_CLOCK_SPEED` stay as they are.

### Split the wide files, then balance the shards

`lot-groups` and `stage-briefs` are many short cases. One file occupies one worker for the whole file, and a functional shard runs two files at a time. Two or three files let the second worker take half. The clone is what drops the total work. The split is what drops the wall clock.

Vitest assigns a shard by splitting the sorted file list by count. After the split, assign by duration so one remaining long file does not set the shard. Until those files are split, balancing cannot get under a single file that takes about five minutes.

## State, authority and failure behavior

The sealed database is process-local. Its name includes the pid. The description (actor, channel secret, profile, route) stays in the process that built it. A clone's roles are new and are granted on that clone only.

The process drops sealed databases it no longer has when it builds another. When the test runner stops the worker, that worker drops its own, without the sweep lock, so two workers stopping together each drop their own. Vitest stops a fork with SIGTERM after the worker's stop hook, and `beforeExit` does not run. The run's global teardown drops a sealed database whose pid is already gone, and so does a later process, unless another session has it open. The 72-hour sweep does not touch `intake_formed_*`. A killed process can leave one until a later process notices the pid is gone.

A failed seal closes the tool server, removes the state directory and disposes the database it was building. Opening a clone registers that cleanup before the checkpoint is written or the server starts, so a failure there drops the attempt when the test ends. The formed batches in one test share that cleanup, so one failure still releases the others. The sealed database is left for a later call.

No production authority changes. The channel secret and actor id are the synthetic fixture's, copied so the sealed rows and the clone's config name the same actor.

## Verification strategy

`tests/processing/formed-batch-reuse.integration.test.ts` forms a batch, edits a note, forms another with the same note, and checks that the second has the same batch and lead ids, a different database, the original note, and an HTTP read of the batch.

Then the files that repeat this setup: `session-continuation-groups.integration.test.ts`, `lot-groups.functional.test.ts` and `stage-briefs.integration.test.ts`. The protected-host case and the no-receipt stale-slot case cover the two waits. The split keeps the same cases, and the shard check still sees every file. The full PostgreSQL and functional tiers stay in CI.

Core flows touched: None. The change is test setup. The cases that call `formedBatch` still assert the same product behavior.

## Migration, rollout and recovery

No migration and no deployed process. A sealed database is test data. Dropping it drops nothing a later production run reads.

## Risks and open decisions

A killed test process can leave `intake_formed_*` and, if it dies during the seal, the roles of that attempt. The next process drops a sealed database whose pid is gone. Roles from a kill in the middle of the seal are the same leftover the sweep already leaves.
