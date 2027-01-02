# Stock and effects executor

**Purpose** — Trace a reviewed plan from reservation to physical execution and verification.

**Include** — Server authority, ownership, cancellation, certainty and the binding between a target and its permitted capabilities.

**Exclude** — Read [effect rules](effects.md) before changing writes and [claims](claims.md) before changing what a later round may make.

The [server architecture](../../ARCHITECTURE.md) describes the manual approval boundary. No import, web startup, migration or scheduler acknowledgment launches physical apply.

## Scope and capability

A plan adds stock with an exact positive canonical decimal quantity, an explicit location or null, and the `bi1:<originalSourceKey>:<contributionKey>` barcode of its contribution.
`effects/effects-plan.ts` checks canonical bytes, build, scalar patterns, fields and capability before reservation or transport, with the primitives in `plan.ts`.

InvenTree's stock serializer has no writable barcode and its `barcode_hash` is read-only, so a barcode is linked after its item is created.
Deterministic barcodes attribute contributions and cannot make creates idempotent. See [barcode attribution](effects.md#barcode-attribution-replies-and-stock-attachments) for scan, link and read-back.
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
The bytes decode as an `EffectsPlan`. Do not regenerate an approved plan from a mutable projection or re-encode it to hide changed retained bytes.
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
The manual API’s separately started runner independently binds the retained command and invokes `startApply` with trusted owned-fake deployment settings.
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

Every statement on the executor tables lives in a repository named for its aggregate: `deployments`, `target-claims` (the claim location, and what already uses an origin or gate), `sources`, `guards`, `approvals`, `runs`, `operations`, `claims`, `recoveries`, `witnessed-intents`, `record-files/record-files` and `record-files/record-file-requests`, and `effects/identities`, `effects/lost-creates`, `effects/supported-journal`, `effects/supported-assessments` and `effects/supported-recoveries`.
The writer's advisory lock and ping are in `writer-lock.repository.ts` and still run on the dedicated writer connection.
Use cases are the `*.service.ts` files, which call those repositories on the caller's pool or client in the order the statements ran before.
Records both use, such as a run's reservation and authority or a journal's context, are in `model.ts` and `effects/model.ts`, since a repository imports no service.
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
It is a journal summary, never retry permission. Checking a known record is an explicit `verify_effect` recovery, which journals its read and sends no write.
Matching, consumed/changed, missing or unavailable receipts never authorize replacement and never rewrite the original effect.
Unknown creates cannot be adopted merely by finding matching-looking stock. The manual API owns actor/object access before calling these internal seams and public safe DTO/error mapping.
The executor exposes no browser API.

## One inventory and one gate per target

A target is never switched to another effects version. It is provisioned again.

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
Each has one capability, and each capability admits every kind of send: `owned-fake-effects/5` is held only by an owned profile and `inventree-effects/2` only by a designated one.
`effects/effects-capability.ts` holds that table (`CAPABILITY_HOLDERS`), kept beside the effects manifests because their digests are sealed in retained approvals.
Both run `bench-effects-plan/5` alone: an earlier plan version is refused when it is decoded (`unsupported_effects_plan`).

Designation is the trusted provisioning step for a designated target (`operations/designate.service.ts`, run as `pnpm apply:designate`).
It reads identity only: `GET /api/` first and alone (the capability's supported API version, series and oldest patch are in `contracts/src/inventree-versions.ts`), then `GET /api/user/me/` with the writer and read tokens, which must name different users, and `GET /api/user/me/roles/` for the writer's add and change rulesets; a reply that echoes its token is refused (`designation_token_echoed`).
An external origin must be canonical HTTPS that the origin trigger admits, retyped by the operator; the only HTTP origin is the local development stack at `http://127.0.0.1:4320`.
Before any write it also refuses a target that is owned, deployed or without a context, an origin another target uses (`designation_origin_in_use`), a gate that exists and holds anything but an empty `witnesses/` (`designation_gate_refused`) and a gate path another target claims (`designation_gate_in_use`).
One transaction then marks the target `designated-inventree` and inserts the `bench-effects/5` deployment, its `deployment_designation` row (writer user, API version, label) and the target's claim location.
Only then is the gate created, and `activation.json` is published last, synced in a temporary file and hard-linked into place, so it is whole or absent.
A crash before it leaves a deployment the gate refuses; designating again with the same server, writer and gate finishes it, and any other attempt is refused (`designation_exists`).
Refusals carry a fixed code and, for missing permissions, the ruleset names; never a token or token file path.

Migration `0069` keeps the binding in the database: a designated capability needs a designated target and the reverse (`deployment_target_profile_mismatch`), a designated origin is `http://127.0.0.1:4320` or canonical HTTPS (`deployment_origin_not_canonical`), a designated deployment needs its designation by commit (`designated_deployment_without_designation`), a designation is immutable and one per target, and a target's profile can't change once it has a deployment (`target_profile_bound_to_deployment`).
It also keeps a claim location to one target (`claim_root_bound_to_another_target`, a trigger rather than a unique index so a database that already shares one still migrates), which applies to owned writers binding a gate as well.
The activation of a designated deployment names `targetClass: "designated"`, which `ExternalGate.check` requires.

The runner binds a designated profile to its deployment's designation at start (`bindDesignatedProfile`): origin, target, context and capability must match it, and only then does the profile gain the origin the transport writes to.

The [runner guide](runner.md) says how dispatches are taken, checked, cancelled and settled, and what a new runner does with an earlier one's.

### Effects deployments

Migration `0092` admits `owned-fake-effects/5` and `inventree-effects/2`, each on build `bench-effects/5` only, and extends every `0069` rule for a designated capability to `inventree-effects/2`.
Migration `0097` admits the four catalogue creates, and the identities that carry a created catalogue record into a source's later runs.
Migration `0098` admits the three changes to an existing Part and their conflicts.
Migration `0117` admits how a purchase order's steps settle, and a provenance file on the order.
The `record_files` migration adds the tables for a round's provenance files, their requests and what the preparation knew, and `evidence_archive` those for an order's archive.
Designation makes the designated one. `pnpm dev`'s mock and `manualFixture()` make the owned one, each in a new namespace. A mock namespace on an earlier build fails setup's normal validation ([development](../../../docs/development.md#choosing-what-the-app-runs)).
Migration `0133` removes effects plan `/4`: it deletes the owned deployments on it, and refuses a database designated on `inventree-effects/1`.
Execution effects describes [stock details, tags and notes](effects.md#stock-details-tags-and-notes) and [catalogue creates](effects.md#catalogue-creates). [Changes to an existing Part](existing-part-changes.md), [purchase orders](purchase-orders.md), [datasheets](datasheets.md) and [provenance files](record-files.md) have their own guides.

## Qualification on a real server

A recorded run against a real server is the only evidence for a real-server claim. The fake proves only the behaviour it models.

### `/5` on InvenTree 1.7

**Qualified.** On 2027-01-01, `pnpm dev:qualify` ran on the local development InvenTree 1.7.8 (API 570), designated `inventree-effects/2`, served through its media proxy, at `f6e884a2d`. All 173 checks passed ([output](https://github.com/MitchReyno/InvenTree-Importer/pull/1721#issuecomment-8276994696)). It covered:

- a new Part and what it needs, each read back: a category and its parameter, a manufacturer, the Part's tag and image, a parameter value, a manufacturer part, a supplier part, and a datasheet on the Part and its manufacturer part;
- its stock, with a batch code, packaging, tag, zero price, currency, note, photo and barcode;
- the next round on that Part: a changed parameter, an added manufacturer part and supplier part, and more stock;
- every file's approved bytes, downloaded as writer and reader;
- a purchase order over two rounds with its note and one zip of photos, each choice for a lot with no supplier part number, and an order InvenTree completes by itself;
- a lost reply to each of an order's writes, with nothing made twice;
- one provenance file from each round on each company, Part, manufacturer part, supplier part, stock item and order it wrote to;
- the apply child killed while sending those files: **Try again** completed them, one on each record, writing nothing else;
- a run that waited, sending nothing, while the server's version was unsupported, then started by itself;
- a drafted template blocked before approval, since the writer isn't staff;
- what `/5` relies on in InvenTree: newest files first, the suffix a taken file name gets, an empty list for a record the writer may not view, whose own read is a 403, and a deleted company part's 404.

**Not qualified on 1.7:**

- filling an existing Part's gaps (`parameter_fill`, `datasheet_fill`, and its image);
- a new supplier company or location, a company's logo, and a new Part's description;
- creating a parameter template, which needs a staff writer;
- a stock item's condition, which sets its status;
- an order line's price, an order in more than one currency, and supplier parts sold in packs;
- a lost reply to a write that isn't an order's, every answer but naming the record, and `verify_effect`, `resend_link` or `settle_without_link`, which rest on the mock;
- a permission missing from the writer's role, and any server other than the local stack.

Run it again, as [its guide](../dev/qualification/README.md) says, when a write kind or the local InvenTree's version changes, and replace this result.

### InvenTree 1.5.0

Effects plan `/4` was qualified on InvenTree 1.5.0 before it was removed. Those results don't count for `/5` or 1.7. BI-042's [notes](../../../openspec/changes/archive/2026-12-23-bi-042-write-to-real-inventree/notes.md) hold them.

## Reproducible checks

Run `pnpm test:intake`, `pnpm typecheck` and `pnpm contracts:check`. Follow [intake testing](../../TESTING.md) for individual database and process files. Leave full integration and functional tiers to CI.
Use the owned inventory fake to check persisted wire requests, counts, PKs and behaviour across restart, including lost commit acknowledgements. These checks cannot qualify a real server; see [qualification on a real server](#qualification-on-a-real-server).
