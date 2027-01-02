# The apply runner

**Purpose** — Explain how the runner takes, checks, cancels and settles dispatches.

**Include** — The writer check, waits, cancellation, refusals, the runner's lock, inspection, locks and stopping.

**Exclude** — What an apply sends and how its results are read: [executor architecture](ARCHITECTURE.md). Sending [provenance files](record-files.md).

## Before each claim

Before claiming each dispatch, the runner's attempt (`attemptManualDispatch`) reads `GET /api/` and then `GET /api/user/me/` with the write token (`requireDesignatedWriter`).
A server that no longer runs a version its capability supports (`server_version_unsupported`), or whose version can't be read (`server_version_unreadable`), leaves the dispatch queued, and its writer isn't read. A 401 to the version read is a refused token, so it counts as `writer_identity_unreadable`. The version isn't compared with the one recorded at designation, so an upgrade within the supported series needs no new designation.
A user other than the designated writer (`writer_identity_changed`), an identity the server can't confirm (`writer_identity_unreadable`: no answer, 5xx, a refused token's 401, or an unreadable reply, including one that echoes the token), or a lost or refused intake database connection or a statement, lock or idle-transaction timeout (`database_unavailable`) also leaves the dispatch queued and unclaimed, with nothing launched.
The attempt records a writer reason on the queued dispatch (`safe_code`, which the run reports as `dispatch_waiting`) and returns `waiting`. A lost database is never recorded, since it can't be reported through that database; the attempt just waits.
The runner reads its token once at start, so a replaced token takes effect only when the runner restarts.

The loop (`dispatchLoop` in `review/runner/dispatch-loop.ts`) takes the oldest queued dispatch and tries it until it is decided, pausing from 2 s, doubling to 1 min. The pauses are in memory, so a restart tries at once. It logs the first wait and the resumption once each (`manual_dispatch_waiting`, `manual_dispatch_resumed`). A waiting dispatch holds back the ones behind it, which need the same writer.

A host claim another runner left behind also keeps a dispatch queued (`writer_claim_held`, in the log only). It stays until the operator clears it, and nothing can be applied meanwhile.

Cancellation doesn't wait for the queue or the writer. A dispatch is revoked once a cancellation is newer than its selection (`selectionRevoked` in `cancellation.service.ts`): any cancellation for a start, a version other than the one each recovery selection recorded for a recovery.
The runner settles every revoked dispatch that isn't claimed twice a second (`settleRevokedDispatches`), beside the loop, even while a dispatch waits. An attempt checks the same rule before it claims, whatever the writer check said.

A revoked dispatch is settled `finished` with `dispatch_cancelled`, nothing is sent, and the source is released with apply's own role through `settleRun`, which releases it only where the journal is safely settled. Until then the run shows `stopping`, with no writer reason, also when the revoked dispatch is a check on a run that needs checking; once it settles, the check is offered again.

