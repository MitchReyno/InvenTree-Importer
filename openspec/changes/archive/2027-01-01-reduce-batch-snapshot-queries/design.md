# Design assessment

## Context and grounding

This section describes the code before the change. `captureInTransaction` (`capture/capture.service.ts`) is the seam other modules read a batch through. It selects or locks the batch row in the caller's scope, checks its native source, then calls `snapshot()`, which reads the batch again and every capture table in turn. About 50 call sites use it. Repositories own each statement, and a service keeps its steps in a visible order ([guidelines](../../../../intake-server/CODE_GUIDELINES.md#services-and-repositories)).

The change is moderate: it touches many callers, but adds no state, schema or contract.

## Goals and constraints

See [the proposal](proposal.md). Every caller must keep its scope check, source check, lock and lock order. A snapshot must hold exactly what it holds today.

## Decisions and alternatives

### D1. A scope check of its own

`scopedBatchInTransaction` runs the first two statements alone and returns the archived flag, the source and the stream. `captureInTransaction` shares that read (`batchWithSource`), so both refuse the same batches the same way. A caller moves to it only when it uses nothing else from the snapshot.

Rejected: an option on `captureInTransaction` that leaves the snapshot out. Its result would then be optional for every caller.

Accepted: a caller that moves no longer refuses a batch whose snapshot is too large or damaged. None of them uses the contents, and every read of the batch still refuses it.

### D2. Read only what is used, rather than reuse a snapshot

Most repeats come from one place. The media input code builds the whole snapshot to check scope, then again through `mediaSnapshot`, though its caller usually holds one already. It needs only the scope check and the batch's subject IDs, so it reads those, fresh each time. Inside one `captureInTransaction` the batch row is read once rather than twice.

A media read or reservation then no longer refuses a batch because its Capture contents are damaged (`DecodeError`) or over the size limit (`capture_capacity`). It keeps every other refusal: scope, native source, an unknown subject, and the media limits. Commands and page reads that act on Capture facts still read the snapshot themselves, so they still refuse that batch. An edit cannot leave a batch over the limit, because it reads the snapshot before it commits.

Rejected: passing a snapshot on to be used again. The batch lock does not hold all of it still. The event cursor moves when a session reports progress, which takes no batch lock, so a reused snapshot could carry an old one. A cache keyed on the client has the same fault, and every capture write would have to clear it.

Deliberate second reads stay: `lockedCapture` reads after waiting for its locks, an edit reads before, after and once published, and answers compare the batch before and after.

### D3. Pipelining on the app's pools

`database()` opens its pool with `pipeline: true`, and `snapshot()` issues its statements together through `allAnswered`. PostgreSQL runs them in the order they were sent, on one connection, as it does now.

The statements go in two waves:

1. Every statement that needs only the batch ID and the stream ID, once the batch row is read. The memberships of evidence observations join this wave, because their statement does not use the observations' answer.
2. The active groups, which are read only when a group has a location assignment, after the assignments are known. This wave stays sequential inside, because other callers share it.

So a batch costs one round trip for its row, one for its contents and, with group locations, those of the second wave.

- **Consistency.** At read committed each statement takes its own snapshot, as today. The statements run closer together, so the window between them shrinks.
- **Errors.** Each statement has its own `Sync`. In a transaction, the ones after a failure fail with `25P02`. `allAnswered` reports the first failure that is not `25P02`, which is the cause. When two reads are each broken on their own, the one sent first is reported, which for a group location is no longer the group lookup. The rollback is sent after them.
- **Cancelling.** `cancelRunningStatement` cancels the statement running now. Any already sent after it still run, so it suits only callers that send one at a time. The live projection, raw output and the figure preview's deadline do, and raw output's own connection does not pipeline.
- **Closing.** A pipelining client's `end()` waits for a running statement, where a plain one drops the socket. The app depends on the drop when a peer stalls, so `PooledClient` drops the socket itself.
- **Failures outside SQL.** A reader can fail on damaged data while others still run. `allAnswered` waits for all of them before it rejects, so none uses the client after the caller has moved on.
- **Deprecated names.** `pg` warns when `client.activeQuery` is read, as its own `cancel` does. `cancelRunningStatement` gives `cancel` the fields it needs instead of the client.

Rejected: one statement returning JSON, for the type losses the proposal lists.

### D4. More connections only if needed

Before this change the API role's limit of eight was fully allocated (`src/main.ts`). It is now ten, with four for HTTP. Raising it changes the role limit, its budget checks and the deployment. After task 3, time 20 image requests at once and a page read beside them. Raise the limit only if requests still spend longer waiting for a connection than using one.

### D5. Test-only changes need a measured gain

Each is compared on the same files, in alternating runs, on a server of its own. Keep it only if the median run is faster by more than the spread between runs.

- **Clones.** `CREATE DATABASE … STRATEGY FILE_COPY` took 22 ms against 80 ms alone, but it forces a checkpoint, which can slow the files running beside it.
- **Running beside PostgreSQL.** A container sharing the test server's network avoids Docker Desktop's port forwarding. It needs Linux builds of the native packages, and suits only integration files, which start no processes. Its databases carry a marker, because the tests' cleanup judges some databases by whether their process is alive, and neither side can see the other's.

## State, authority and failure behavior

The app adds or changes no persisted state. `--beside-pg` keeps one Docker volume on the developer's machine:

| State                             | Meaning                                                            | Set by                                 | Cleared by                                                                      | Read by                                  | Invariant                                                                      |
| --------------------------------- | ------------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| `bench-intake-test-beside` volume | A copy of each checkout, with Linux packages and the package store | Each run replaces its checkout's files | A later run drops a copy unused for a week; the developer may remove the volume | The container of the one run in progress | Carries the test server's owner label; holds nothing that a run cannot rebuild |

Authority is unchanged: the scope check is the same statement with the same parameters. No lock is added, removed or reordered.

## Verification strategy

- Unit: the scope check refuses what the full read refuses and sends two statements; a media input over an unknown subject is still refused.
- Integration: an image request reads no capture contents; the locks and refusals in `capture.service.locks`; snapshots from a real database are equal with and without pipelining; a statement failing inside a pipelined snapshot reports its own error and leaves the connection usable.
- The existing suites prove unchanged behaviour. The full tiers run in CI.
- Measurements before and after go on each PR.

Core flows touched: none changes. The edits replace reads inside existing flows, and each flow's current test still exercises it.

## Migration, rollout and recovery

No migration. Later PRs build on earlier ones: #1776 uses the scope check from #1772, and #1778 groups the reads that #1776 left in `snapshot()`. Revert them newest first, or fix forward. Pipelining alone can be turned off at `database()`, and the statements then run one at a time.

## Risks and open decisions

- Timings come from a busy development machine, so they are compared within one run.
- The deployed app's own slow paths have not been profiled.
