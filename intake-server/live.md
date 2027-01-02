# Projection consistency

**Purpose** — Maintain a scoped live stream across reconnects and projection failures.

**Include** — Implementation constraints on event topics, stream ordering, subscription reconciliation and recovery.

**Exclude** — Read [server architecture](ARCHITECTURE.md) for transaction ownership and [operations](operations.md) before restoring a running instance.

## Live projections and operational recovery

The web-only `live/` owner installs a versioned same-origin WebSocket projection channel with first-frame development authorization, scoped commit-ordered cursor hints, bounded catch-up/reset, heartbeats and connection/buffer limits.
It never receives an inventory transport or command closure. Existing repeatable-read snapshots remain truth. `review/events.service.ts` publishes manual dispatch/cancellation decisions last in their domain transaction, including supervised completion; failed publication cannot authorize another physical attempt.
The frontend pauses routine polling only while a validated live channel is healthy, reconciles reads on reconnect/focus and preserves drafts and pinned domain identity.
HTTP command revisions, keys, acknowledgements and uncertainty semantics are unchanged.

Every batch-stream event has a kind from `live/topics.ts`, each mapped to the topics it changes: `capture`, `media`, `processing`, `review`, `sessions` or `status`.
`appendEvent` accepts only those kinds, and tests check the literal kinds at every call site and the kinds the installed triggers write.
A write that changes Processing state (an attempt, job, mode or proposal) emits `processing_changed`, even when it also changes a session; `session_changed`, `session_inbox_changed` and `session_slot_released` are for writes that change only session, slot, inbox or outbox rows.
A status line appends `session_status`, whose payload names its outbox row (`batch_id`, `session_id`, `seq`), and every `latest_status` read carries that `seq` (the failure summary keeps its older shape without it).