An attempt claims a queued dispatch, leaves it waiting or settles it, unless it [fails for good](#a-dispatch-that-cant-run).
Before the writer check's outcome is used, it settles a dispatch that may no longer run (`review/runner/dispatch-offer.ts`) as `finished` with `dispatch_not_offered`, releasing the source the same way.
A check may always run. A barcode link's `resend_link` or `settle_without_link`, or a tags step's `resend_tags`, may run while `stepRecovery` still offers it, and an operator's answer while `answerOffered` does. Anything else may not run while a result is unknown or once the run is complete.
Both link choices wait for the writer like any other dispatch: a settle sends no write, but its scan uses the write token and settles nothing without a readable server.

The runner and the web's start, cancel and recover each take a per-run advisory lock (`lockRunDispatchDecision`) first and hold it through the decision or the claim, so a cancellation lands wholly before the decision or after the claim. One that lands after the claim authorises no further request, and apply still ends normally and releases a settled source.
Every path that takes two of these locks takes them in this order: the dispatch-decision lock, the target, the source guard, the capture and batch, the run row, the dispatch row, then the stream head; the runner releases the source of a dispatch that will never run, or that was claimed and is only inspected, in apply's own transaction, before it locks the dispatch row.
Every exclusive batch lock is `FOR NO KEY UPDATE`. A second change to a run in one transaction makes PostgreSQL check the run's batch again after the stream is locked, and `FOR UPDATE` would block that check, against this order.

## A dispatch that can't run

An attempt that fails for a reason that won't pass, such as a resume whose stored command doesn't match its run (`manual_dispatch_binding_mismatch`), settles its dispatch (`settleFailedDispatch`), so it never holds back the next. One never claimed becomes `interrupted` with `dispatch_refused`, and nothing was sent. A claimed one is settled by the run's journal. The run then needs checking, and the operator can resume or cancel it. The reason is in the log alone (`manual_dispatch_failed`). A run whose own stored command is damaged can't be read at all, so its dispatch is settled but the run can't be resumed or cancelled. That needs the database repaired.

- **The source** is released if the journal is settled, as it is after an inspection. So a refused resume of a stopped run leaves nothing locked, and a refused first start keeps its source until it is resumed or cancelled.
- **Cancelling** ends such a run once its latest dispatch is `interrupted` and a cancellation is newer than what it selected. An older cancellation never ends a later resume.
- **`apply_runner_profile_refused`** is about the runner, not the dispatch. The runner stops, and the dispatch stays queued for one with the right configuration.

## One runner, and what an earlier one left

A runner takes its deployment's lock before anything else, on a connection kept for it, and a second one refuses with `apply_runner_already_running` (`review/runner/runner-lock.ts`, `workers/process-lock.service.ts`). Each transaction that claims a dispatch, takes up a file request, or settles a claimed or refused one, also checks that lock, as the session worker's [fenced writes](../agents/ARCHITECTURE.md#fenced-writes) do. The pass over cancelled runs doesn't need to: it works under each run's decision lock and never touches a claimed dispatch. A runner that loses its lock claims nothing more, tells its child to end at its next step, waits for it, settles that dispatch if no other runner has started, and exits with an error.

The lock is in the intake database, so a database restart ends the runner. Whatever starts it again, such as the operator, must do so before queued runs go on. A dispatch it couldn't settle is settled by the next runner.

At its start a runner settles what an earlier one left claimed, before it takes or sends anything (`inspectClaimedDispatches`, `interruptLeftFiles`). Each settlement holds the writer's lock until it commits, so it waits, logged as `apply_writer_busy`, while an apply child may still send. A child that gets that lock later first checks that its dispatch or file request is still its own (`review/runner/still-wanted.service.ts`) and ends with `apply_superseded` if not. Keep both halves: either one alone lets a child send for a run that reads as settled.

## Inspection

A dispatch already claimed is only inspected, whatever the writer check says, and an inspection launches nothing. It releases the source if the journal is settled, since apply may have ended before its own release, and settles the dispatch `finished` for a run that is over or `interrupted` for any other. An attempt whose apply failed settles its dispatch the same way.
The pass that settles cancelled dispatches never releases the source of a claimed one, whose apply may be starting.
If the dispatch can't be settled after apply, the attempt logs `manual_dispatch_settle_failed`. A database that fails briefly while the runner keeps its lock, or a refused login for the runner's or apply's role, waits with `database_unavailable`, so the next attempt inspects the dispatch; any other fault in the attempt that launched apply settles it `interrupted`.

An attempt checks the runner's stop in its claim's transaction just before it writes the claim. A stop seen there means nothing is claimed (`runner_stopping`) and the dispatch stays queued, but a claim already under way may still commit and launch. The runner then waits for every attempt still running (`review/runner/runner-lifecycle.ts`), so an apply child launched before the stop is reaped and its host claim released before the runner exits.
