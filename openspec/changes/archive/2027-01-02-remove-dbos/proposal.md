# Change proposal

## Problem and intended outcome

The intake server keeps every session turn and apply dispatch in its own tables and hands a copy to DBOS. It then compares the two, and DBOS needs its own schema, login and connections. The [decision record](README.md) weighs the options. The owner decided on 2027-01-02 to remove DBOS.

The outcome is one record of each job. The session worker starts turns from the session rows, and the apply runner takes dispatches from the dispatch rows. An operator sees two changes: a dispatch that can't run reads "Needs checking" instead of staying queued for ever, and a session from an older version says so.

## Change identity and linked items

- Canonical change name: `remove-dbos`.
- Issues: #1228 (this change), #753 (fixed by PR-A), #1352 and #1916 (fixed by PR-B).
- Related changes: [`bi-033-provision-grants-once`](../../bi-033-provision-grants-once/proposal.md) holds its scheduler parts until PR-C takes them, and its `outbox` grants, out of its plan. `bi-028-push-agent-activity-live` and `bi-081-split-processing-workspace-batch-and-app` don't touch these files.

## Current behavior and evidence

The [decision record](README.md#what-dbos-does-today) lists what DBOS provides and where the app repeats it, read from `main` at `7e9cc12c`. Also relevant to the plan:

- `claimTurn` decides every start under the session, batch and slot locks. `runSessionTurn` waits up to 30 s for a slot, because a DBOS queue place is scarce.
- `selectWakeCandidates` and `selectQueuedAhead` ignore the worker's profile, which is #753. `processing_attempt.profile_id` holds it.
- `attemptManualDispatch` reads everything from the dispatch row. Its writer check throws before it reads that row, which is #1352.
- The runner's config has an exact list of keys, and retained `pnpm dev` and live apps keep a `schedulerDatabaseUrl` in it.

## Scope and non-goals

In scope: the two loops, the runner's lock, then everything that exists only for DBOS: the outbox, two command columns, the scheduler login and URLs, the archive's scheduler field, test support and tooling rules.

Non-goals:

- No change to the request journal, the host claim, the writer lock or what apply sends.
- No change to when a session may run, its slots or its settlement.
- No new package. The [record](README.md#packages) compares them.
- \#607, a gate left partial by a crash, stays as it is.

Rows and files:

- No rows need removing first. Queued sessions and dispatches carry on from the app's tables, except dispatches that DBOS had taken and not finished, which PR-B marks as needing a check (design D7).
- An existing database keeps its `dbos` schema, which nothing reads. The operations guide says how to drop it.
- Backups made before PR-C can't be restored after it.

## Reuse and dependency assessment

Packages are compared in the [decision record](README.md#packages), with versions and sources. The change reuses `lockAgentSupervisor` as the pattern for the runner's lock, `drivingTurns`, `runWorkerPasses`, `runnerLifecycle`, `retryDelayMs` and the test kit's seeded sequences.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-coordination`: how a queued session starts.
- `processing-agent-sessions`: the order of shutdown.
- `approval-preparation`: what an approval commits.
- `apply-execution`: what starts apply, one runner for a deployment, and a dispatch that can't run.
- `operations-backup-restore`: no scheduler settings, and a new archive format.
- `provider-runtime`: the worker's URLs.

## Impact and dependencies

- Database: PR-B's migration settles stuck dispatches, and PR-C's drops `outbox` and two columns of `command`.
- Configuration: `INTAKE_AGENT_SCHEDULER_DATABASE_URL` and `INTAKE_OP_SCHEDULER_DATABASE_URL` go in PR-C. One left set does nothing.
- The browser contract doesn't change.

## Open decisions and assumptions

None. The record's last question is settled in design D8: the migration leaves the `dbos` schema alone.