Under `bench-intake-live/3` `LiveSubscribe` carries no `batch_id` (streams are ordered by `updated_at DESC, id DESC`, up to 100, with no `live_batch_unavailable`), each `ready` cursor names its batch, and a stream leaving a subscription that stays authorized gets one replacement `ready`.
Each `changed` frame carries the topics of its window's committed kinds, read from the replay query; a window that is too long, not contiguous or holds a kind with no mapping goes out as a reset naming every topic.
Before a `changed` frame go the window's `progress` frames (`live/progress.service.ts`), one for each session whose status lines it announced. Each has the session's newest line with its outbox `seq`, the history position of its lowest line in the window (`min_sort`) and short summaries, eight in all.
`progress_count` counts them. `status_covered` is true only when every line the window announced was found in this batch and its session was sent; otherwise the browser reads the lines. They are for display alone and never stand for a read.
The browser checks each `changed` and `progress` frame against the binding its own socket's `ready` gave the stream and refuses a repeated sequence.
A replacement `ready` on the same socket counts as a coverage loss, since it can drop a stream or move one past a window no `changed` frame described, so no read proven before it lets a revisionless command through.
A `changed` frame marked as a reset names every topic, which the contract enforces. A pass also reads the scope's agent settings revision in the heads' snapshot (`agentSettingsRevision` in `agents/settings.service.ts`).
When it differs from the one the socket's last pass read, and the pass sends no `ready`, the socket gets an `agent_settings` frame carrying that revision alone: no batch stream records a settings save, so this is how another tab's save reaches a page.
The browser treats it as a `changed` frame. The browser still reconciles every reconcilable read on every hint. The topic table is for targeted reconciliation: so that a `sessions` event can later refetch only session and Processing reads, a test keeps capture, media, records and review reads off the session tables (a session history's photo-view image, served by immutable outbox sequence, is the one exception).
Records reads Processing for its proposals inside its own snapshot with `processingSnapshot(..., { sessions: false })`, which reads no session table and leaves out session state, status lines and questions; a PG test holds those tables locked while Records is read.
Attention reads through the same reader (`withProcessing`), which keeps the session questions it needs. Neither asks how a session goes on (`continuations: false`), which would run the runner's checks for each session. A transaction that publishes to several streams takes their heads in stream-ID order (`inStreamOrder`).
A held slot's release appends one event after its compare-and-update: the interruption's own kind when it changed the session, otherwise `session_slot_released`.

Each projection pass runs through `live/projection-gate.service.ts` on its own one-connection pool, within a 5 s deadline from joining the queue.
Passes queue in the process, not in `pg-pool`: a pass whose socket closes or whose deadline passes leaves the queue, and a checkout that completes after that is released without a transaction.
An aborted pass sends no further query and no `COMMIT`, cancels the running statement and sends no frame; a `COMMIT` already sent may still complete, which is harmless for a read-only transaction.
One 1 s budget from the abort covers every phase, `BEGIN`, `COMMIT` and the rollback included. A pass whose statement settled sends `ROLLBACK`; one whose statement was cancelled or is stuck sends none and discards the connection, which ends its read-only transaction (the cancel could still reach a next statement).
A connection whose rollback misses the budget is discarded too. A missed deadline closes the socket with 1012 at once, without waiting for that cleanup, and an aborted pass sends no frame.
The web role's ten connections are four for HTTP, one for projections, one for health fences, one for credential command replies, one holding those commands' in-flight locks, and two for the Match sweep's own pool (one listening for commits, one for its work); the projection session's `application_name` is `intake-live-projection` and the sweep's is `intake-match-sweep`, so `pg_stat_activity` tells them apart.
Every response names the database history in `X-Intake-History`: the `history_identity` row read once at startup (`operations/history-identity.service.ts`), or `none` without a database, after which the frontend sends no writes.
Bootstrap reports it as `history_id` and every `ready` carries it. The CSRF hook refuses a write whose `x-intake-history` is missing or names another history as update-required, like an unsupported client level; legacy operator chat without `x-intake-history` is let through marked outdated (`markOutdatedWrite`) so its route replays only an exact receipt, while an explicit history mismatch is refused in the hook.
A head below the cursor a socket last sent goes out as a replacement `ready`, never a `changed` frame.

`operations/` owns read-only schema compatibility/readiness, private exclusive archives and quarantined restore. Startup refuses an incompatible migration set; it never migrates or discovers credentials.
Backup requires independently disabled apply and no retained physical claim, locks the same-database application/scheduler tables, exports a consistent snapshot and verifies retained blobs.
Restore only accepts a fresh empty owned destination, validates hashes/version/store identity and stays disabled. It rotates `history_identity` before committing, so tabs from before it are refused writes.
Runtime config credentials and independent activation/witness/claim state are excluded. Preserving external witnesses is essential: an old backup missing a later remote-create intent cannot become fresh replay authority.
No retention deletion, witness cleanup, role credential export or automatic activation is implemented.
The [operations instructions](operations.md#coherent-archive-and-quarantined-restore) describe installation, limits and recovery.

## Read-only inbox projection

`inbox/projection.service.ts` composes owning Capture, operator review, Processing, media and manual-run read seams in one read-only repeatable-read transaction for `/api/v1/inbox`, and also serves `/api/v1/inbox/identities` (`CaptureList`, ten-row limit) backed directly by `listCaptureBatches` without workflow enrichment for progressive inbox rendering.
The existing configured-development access gate protects both endpoints. Scoped title search and archive inclusion run before the ten-row page limit; offsets are bounded decimal query strings, and title matching treats SQL wildcard characters literally.
`/api/v1/batches` retains its compatible summary response and adds the same optional search/archive/offset query fields.

The inbox reuses exact operator review/dependency rules, original-run snapshots and ready original media previews; it sends no target requests.
Each batch also carries its step counts from the processing snapshot (`processing/steps.ts`), its evidence counts by original media type when media is enabled, and `possible_duplicates` from the capture snapshot's observations.
Processing counts reuse the configured destination snapshot, including dependency currentness and logical question supersession; they establish neither answer authority nor physical runner availability.
Each subsequent command still verifies its own current context. The composer never imports sibling SQL. Its bounded per-batch work reuses the full review projection; this is one browser request per page, not a claim of constant query cost or a throughput improvement.
No migration, production grant, schema authority or execution policy changed. The manual test fixture adds two SELECT grants for Processing observations; the no-job path uses only the job probe; production full application provisioning already supplies them.

## Batch attention read

`attention/` serves `GET /api/v1/batches/:id/attention` (`BatchAttention`): the badges and need-you items for one batch's tabs.
`reader.service.ts` reads the same processing, operator review, manual workspace and records projections the screens use, and `projection.ts` derives from them, purely: open questions and failed or interrupted attempts (routed to their Processing step), open problems an agent flagged on a lot neither approved nor excluded (routed to that problem in Review), lots to check, lots changed after review and lots needing an answer (not excluded, with an open question on the lot or its Part, as Review's Needs answer filter), decisions, and failed or uncertain runs.
Decisions are the records waiting for a choice in the records read (a Part, a lot's quantity, a location), once per record and routed to that record in Review › Records, so the badge matches the Records counts; status issues such as an earlier approval or an archived batch are not decisions, and approved lots count nowhere in Review except among the lots needing an answer, which follows the filter.
Items stop at 200, shared between the groups in turn so a long one can't hide another, while the counts, including the per-step Processing counts, stay exact. The per-step counts are the header read's (`countStageWork`), and the Processing counts also give the batch's live `lots` and whether it is `paused`.
All of them are read one after another in one `readTransaction`, so they share a snapshot, ask what they have in common once and hold one of the web pool's few connections. A page rereads its summary after each live change, so never read them side by side: that leaves commands waiting for a connection.
The route is registered only with a database. Invalid IDs are 400, an unconfigured development setup is 503, and capture or processing failures map to "Batch attention is unavailable."

`GET /api/v1/connection-status` also reports `target.kind`: `owned_test` when the development stack runs the owned mock inventory (the launcher passes `INTAKE_TARGET_PROFILE=fake` to the API), otherwise `configured`. The browser shows the former as "Test InvenTree".
