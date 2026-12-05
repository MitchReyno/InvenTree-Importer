# Narrow stock executor

This module implements T03, with T04 consuming its public seams from the manual approval API. The [server architecture](../../ARCHITECTURE.md) describes the integrated manual boundary. No import, web startup, migration or scheduler acknowledgment launches physical apply.

## Scope and capability

Only existing Part references and new stock are supported, with exact positive canonical decimal quantity, an explicit existing location or null, and the frozen `bi1:<originalSourceKey>:<contributionKey>` barcode. There is no Part creation, mutable plan, arbitrary URL/action, attachment, provider, credential lookup or Python dependency. `plan.ts` reuses the shared TypeBox scalar patterns and strict canonical-byte helpers; it rejects unknown fields, changed build, invalid scalars and unsupported capabilities before reservation or transport.

The sole qualified capability is **`owned-fake-stock/1`**, not an InvenTree version alias. The inspected InvenTree 1.5.0/API530 stock serializer lacks writable `barcode`; `barcode_hash` is read-only. This executor does not claim that posting its fake payload to that API assigns a barcode or provides attribution. Unsupported real profiles are rejected, not optimistically retried. Qualification of a real profile requires a separately reviewed endpoint/effect policy and observed disposable HTTP evidence. Deterministic barcodes are original-contribution attribution, never server-side create idempotency.

## Authority and server-internal integration

Migration `0003_executor.sql` depends only on `0001_foundation.sql`. There is no dependency on capture SQL, shared browser DTO changes or migration 0002. Executor tables retain deployment, original-source mappings, approval bytes/digest, run, operations, cancellation/recovery selections and request/result/effect/verification authority. Composite FKs bind exact parents. Immutable triggers and narrow runtime grants prevent rewriting/deleting history. The retained source guard has a mutable active-run pointer but immutable identity; contribution uniqueness also spans all original-source aliases for a target. DBA/migrator DDL remains trusted, not a tenant security boundary.

T04 supplies original source/contribution authority from retained server-owned lineage through its constrained native-source bridge. New browser IDs are not evidence of new contributions. `retainOriginalSource(client, { targetId, sourceId, originalSourceKey })` is an immutable source-owner enrollment seam, provisioned separately from approval/apply roles. Reenrollment with a changed original key conflicts. It is not an approval shortcut, source inference algorithm or HTTP route.

After its own current review/dependency/access checks, T04 calls `reserveApprovedStock(client, reservation)` inside its caller-owned transaction. A reservation includes `approvalId`, stable `preparationId`, proposed `runId`/`commandId`, authenticated `actorId`, and **the exact retained** canonical `bytes`/SHA-256 `digest`. The bytes decode as `StockPlan` in `plan.ts`. Do not regenerate an approved plan from a mutable projection or use `encodePlan` to hide changed retained bytes. Caller commit atomically includes its domain approval/events/idempotency and this module's approval/run/operation/command/outbox/source reservation. Changed bytes or actor under the same preparation conflict; exact replay adopts the original run/command/approval, never a new run. `executorTransaction` is the qualified no-retry pg transaction wrapper, including borrowed-client socket-error handling and uncertain COMMIT propagation. `loadRun` additionally returns the verified retained `planDigest`; consumers do not read executor approval SQL for it. `source.ts` owns source locking/history and qualified deployment lookup. The delivery grant is read-only over executor authority, with only shared outbox acknowledgment updates; approval/apply grants stay separate.

Original approved contributions stay pinned even after cancellation, safe partial settlement, a later round, stock consumption or deletion. Safe new contributions may proceed only after no unresolved source history remains. Original pending/proven-not-sent work uses `selectRecovery`, not a fresh preparation/run. Unknown creates block siblings, old recovery selections and later source rounds. No barcode/payload search, broad retry or replacement-stock action exists.

`deliverStockCommand(pool, dbosClient, commandId)` validates retained original run/command authority before one bounded delivery through the foundation's public DBOS adapter. Scheduler identity/full arguments/version/queue must agree before outbox ACK. This does not start apply or grant a write. T04’s separately started scheduler handler independently binds the retained command and invokes `startApply` with trusted owned-fake deployment settings. The executor module itself installs no scheduler daemon or HTTP route.

## Physical ownership and restore boundary

