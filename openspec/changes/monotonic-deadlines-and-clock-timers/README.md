# monotonic-deadlines-and-clock-timers

Put intake-server deadlines on the monotonic clock and their timers on the injected clock. Placeholder only, no proposal or implementation planned yet.

Deferred from [`inject-the-clock`](../inject-the-clock/) (BI-055) by Mitch on 2026-12-14, after two review rounds of that plan found that each deadline has its own readers and semantics. That change injects every time read and leaves each on the clock it uses; this one changes which clock a deadline uses, one budget at a time. It owns #481 (`AgentChild.close()` times its reap on the wall clock).

## What the review rounds found

Carry these into the plan. Each is a way a mechanical wall-to-monotonic conversion goes wrong.

- **A reading with two consumers.** `header/connection.ts` uses one wall reading to stamp `observed_at`, to mark a future-dated observation stale and to force a new probe. Its test requires a reachable status to go stale after a backward clock step. Split the reading; keep the invalidation on wall time.
- **A wall expiry that is also a gate.** `provider-status-channel.ts`'s `notifyBefore` uses the wall expiry to bound the wait for a connection and to decide whether to send at all. It serves the credential request and reply and the status reply. Separate the monotonic wait from the final wall-expiry gate, and keep admission and the credential replay fence on wall time.
- **A time that outlives the process stays on wall time:** the channels' `expires_at`, the Codex login's `expires` kept in its completion record and compared after a restart, the wake sweep's minute bucket in a DBOS workflow id, and the credential process's start marker.
- **Integer-only interfaces.** `performance.now()` is fractional. The Match transport's timeout, the guest's `within_ms` on status and catalogue requests and the raw-output `cutoff_ms` require whole milliseconds.
- **Samples that must stay monotonic.** The VM timing log's `at_ms` is a monotonic sample by definition (`events/catalogue.ts`).
- **A budget's timers are not all in one file.** The Match list read passes its remaining time to the inventory transport and the bounded body reader, which set real timers; `records/existing.ts` does the same. Convert a budget with every timer that enforces it, and tell a timeout derived from a caller's budget from a fixed transport cap.
- **Timer reference behaviour.** Fifteen timers are unreferenced, among them the child's drain wake and the raw-output trailer's expiry; the provider-status client keeps its timer referenced on purpose. `Clock.after` has no way to say which.
- **One value, readers in several files.** The raw-output cutoff is produced in `session-runner.ts` and read in `session-adapters.ts`, `coordinator.ts`, `tool-client.ts`, `raw-output-trailer.ts`, `guest-turn.ts` and `worker-turn.ts`. A deadline that leaves its function is safer as a type than as a number.
- **Turn deadlines inside DBOS steps** stay inside their `DBOS.runStep` callbacks so a replay reuses the recorded result.

## After the change is archived

When this change is archived, remove the worktrees and local branches used by it after that commit is pushed. Do not remove them before the archive, and do not delete remote branches. A plan written later keeps these rules in its final task.

Keep the following removal rules in every change. Do not drop them when rewriting the plan.

Do this only after the change directory is under `openspec/changes/archive/` and the commit that put it there has been pushed. Do not remove these checkouts before the archive. Leave remote branches in place; the archive pull request keeps its remote branch.

A local branch belongs to this change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active directories under `openspec/changes/` and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

Remove each belonging worktree with `git worktree remove` and no `--force`, then delete each belonging local branch with `git branch -d`. Use `git branch -D` only when `-d` refuses a branch that has no commit missing from its upstream, or whose upstream ref is gone and whose tip is the head of a merged pull request for this change. Leave the trunk, another change's checkout, a dirty or locked worktree, and any branch that is ahead of its upstream or that has commits not on a remote.

Run the removals from a checkout that is not being removed. Remove every belonging worktree and local branch except the checkout that will push this box. Check the box, commit and push, then from the main checkout remove that last worktree and its local branch. If a removal is refused, report it and do not force it. If the last removal fails after this box was pushed, say so on the archive pull request; the step is not finished. A belonging checkout that remains, or one left because its name is ambiguous, keeps this box unchecked until the user says to leave it.
