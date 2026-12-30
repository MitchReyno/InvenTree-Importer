# Stock and effects executor

**Purpose** — Trace a reviewed plan from reservation to physical execution and verification.

**Include** — Server authority, ownership, cancellation, certainty and the binding between a target and its permitted capabilities.

**Exclude** — Read [effect rules](effects.md) before changing writes and [claims](claims.md) before changing what a later round may make.

The [server architecture](../../ARCHITECTURE.md) describes the manual approval boundary. No import, web startup, migration or scheduler acknowledgment launches physical apply.

## Scope and capability

The original stock plan (`owned-fake-stock/1`) accepts existing Part references and new stock with exact positive canonical decimal quantity, an explicit existing location or null and the frozen `bi1:<originalSourceKey>:<contributionKey>` barcode.
`plan.ts` checks canonical bytes, build, scalar patterns, fields and capability before reservation or transport.

Never send that fake payload to a real server. InvenTree 1.5.0/API530 lacks a writable stock serializer barcode and `barcode_hash` is read-only.
Deterministic barcodes attribute contributions and cannot make creates idempotent. See [plan 4](effects.md#effects-plan-4-barcode-attribution-real-replies-and-stock-attachments) for scan, link and read-back.
Check [target designation](#designated-targets) and the exact capability before any send. A new real profile needs reviewed endpoint and effect rules and observed disposable HTTP evidence.

## Authority and server-internal integration

Migration `0003_executor.sql` depends only on `0001_foundation.sql`. There is no dependency on capture SQL, shared browser DTO changes or migration 0002.
Executor tables retain deployment, original-source mappings, approval bytes/digest, run, operations, cancellation/recovery selections and request/result/effect/verification authority.
Composite FKs bind exact parents. Immutable triggers and narrow runtime grants prevent rewriting/deleting history. The retained source guard has a mutable active-run pointer but immutable identity; a contribution's [chain of claims](claims.md) also spans all original-source aliases for a target.
DBA/migrator DDL remains trusted, not a tenant security boundary.

The manual API supplies original source/contribution authority from retained server-owned lineage through its constrained native-source bridge.
New browser IDs are not evidence of new contributions. `retainOriginalSource(client, { targetId, sourceId, originalSourceKey })` is an immutable source-owner enrollment seam, provisioned separately from approval/apply roles.
Reenrollment with a changed original key conflicts. It is not an approval shortcut, source inference algorithm or HTTP route.

After its own current review/dependency/access checks, the manual API calls `reserveApprovedStock(client, reservation)` inside its caller-owned transaction.
A reservation includes `approvalId`, stable `preparationId`, proposed `runId`/`commandId`, authenticated `actorId`, and **the exact retained** canonical `bytes`/SHA-256 `digest`.
The bytes decode as `StockPlan` in `plan.ts`. Do not regenerate an approved plan from a mutable projection or use `encodePlan` to hide changed retained bytes.
Caller commit atomically includes its domain approval/events/idempotency and this module's approval/run/operation/command/outbox/source reservation.
Changed bytes or actor under the same preparation conflict; exact replay adopts the original run/command/approval, never a new run.
`executorTransaction` is the qualified no-retry pg transaction wrapper, including borrowed-client socket-error handling and uncertain COMMIT propagation.
`loadRun` additionally returns the verified retained `planDigest`; consumers do not read executor approval SQL for it. `source.service.ts` owns source locking/history and qualified deployment lookup.
The delivery grant is read-only over executor authority, with only shared outbox acknowledgment updates; approval/apply grants stay separate.

An approved contribution stays its run's even after cancellation, stock consumption or deletion. Only one that an over run certainly never made can be approved again ([claims](claims.md)).
A new round may proceed only after no unresolved source history remains. A step that can still be sent uses `selectRecovery`, not a fresh preparation/run.
Unknown creates block siblings, old recovery selections and later source rounds until a check or [the operator's answer](effects.md#a-refused-write-and-a-create-with-no-retained-record) settles them. No barcode/payload search, broad retry or replacement-stock action exists.

`deliverStockCommand(pool, dbosClient, commandId)` validates retained original run/command authority before one bounded delivery through the foundation's public DBOS adapter.
Scheduler identity/full arguments/version/queue must agree before outbox ACK. This does not start apply or grant a write.
The manual API’s separately started scheduler handler independently binds the retained command and invokes `startApply` with trusted owned-fake deployment settings.
The executor module itself installs no scheduler daemon or HTTP route.

## Physical ownership and restore boundary

`startApply` in `supervisor.ts` is the explicit process-launch seam. Deployment supplies private `databaseUrl`, `gateRoot`, target-bound `profile`, original `runId`, and optional selected `recoveryIds`.
These are trusted server settings, never browser URLs/raw keys. The supervisor acquires an atomic, non-expiring host claim before forking `worker-main.ts`; only this physical child creates the writable transport closure.
Secrets travel over private IPC, not command arguments or inherited root environment. It is serial, single-host execution, not distributed failover.

`ownership.service.ts` combines that host claim with a **dedicated, never-reconnected** advisory PG connection keyed by immutable deployment.
Connection loss stops new sends even though the OS child may still survive. Another advisory client acquiring the now-free PG lock is not physical exclusion: the retained host claim still blocks a replacement.
The supervisor starts the same child, under the same claim, to send a settled round's [provenance files and its order's archive](record-files.md). They have their own journal and never write the run's.
Only the supervisor that has observed its own child's exit releases its claim. Supervisor SIGKILL, failed claim publication or ambiguous child startup retains the claim indefinitely.
There is deliberately no heartbeat timeout, stale PID test or automatic lock stealing. No automated stranded-claim recovery command is provided; trusted operational quiescence/reaping and reconciliation are prerequisites for a future procedure.

Runtime never creates/enables deployment activation. Missing, disabled, corrupt, nonprivate or mismatched external state blocks apply, including the first writer.
Trusted deployment provisioning must create private external `activation.json` and `witnesses/`, outside the app database/backup, binding deployment/epoch/target/context/origin/continuity/build/capability.
Before each mutation, an exclusive durable witness file is written and file/directory synced after PG intent COMMIT, before HTTP dispatch.
Every retained witness must match surviving PG intent/approval digests before any apply request. Restoring PG before a remote create therefore cannot become a clean source under fresh run/source IDs.
Restoring or deleting external evidence alongside PG defeats that independent anchor and is outside the supported protocol; host move/restore must disable activation and reconcile continuity first.
No code silently enables a new epoch. The operations owner now supplies coherent same-database archive and quarantined restore; see the [operational instructions](../../operations.md#coherent-archive-and-quarantined-restore).
It excludes this independent activation/witness/claim state and never enables apply.

## Intent, cancellation, certainty and verification

Routine source/deployment lookups, reservation/journal inserts and known-output reads use the existing Drizzle adapter with executor-owned schema declarations on the caller's same pool or borrowed client.
Migrations own constraints and immutable authority. Ordered target/source/run row locks now use Drizzle's explicit `for('update')` on that same borrowed client.
Guard-establishing upserts, exact cancellation/attempt aggregates and compare-and-set release now use Drizzle while preserving their statement order and predicates; the query-only `checkDeployment` gate stays explicit SQL and unchanged.
Nullable left joins retain unresolved attempts, and cancellation versions stay BigInt internally with exact decimal text at the original attachment/recovery interfaces.
No transaction, retry, checkout, dispatch order or authority rule is added by this mapping layer.

Every statement on the executor tables lives in a repository named for its aggregate: `deployments`, `target-claims` (the claim location, and what already uses an origin or gate), `sources`, `guards`, `approvals`, `runs`, `operations`, `claims`, `recoveries`, `stock-journal`, `attachments/attachments` and `attachments/attachment-recoveries`, `record-files/record-files` and `record-files/record-file-requests`, and `effects/identities`, `effects/lost-creates`, `effects/supported-journal`, `effects/supported-assessments` and `effects/supported-recoveries`.
The writer's advisory lock and ping are in `writer-lock.repository.ts` and still run on the dedicated writer connection.
Use cases are the `*.service.ts` files, which call those repositories on the caller's pool or client in the order the statements ran before.
Records both use, such as a run's reservation and authority or a journal's context, are in `model.ts`, `attachments/model.ts` and `effects/model.ts`, since a repository imports no service.
Other modules reach the executor tables through `deployments.service.ts`, `target-claims.service.ts`, `runs.service.ts`, `claims.service.ts` and `effects/identities.service.ts`.
Statements that also name `target`, `command` or `outbox` stay in these repositories until `db`'s own move, as the [ownership map](../../table-ownership.json) lists.

`apply.service.ts` revalidates bytes, command/build/deployment, source ownership, cancellation version and selected recovery under ordered target → source → run locks.
Each Part/location precondition read and stock create has an immutable committed request intent. Failed/lost COMMIT ACK propagates without a send.
After intent, health/witness checks precede a single physical HTTP call. A known local refusal before dispatch may commit `proven_not_sent`/`none`; a crash with only an intent is unknown.
Three things must hold however an attempt ends: nothing uncertain is sent again without proof, a source is never left reserved by a settled journal, and it is never released while a request may be in flight.
Already authorized/in-flight work can finish after cancellation/connection loss; no subsequent request is authorized. The manual API owns command-level semantic idempotency around cancellation/recovery selection; a later distinct cancellation version revokes older recovery selections.

The transport uses core Node HTTP with no proxy discovery, pooling, retry or redirect following. Native Fetch was rejected because an observed HTTP421 implicitly replayed a POST despite `redirect: manual`.
The reviewed loopback alias protection is unchanged. Requests have a five-second transport deadline, and `response.ts` caps response bytes at 64 KiB with a separate five-second body deadline.
Only complete HTTP201 stock identity, Part, exact quantity, location and barcode confirmation yields `confirmed`. A valid returned PK is retained even when other response fields are incomplete.
Lost/malformed/redirected create outcomes remain unknown. An error status alone is not a no-effect proof, except an effects plan's create or update [InvenTree refused](effects.md#a-refused-write-and-a-create-with-no-retained-record).

`snapshot` reports original run, per-operation certainty, `confirmedStockIds` and all trustworthy `attributedStockIds`.
It is a journal summary, never retry permission. `verifyKnownStock` is an explicit original confirmed-output GET, retaining a committed intent/result/receipt and using only a read closure.
Matching, consumed/changed, missing or unavailable receipts never authorize replacement and never rewrite the original effect.
Unknown creates cannot be adopted merely by finding matching-looking stock. The manual API owns actor/object access before calling these internal seams and public safe DTO/error mapping.
The executor exposes no browser API.

## One inventory and one gate per target

A target on an earlier effects version is provisioned again, never switched.

An origin serves one target. A trigger from migration `0065` records each listener's target in `executor_origin_target` and refuses a deployment on an origin another target uses (`deployment_origin_bound_to_another_target`).
The table's primary key also catches a concurrent insert. `executor_origin_listener` compares loopback spellings by the listener they name.
An owned deployment has one spelling, `http://127.0.0.1:<port>`, or `http://127.0.0.1` for port 80, as a URL origin spells it. The trigger refuses others (`deployment_origin_not_canonical`), as do the runner's configuration and the transport.
Apply sends only to the deployment row's exact origin (`requireRunProfile`).

A target's host writer claim lives in one gate directory, `executor_target_claim`. Designation records it. An owned target's first writer binds it once the whole gate validates and before its first request, so a rejected gate never becomes the location.
`ExternalGate.check` refuses a writer whose gate is elsewhere (`writer_claim_location_mismatch`), so two gate directories can't hold two claims for one target. The row is immutable.
The location is a path, not a physical directory. Keep one volume mounted there: another volume or a copy would show no claim while a writer still held one.

Checking an effect or attachment again is a request of its run. It goes through the same child, claims and activation as a write.

## Designated targets

A target is writable through one of two profiles. An **owned-disposable** target is a loopback fake this project runs; its origin check groups the loopback spellings of one listener.
A **designated-inventree** target is a real InvenTree server an operator has designated; the transport compares its origin exactly (`requireWritableTarget`) and refuses one that is also a protected origin.
Which kinds of send each capability admits, and which profile may hold it, is the gate table in `effects/effects-capability.ts` (`CAPABILITY_GATES`), kept beside the effects manifests because their digests are sealed in retained approvals.
`inventree-effects/1` and `inventree-effects/2` are held only by a designated profile and admit the same kinds as `owned-fake-effects/4` and `owned-fake-effects/5`; the legacy stock and media sends stay owned-only.
Only `bench-effects-plan/4` and `/5` run on a designated deployment, each on its own capability: reservation refuses an earlier plan version there with `unsupported_capability` before any other deployment check.

Designation is the trusted provisioning step for a designated target (`operations/designate.service.ts`, run as `pnpm apply:designate`).
It reads identity only: `GET /api/` first and alone (each capability's supported API version, series and oldest patch are in `contracts/src/inventree-versions.ts`), then `GET /api/user/me/` with the writer and read tokens, which must name different users, and `GET /api/user/me/roles/` for the writer's add and change rulesets; a reply that echoes its token is refused (`designation_token_echoed`).
An external origin must be canonical HTTPS that the origin trigger admits, retyped by the operator; the only HTTP origin is the local development stack at `http://127.0.0.1:4320`.
Before any write it also refuses a target that is owned, deployed or without a context, an origin another target uses (`designation_origin_in_use`), a gate that exists and holds anything but an empty `witnesses/` (`designation_gate_refused`) and a gate path another target claims (`designation_gate_in_use`).
One transaction then marks the target `designated-inventree` and inserts the `bench-effects/5` deployment, its `deployment_designation` row (writer user, API version, label) and the target's claim location.
Only then is the gate created, and `activation.json` is published last, synced in a temporary file and hard-linked into place, so it is whole or absent.
A crash before it leaves a deployment the gate refuses; designating again with the same server, writer and gate finishes it, and any other attempt is refused (`designation_exists`). So is a target designated on an earlier effects version, before any request: it is wiped and designated again, never moved.
Refusals carry a fixed code and, for missing permissions, the ruleset names; never a token or token file path.

Migration `0069` keeps the binding in the database: a designated capability needs a designated target and the reverse (`deployment_target_profile_mismatch`), a designated origin is `http://127.0.0.1:4320` or canonical HTTPS (`deployment_origin_not_canonical`), a designated deployment needs its designation by commit (`designated_deployment_without_designation`), a designation is immutable and one per target, and a target's profile can't change once it has a deployment (`target_profile_bound_to_deployment`).
It also keeps a claim location to one target (`claim_root_bound_to_another_target`, a trigger rather than a unique index so a database that already shares one still migrates), which applies to owned writers binding a gate as well.
The activation of a designated deployment names `targetClass: "designated"`, which `ExternalGate.check` requires.

The runner binds a designated profile to its deployment's designation at start (`bindDesignatedProfile`): origin, target, context and capability must match it, and only then does the profile gain the origin the transport writes to.

### The runner's writer check, cancellation and stop

Before claiming each dispatch, the runner's attempt (`attemptManualDispatch`) reads `GET /api/` and then `GET /api/user/me/` with the write token (`requireDesignatedWriter`).
A server that no longer runs a version its capability supports (`server_version_unsupported`), or whose version can't be read (`server_version_unreadable`), leaves the dispatch queued, and its writer isn't read. A 401 to the version read is a refused token, so it counts as `writer_identity_unreadable`. The version isn't compared with the one recorded at designation, so an upgrade within the supported series needs no new designation.
A user other than the designated writer (`writer_identity_changed`), an identity the server can't confirm (`writer_identity_unreadable`: no answer, 5xx, a refused token's 401, or an unreadable reply, including one that echoes the token), or a lost or refused intake database connection or a statement, lock or idle-transaction timeout (`database_unavailable`) also leaves the dispatch queued and unclaimed, with nothing launched.
The attempt records a writer reason on the queued dispatch (`safe_code`, which the run reports as `dispatch_waiting`) and returns `waiting`. A lost database is never recorded, since it can't be reported through that database; the attempt just waits.
The runner reads its token once at start, so a replaced token takes effect only when the runner restarts.

The workflow (`durableDispatch` in `review/runner/dispatch-wait.ts`) runs each attempt as a recorded DBOS step and waits with `DBOS.sleep`, from 2 s doubling to 1 min, so a restart resumes the wait and replays the attempts already made. It logs the first wait and the resumption once each (`manual_dispatch_waiting`, `manual_dispatch_resumed`).

Cancellation doesn't wait for the queue or the writer. A dispatch is revoked once a cancellation is newer than its selection (`selectionRevoked` in `cancellation.service.ts`): any cancellation for a start, a version other than the one each recovery selection recorded for a recovery.
The runner's loop settles every revoked, unclaimed dispatch each pass (`settleRevokedDispatches`), even while a waiting dispatch holds the queue's only worker, and an attempt checks the same rule before it claims, whatever the writer check said.

A revoked dispatch is settled `finished` with `dispatch_cancelled`, nothing is sent, and the source is released with apply's own role through `settleRun`, which releases it only where the journal is safely settled. Until then the run shows `stopping`, with no writer reason, also when the revoked dispatch is a check on a run that needs checking; once it settles, the check is offered again.

An attempt claims a queued dispatch, leaves it waiting or settles it; only the permanent refusals below leave one queued with nothing to deliver it again.
Before the writer check's outcome is used, it settles a dispatch that may no longer run (`review/runner/dispatch-offer.ts`) as `finished` with `dispatch_not_offered`, releasing the source the same way.
A check may always run. A barcode link's `resend_link` or `settle_without_link`, or a tags step's `resend_tags`, may run while `stepRecovery` still offers it, and an operator's answer while `answerOffered` does. Anything else may not run while a result is unknown or once the run is complete.
Both link choices wait for the writer like any other dispatch: a settle sends no write, but its scan uses the write token and settles nothing without a readable server.

The runner and the web's start, cancel and recover each take a per-run advisory lock (`lockRunDispatchDecision`) first and hold it through the decision or the claim, so a cancellation lands wholly before the decision or after the claim. One that lands after the claim authorises no further request, and apply still ends normally and releases a settled source.
Every path that takes two of these locks takes them in this order: the dispatch-decision lock, the target, the source guard, the capture and batch, the run row, the dispatch row, then the stream head; the runner releases the source of a dispatch that will never run, or that was claimed and is only inspected, in apply's own transaction, before it locks the dispatch row.
Every exclusive batch lock is `FOR NO KEY UPDATE`. A second change to a run in one transaction makes PostgreSQL check the run's batch again after the stream is locked, and `FOR UPDATE` would block that check, against this order.

Permanent refusals (`apply_runner_profile_refused`, `manual_dispatch_authority_missing`, `manual_dispatch_binding_mismatch`) still fail the workflow, and a dispatch already claimed is only inspected, whatever the check says.
An inspection launches nothing. It releases the source if the journal is settled, since apply may have ended before its own release, and settles the dispatch `finished` for a complete run or `interrupted` for any other. An attempt whose apply failed settles its dispatch the same way before it fails the workflow.
Only the dispatch's own workflow inspects it. The loop that settles cancelled dispatches never releases the source of a claimed one, whose apply may be starting.
If the dispatch can't be settled after apply, the attempt logs `manual_dispatch_settle_failed`. A lost database, or a refused login for the runner's or apply's role, waits with `database_unavailable`, so the next attempt inspects the dispatch; any other fault in the attempt that launched apply settles it `interrupted` and fails the workflow.
The queue runs one dispatch at a time (`workerConcurrency: 1`), so a waiting dispatch holds back the ones behind it, which need the same writer; cancelled ones are settled by the loop instead.

An attempt checks the runner's stop in its claim's transaction just before it writes the claim: a stop seen there means nothing is claimed (`runner_stopping`) and the dispatch stays queued, but a claim already under way may still commit and launch. The runner stops DBOS with a 30 s drain, then waits for every attempt still running (`drainRunner` in `review/runner/runner-lifecycle.ts`), so an apply child launched before the stop is reaped and its host claim released before the runner exits (`exitOnceStopped`). DBOS resumes a pending wait at the next start; the workflow's recovery limit is raised so a long wait is never dead-lettered.

Migration `0070` admits the owned fake's `owned-fake-effects/4` on build `bench-effects/4` only (`executor_deployment_owned_fourth_build`), the build a designated server runs, so the fake exercises the same executor code.
It is held by an owned-disposable target like the earlier owned-fake capabilities. Only tests provision it, with `manualFixture({ fourth: true })`, which runs the fake's InvenTree 1.5.0 behaviour ([testing](../../tests/fixtures/README.md#the-fakes-inventree-150-behaviour)).

### Effects plan 5

Migration `0092` admits `owned-fake-effects/5` and `inventree-effects/2`, each on build `bench-effects/5` only, and extends every `0069` rule for a designated capability to `inventree-effects/2`.
Migration `0097` admits the four catalogue creates, and the identities that carry a created catalogue record into a source's later runs.
Migration `0098` admits the three changes to an existing Part and their conflicts.
Migration `0117` admits how a purchase order's steps settle, and a provenance file on the order.
The `record_files` migration adds the tables for a round's provenance files, their requests and what the preparation knew, and `evidence_archive` those for an order's archive.
Designation makes the designated one. `pnpm dev`'s mock and `manualFixture({ fifth: true })` make the owned one, each in a new namespace. A mock namespace on an earlier build fails setup's normal validation ([development](../../../docs/development.md#choosing-what-the-app-runs)).
Execution effects describes what the version adds: [stock details, tags and notes](effects.md#effects-plan-5-stock-details-tags-and-notes) and [catalogue creates](effects.md#effects-plan-5-catalogue-creates). [Changes to an existing Part](existing-part-changes.md), [purchase orders](purchase-orders.md), [datasheets](datasheets.md) and [provenance files](record-files.md) have their own guides.

## Qualification on a real server

A recorded run against a real server is the only evidence for a real-server claim. The fake proves only the behaviour it models.

### `/5` on InvenTree 1.7

**Qualified.** On 2026-12-29, `pnpm dev:qualify` ran on the local development InvenTree 1.7.8 (API 570), designated as `inventree-effects/2` and served through its media proxy, at commit `4739b6684`. All 109 checks were made and passed; [the output](https://github.com/MitchReyno/InvenTree-Importer/pull/1524#issuecomment-8152841469) is on the pull request. It covered:

- a new Part and what it needs, each created and read back: a category and its parameter, a manufacturer, the Part with a tag and an image, a parameter value, a manufacturer part, a supplier part, and a datasheet on the Part and on its manufacturer part;
- stock for it with a batch code, packaging, a tag, a zero price and a currency, one note, a photo and its barcode;
- the next round on that Part: a changed parameter, an added manufacturer part and supplier part, and more stock;
- every file downloaded as the writer and as the reader, with the approved bytes;
- one provenance file on each company, Part, manufacturer part, supplier part and stock item a round wrote to;
- the apply child killed while it sent those files: **Try again** completed them, with one on each record and nothing else written;
- a run that waited, with nothing sent, while the server said a version `/5` doesn't support, and then started by itself;
- a drafted template blocked before approval, since the writer isn't staff;
- what `/5` relies on in InvenTree itself: newest files first, the suffix a taken file name gets, an empty list with a 200 for a record the writer may not view while its own read is a 403, and a deleted company part's 404.

**Not qualified on 1.7:**

- purchase orders;
- filling an existing Part's gaps (`parameter_fill`, `datasheet_fill`, and its image);
- a new supplier company or location, a company's logo, and a new Part's description;
- creating a parameter template, which needs a staff writer;
- a stock item's condition, which sets its status;
- a lost reply, and `verify_effect`, `resume_effect`, `resend_link` or `settle_without_link` after one, which rest on the mock;
- a permission missing from the writer's role, and any server other than the local stack.

[The qualification's guide](../dev/qualification/README.md) says how to run it again. Do so when a write kind or the local InvenTree's version changes, and replace this result.

### `/4` on InvenTree 1.5.0

No deployment can be designated on `/4` any more, and its results count for neither `/5` nor 1.7. BI-042's [notes](../../../openspec/changes/archive/2026-12-23-bi-042-write-to-real-inventree/notes.md) hold them.

## Reproducible checks

Run `pnpm test:intake`, `pnpm typecheck` and `pnpm contracts:check`. Follow [intake testing](../../TESTING.md) for individual database and process files. Leave full integration and functional tiers to CI.
Use the owned inventory fake to check persisted wire requests, counts, PKs and behaviour across restart, including lost commit acknowledgements. These checks cannot qualify a real server; see [qualification on a real server](#qualification-on-a-real-server).