`startApply` in `supervisor.ts` is the explicit process-launch seam. Deployment supplies private `databaseUrl`, `gateRoot`, target-bound `profile`, original `runId`, and optional selected `recoveryIds`. These are trusted server settings, never browser URLs/raw keys. The supervisor acquires an atomic, non-expiring host claim before forking `worker-main.ts`; only this physical child creates the writable transport closure. Secrets travel over private IPC, not command arguments or inherited root environment. It is serial, single-host execution, not distributed failover.

`ownership.ts` combines that host claim with a **dedicated, never-reconnected** advisory PG connection keyed by immutable deployment. Connection loss stops new sends even though the OS child may still survive. Another advisory client acquiring the now-free PG lock is not physical exclusion: the retained host claim still blocks a replacement. Only the supervisor that has observed its own child's exit releases its claim. Supervisor SIGKILL, failed claim publication or ambiguous child startup retains the claim indefinitely. There is deliberately no heartbeat timeout, stale PID test or automatic lock stealing. No automated stranded-claim recovery command is provided; trusted operational quiescence/reaping and reconciliation are prerequisites for a future procedure.

Runtime never creates/enables deployment activation. Missing, disabled, corrupt, nonprivate or mismatched external state blocks apply, including the first writer. Trusted deployment provisioning must create private external `activation.json` and `witnesses/`, outside the app database/backup, binding deployment/epoch/target/context/origin/continuity/build/capability. Before each mutation, an exclusive durable witness file is written and file/directory synced after PG intent COMMIT, before HTTP dispatch. Every retained witness must match surviving PG intent/approval digests before any apply request. Restoring PG before a remote create therefore cannot become a clean source under fresh run/source IDs. Restoring or deleting external evidence alongside PG defeats that independent anchor and is outside the supported protocol; host move/restore must disable activation and reconcile continuity first. No code silently enables a new epoch. The operations owner now supplies coherent same-database archive and quarantined restore; see the [operational instructions](../../README.md#coherent-archive-and-quarantined-restore). It excludes this independent activation/witness/claim state and never enables apply.

## Intent, cancellation, certainty and verification

Routine source/deployment lookups, reservation/journal inserts and known-output reads use the existing Drizzle adapter with executor-owned schema declarations on the caller's same pool or borrowed client. Migrations own constraints and immutable authority. Ordered target/source/run row locks now use Drizzle's explicit `for('update')` on that same borrowed client. Guard-establishing upserts, exact cancellation/attempt aggregates and compare-and-set release now use Drizzle while preserving their statement order and predicates; the query-only `checkDeployment` gate stays explicit SQL and unchanged. Nullable left joins retain unresolved attempts, and cancellation versions stay BigInt internally with exact decimal text at the original attachment/recovery interfaces. No transaction, retry, checkout, dispatch order or authority rule is added by this mapping layer.

`apply.ts` revalidates bytes, command/build/deployment, source ownership, cancellation version and selected recovery under ordered target → source → run locks. Each Part/location precondition read and stock create has an immutable committed request intent. Failed/lost COMMIT ACK propagates without a send. After intent, health/witness checks precede a single physical HTTP call. A known local refusal before dispatch may commit `proven_not_sent`/`none`; a crash with only an intent is unknown. Already authorized/in-flight work can finish after cancellation/connection loss; no subsequent request is authorized. T04 owns command-level semantic idempotency around cancellation/recovery selection; a later distinct cancellation version revokes older recovery selections.

The transport uses core Node HTTP with no proxy discovery, pooling, retry or redirect following. Native Fetch was rejected because an observed HTTP421 implicitly replayed a POST despite `redirect: manual`. The reviewed loopback alias protection is unchanged. Requests have a five-second transport deadline, and `response.ts` caps response bytes at 64 KiB with a separate five-second body deadline. Only complete HTTP201 stock identity, Part, exact quantity, location and barcode confirmation yields `confirmed`. A valid returned PK is retained even when other response fields are incomplete. Lost/malformed/redirected create outcomes remain unknown; error status alone is not a no-effect proof.

`snapshot` reports original run, per-operation certainty, `confirmedStockIds` and all trustworthy `attributedStockIds`. It is a journal summary, never retry permission. `verifyKnownStock` is an explicit original confirmed-output GET, retaining a committed intent/result/receipt and using only a read closure. Matching, consumed/changed, missing or unavailable receipts never authorize replacement and never rewrite the original effect. Unknown creates cannot be adopted merely by finding matching-looking stock. T04 owns actor/object access before calling these internal seams and public safe DTO/error mapping; no browser API is added by T03.

## Reproducible checks

From the repository root, pinned `pnpm test:intake`, `pnpm db:intake test`, `pnpm db:intake test:process`, `pnpm typecheck` and `pnpm contracts:check` exercise the public module seams, PG constraints/permissions, real TCP COMMIT-ACK loss, actual killed/surviving processes and owned HTTP. Follow the service ledger before running database tiers. `tests/fixtures/inventory-fake.ts` persists wire requests, stock and fault controls in owned PG, retains them across listener restart and does not stand in for production persistence. Independent literal request bodies/counts/PKs distinguish duplicate creation from a merely successful status. These are real PG/process/HTTP with a deliberately controlled inventory fake, not real InvenTree or a T04 end-to-end browser flow.

## Additive retained attachment children

`media-plan.ts` adds `bench-media-plan/1` and `owned-fake-media/1` without reinterpreting
stock-v1 bytes. Its supporting evidence and explicit attachment destinations are sealed
and pinned inside original approval reservation. No current media pointer can reconstruct
missing approved scope. Before any stock request, apply checks every supporting blob.

`attachments/attachment-apply.ts` and its journal/state/recovery helpers use the same physical supervisor,
external witness and source guard as stock. Each attachment read/write has its own committed
intent. Confirmation requires exact downloaded bytes and stock/artifact identity. A lost ACK
is unknown until explicit supported verification. A positive no-effect receipt permits only
selected original-run attachment repair; the stock loop is skipped. Historical confirmation
survives later removal and never grants replacement authority. The qualified protocol is an
owned persistent fake, not an InvenTree API compatibility claim.

## Additive supported effects

`effects/effects-plan.ts` adds `bench-effects-plan/1` and `owned-fake-effects/1` beside the stock and
media plans. Migration `0010_supported_effects.sql` adds the effects journal, Part identity
and transfer tables, and the immutable triggers and projection events those rows use. Legacy
stock and media bytes stay on their own versions. `applySupportedEffects` only orchestrates:
`effects-journal` commits one intent, result, effect or assessment; `effects-request` sends
at most once and checkpoints; `effects-body` builds the create payload; `effects-preconditions`
completes catalogue reads; `effects-evidence` attributes every trustworthy PK. Part
attachments go through `applyPartAttachmentEffect`. Guard reads, exact cancel-version aggregates
and source-hold updates use Drizzle on the same caller-owned client.

## Supervised record creation

`bench-effects-plan/2` (build `bench-effects/2`, capability `owned-fake-effects/2`, its own
supported-effects manifest) adds `create_location` and `create_company` beside the `/1`
effects; `/1` decode, bodies, manifest and recovery are unchanged. A deployment row and its
runner run one build, so retained `/1` runs keep their `/1` deployment. Both new effects derive
from typed draft bindings keyed by the stable `draft_id`, have no dependencies and run before
any Part or stock step. A new location's parent is an existing observed PK, re-read before its
create. A stock line takes either an observed location or a `locationOperationKey`, never both,
and resolves that PK only from a confirmed single-PK create that no inspection found missing,
changed or unavailable; every new
location must be consumed by a stock line. A company is a standalone output (`is_supplier: true`,
`is_manufacturer` from the draft) with no supplier-part links. An optional logo is plan evidence
sent as the company `image` in one multipart create, confirmed only when the output carries an
image. Migration `0016_record_effects.sql` admits the capability and kinds and adds
`executor_record_identity`; a later run of the same source reuses a confirmed, verified output
by draft identity and never creates again. New stock waits while its new location, or any
reused location or supplier, is unconfirmed or has failed an inspection; inspecting existing stock
still runs. A lost or malformed create stays unknown under the
original operation; only the existing explicit `verify_effect` of an attributed PK can confirm
it, and nothing ever searches by name. Transport record creates require `/2` on an owned
loopback target.

A new Part is one `POST /api/part/?tags=true` whose body is name, category, the approved tag
names and `copy_category_parameters: false`. Extra observed tags still confirm. Missing
requested tags, blank names, control characters, names over 100 characters, more than 32
names and ASCII case duplicates do not. Non-ASCII names compare exactly. An existing Part is
read, not patched. A lost Part acknowledgement stays unknown and blocks another create.
Consumed or deleted stock can be verified and cannot authorize a replacement. Unconfigured
media cannot carry evidence, lot attachments or Part attachments.

These checks use the owned inventory fake. They do not prove a live InvenTree mutation.

## Part images and gaps fills

`bench-effects-plan/3` (build `bench-effects/3`, capability `owned-fake-effects/3`, manifest `bench-effects-capability/3`) admits every `/2` effect and adds three kinds; `/1` and `/2` bytes, digests, manifests and behaviour are unchanged, and their readers refuse `/3`. `effects/stage-effects-scope.ts` validates the new scope and derives its effects; preparation calls `supportedPlan` and then `encodeExecutablePlan` to encode the plan and validate it with the decoder used by approval and apply.

- **`part_image`** sets the image of a Part created earlier in the run (it depends on that create) or of an existing Part, as one multipart `PATCH /api/part/<pk>/`.
- **`datasheet_fill`** adds a retained PDF as a Part attachment commented "Datasheet" on an existing Part. The Part's `link` is never touched.
- **`parameter_fill`** creates a key parameter the Part has no row for, or fills one existing row whose value is empty (`PATCH /api/parameter/<pk>/`). An update needs that row to be the template's only row: a populated row for the template refuses it as `parameter_filled`, and a second empty one as `parameter_present`.

Each carries the value it expects to be missing (`expected`). Just before the write the executor re-reads it with journalled reads: the Part (`get_part`, for its image), its attachments (`list_part_attachments`; the spec counts an attachment commented "Datasheet", and the executor counts any comment starting "Datasheet", case-insensitively, as the importer's own check does, which can only refuse more) or its parameters (`list_part_parameters`), one page of up to 100 rows decoded with Match's strict scoped list decoder (`decodeMatchListPage`), so a row of another Part or another model (a parameter must name `part.part`, an attachment `part`) makes it malformed. A row found on that page proves the field filled. Absence is proved only when that one response holds every row its count states: offset pages can shift between requests, so a longer list can't prove a datasheet or row absent and is treated as incomplete. A field found filled is recorded in `executor_supported_conflict` (migration `0053`) against the read that found it; nothing is sent, the effect stays `none` with its `conflict`, offers no recovery, and the run's other steps continue. An unreadable or incomplete re-read stops the run as a catalogue read does. InvenTree has no conditional update, so a write landing between that re-read and the request can still be overwritten; the manifest states this window, and it is accepted rather than prevented.

Attachment reuse is scoped to the target, original import source, resolved Part and content digest. The selected version stays in the approval and read receipts. The original upload supplies the artifact key and expected comment for metadata and byte verification. Stage-effects runners can reuse an upload across Capture subjects or versions. Earlier runners require the original transfer key, so preparation blocks an incompatible reuse before reserving stock. An earlier datasheet conflict and an upload awaiting confirmation produce distinct preparation issues.

An update is attributed to the record it was sent to even when its response is lost, and nothing is ever resent. A parameter create or update is confirmed by its response only when it names the row's Part (`model_type` `part.part` and `model_id`), template and value, and for an update the row it was sent to; otherwise, or when the response is lost, it stays unknown until `verify_effect` reads that row and finds the same Part, template and value. A Part image is a file: it is confirmed only when the image the Part's `image` field names, downloaded from same-origin `/media/part_images/` (`readPartImageFile`), has the approved version's bytes and hash. The executor checks it right after the upload; other bytes, or a lost download, leave it unknown for `verify_effect`. A datasheet follows the Part attachment rules: it is confirmed only by a downloaded-bytes check of its retained remote PK, so an upload interrupted after its PK is retained settles through verification, while one whose response is lost before the PK is retained stays unknown, is shown for manual inspection in InvenTree and is never uploaded again. A `/3` stock line may carry up to eight stock attachments, each a distinct version, under the same 64-version evidence and byte limits for the plan.

The transport sends the new kinds only through `sendPartImage`, `sendDatasheet` and `sendParameterFill`, each refused before any request without `owned-fake-effects/3` on an owned loopback target; location and company creates accept `/2` or `/3`. A runner serves one build, so a `/3` plan is refused by a `/1` or `/2` deployment at reservation and by an earlier runner before transport.

## Effects cutover and read-only verification

A target keeps one earlier deployment and may gain one `/3` deployment (migration `0065` replaces the per-target and per-origin uniqueness with one of each). An origin still serves one target: a trigger refuses a deployment of either build on an origin another target's deployment uses (`deployment_origin_bound_to_another_target`). Owned deployments use one spelling of the loopback, `http://127.0.0.1:<port>`, so `[::1]` or `localhost` can't name the same listener as another origin: the trigger refuses other spellings (`deployment_origin_not_canonical`). A deployment retained from before `0065` may still spell its origin another way; the trigger compares it by the listener it names (`executor_origin_listener`), without rewriting it, so a new deployment on that listener under another target is refused too. A retained `[::1]` deployment still drains and verifies on its own runner: the runner configuration and the transport's owned-mutation check accept the literal `127.0.0.1` and `[::1]` loopbacks, and apply and read-only verification send only to the deployment row's exact origin (`requireRunProfile`), so a runner can't reach a canonical deployment through another spelling. `cutover.ts` moves its writes in two trusted steps, neither of which writes the external activation:

1. **Fence** (`fenceEffectsCutover`, under the target lock): records the `/3` deployment as the target's cutover. From then on reservation refuses an earlier-build plan with `earlier_build_fenced`; an approval that already committed still replays. Until the switch, a `/3` plan for a target that also has an earlier deployment is refused at reservation (`cutover_not_switched`, the writer's own rule in `cutoverWriterRefusal`), and Review and preparation configured with that `/3` deployment report `effects_cutover_pending`. Earlier runs keep their own runner, so retained commands still settle with their approved bytes and recovery authority.
2. **Switch** (`switchEffectsDeployment`, wrapped by `review/cutover.ts`'s `switchManualEffectsDeployment` with the manual dispatch reader): under the target lock it refuses, naming each blocker, while an earlier run is queued, has a running dispatch or a queued one that selects more than verification, still offers a write (`resume_effect`, `repair_attachment` or a stock resume), or is uncertain about an effect with several attributed records; and while the host writer claim exists in the target's claim directory, which lasts until the supervisor has reaped its child. The caller passes no directory. While an earlier deployment exists and no claim location is registered, the switch refuses (`claim_location_unbound`): a writer started by a binary older than the registration leaves none. The trusted `bindEarlierClaimLocation` (`cutover-bind.ts`) then names the earlier deployment's gate, which must hold that deployment's own activation; it reads the activation and never writes it. That check is direct, not the projected run state. An earlier run left unknown with no attributed record, which nothing can settle, is retired in `executor_run_retirement`: its journal and source history stay and keep blocking the lot. A run that offers only verification doesn't block.

After the switch, trusted provisioning replaces `activation.json` in the same gate directory with the `/3` deployment's. The writer then needs both keys: `ExternalGate.check` also calls `requireCutoverWriter`. While a target has deployments of two builds, only one of them writes: the earlier build until the switch is recorded, and the cutover's `/3` deployment only after it, even with a matching activation and with no cutover recorded at all. A target with a single deployment needs no cutover. Selecting a write recovery for an earlier run is refused once the switch is recorded.

The host claim of both builds lives in one directory per target. `executor_target_claim` (migration `0065`) records the real path of the first gate a writer passes for the target, before its first request; `ExternalGate.check` refuses any later writer, of either build, whose gate is elsewhere (`writer_claim_location_mismatch`), and the switch checks the claim there. Two independently provisioned gate directories therefore can't hold two claims for one target, and a wrong path can't hide the earlier writer's claim from the switch.

`verification-entry.ts`'s `verifyEarlierRun` serves an earlier effects run's `verify_effect` and `verify_attachment`, and a retained media run's `verify_attachment`, after the switch. A media run's stock is never re-run there; the run settles as the write path settles it. It keeps the run's build, approval and journal and, before any intent or request, refuses a profile whose origin, target or context is not the run's retained deployment's (`apply_profile_mismatch`, the write path's own check). It journals each read intent before sending, and holds no host claim, advisory connection or activation. Its transport refuses every send and it has no witness to write, so it cannot dispatch a mutation. A runner configured with `verifyOnly: true` for the earlier deployment runs it in process for verification dispatches and marks any other dispatch interrupted (`verification_only_runner`). Activating a `/3` deployment for a live target, and the configuration that does it, are later work.

Attachment journal/state/recovery reads and writes now use explicit driver mappings, preserving nullable left joins, exact cancellation strings, Buffer receipts and response-size bigints. A shared cancellation-version reader performs the same one aggregate at each original call site. The two internal attachment readers accept the actual Pool/PoolClient types their existing callers already supply; no public command or transaction authority changes. Dedicated writer-session ownership and its query-only deployment check are unchanged.
