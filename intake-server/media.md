# Retained media

**Purpose** — Preserve evidence integrity when changing media workers or attachments.

**Include** — Implementation constraints on decoder admission, storage, derived views, figure rendering and removal.

**Exclude** — Read [server architecture](ARCHITECTURE.md) for transaction ownership and [operations](operations.md) before restoring a running instance.

## Retained media and additive attachment execution

Photos, figures and rendition backfill reserve capacity at the decoder owner before acquiring a durable work claim. The owner accepts the pinned image on a private Unix socket.
An unactivated offer expires. Activation holds a single-use lease through source staging, child exit and publication, and a lost socket cannot release capacity while its child is running.
The checkout-independent direct development owner uses the same dispatcher. A kernel-held SQLite writer lock elects the local owner; SQLite stores no job data.
Each decoder still publishes against its own retained version under the existing batch lock. Browser uploads continue to use the last acknowledged revision.

The supervised media drain gives its primary worker a turn for figures and backfill between photos, and an optional second worker handles only photos.
Stop signals finish active work before closing the database pool. See [host media deployment](../tooling/deployment/release.md#packaged-media-decoding) and the [qualification workload](tests/qualification/README.md).

Capture accepts optional retained JPEG/PNG/PDF evidence. An explicitly configured private root
binds to an immutable DB store UUID. Wrong DB/root identity or an unmarked nonempty root
fails closed. Raw uploads are bounded; authorized receipts distinguish retention from
readability. Originals remain unchanged and only generated PNG previews are inline.

Each ready page also has display-only WebP renditions (`thumb`, `card`, `view`) in
`media_preview_rendition`, keyed by preview and size. The decoder writes them in the same
decode and transaction as the page, sized by the shared `renditionDimensions()` in
`@invimport/contracts/media`. The full PNG page stays the coordinate system and the only crop
source. Rendition blobs are positive GC references, and every role that reads `media_preview`
also reads them.

Reads list each image's `sizes`, smallest first and ending in the full image, so a client never repeats the sizing rule.
They are the sizes expected from the dimensions, not the rows stored: a rendition still missing is answered with the full page.
Observation regions list none, since `imageSizes()` gives them from the region.
History's photo views are recut and cached by size beside the region crops, in `media/region-crops.ts`.

Pages decoded before renditions existed are upgraded by `media/backfill.service.ts` when the worker is
idle (`mediaWorkerStep` runs a waiting decode first). It renders from the retained page PNG
through a `media-renditions/1` decoder input, never from the original. Attempts live in
`media_rendition_backfill`: one live claim per preview, an advisory lock and an eligibility
recheck before each claim, owner-checked publication, abandoned-claim recovery, backoff and a
three-attempt cap. A typed `BlobCorruptError` or a decoder `malformed` result is a permanent
skip; any other failure is retried. Selection is scoped to the worker's actor, target and
context.

Media queries use typed Drizzle declarations through the original transaction client.
The media-owned search-path fence precedes initial capture authorization and reads;
foundation transaction behavior is unchanged. The decoder claim uses Drizzle's explicit command-only `FOR UPDATE OF`/`SKIP LOCKED`; GC positive references
and immutable pin authority remain explicit SQL. Decoder publication and human edits share
the media exclusion before sorted digest locks. Collection never acquires batch locks
following a digest lock and cannot unpin or delete retained history.

Decoding is an explicit one-command worker in a pinned local Linux container with native
memory/CPU/PID/tmpfs/time bounds, no network and no host mounts. The program it runs is the
`@invimport/media-decoder` workspace package (`media-decoder/`); this server keeps the runner,
output parser and worker, and imports only the decoder's protocol. No decoder or inventory
apply starts from web import. Source/derived hashes, normalized coordinates and immutable
recipe versions are retained. A crop drawn in Capture is a rotated region: the selection turns
while the source remains fixed.

Workers reserve a decoder slot before claiming a command. A full dispatcher leaves new work unclaimed. If a dispatcher explicitly refuses an already claimed decode as busy before execution, the worker records a deferral under migration `0041` and the version stays queued.
The claim takes the oldest command that is unclaimed or deferred; taking a deferred one deletes its deferral under the command's row lock, and a worker that finds the deferral already gone takes nothing.
Any other failure still ends `interrupted`, which is never replayed. A one-shot worker run that defers says so, and the next run takes the command.

An effects plan seals its evidence and the file destinations chosen for it, under one approval and
run. Every file is read from the store before the first request. An upload is confirmed by reading
the attachment and its bytes back. One whose outcome is unknown is never sent again: it is checked
when InvenTree gave its ID, and otherwise waits for the operator's answer. One proven not sent can
be resumed. No recovery of a file creates stock. Check [deployment capabilities](src/execution/ARCHITECTURE.md#designated-targets) before enabling any effects.

### Question figures

An agent's question may carry up to five figures, each a view of a delivered evidence page (`bench-intake-view/1` in `@invimport/contracts/media`: a region of the page preview, quarter turns and straightening of at most 15°).
The decoder renders a view from the retained page PNG with `render_view` (`media-view/1`), never from or into the original; `viewLayout` in `contracts/src/media-geometry.ts` is the one geometry the decoder, the server and the frontend share.
Marks are drawn into a separate PNG only for an agent's preview; the operator's WebP view and thumbnail never have them.

Migration `0038` adds `processing_figure_render`, one durable request per operator view (keyed by its recipe digest) or per marked preview (recipe and marks digests), and the immutable `processing_question_figure`, each stored question's figures in order.
The `ask` transaction writes both and notifies `processing_figure_render`. `media/figure-renders/figure-renders.service.ts` owns the queue: a claim takes a lease (`RENDER_LEASE_MS`), an expired lease is claimed again, a request that fails three times or that the decoder calls `malformed` settles `failed`, and every settlement publishes `processing_changed`.
Outputs are blob store blobs, positive GC references through `blobReferenced`, and not evidence versions.

The supervised consumer `media/render-worker-main.ts` (`figure-render` in `tooling/deployment/host-media.compose.yaml`) runs under the media role with the dispatcher socket, woken by the notification and polling every second.
Managed `pnpm dev` runs the same step in its existing media child through the local launcher. Its sweep deletes preview renders a day after they were last asked for (`requested_at`, which an identical preview refreshes), view renders no question references and a removed version's previews.
A removed version's view that a question shows goes back to the queue with no outputs, lease or spent attempts; the claim skips a request whose photo is removed, so it renders again only once the photo is restored.
Removing or restoring a photo holds its batch's media revision lock, so the claim and the requeue decide under that lock too, and neither waits for a lock to choose its work.
The claim takes the first render in queue order that no other consumer holds, outside batches it found being edited, then tries its batch's lock and checks the photo again; a rejected candidate is rolled back to a savepoint, releasing its locks.
Settling an exhausted request as failed appends to the batch's event stream and can wait for another writer there. The requeue runs a batch per transaction after the deletions: it tries the batch's lock, skips a render being settled, and rolls the batch back if a blob lock it needs is taken, leaving each for the next sweep.
The deletions take no batch lock and can wait for a settling render's row and blob locks. The sweep's deletions take no batch lock.
A render claimed before a removal may still finish; if it is a question's view and its photo is still removed at the next sweep, that sweep returns it to the queue.
The sweep records the blobs of what it deleted or requeued in `processing_figure_blob_release` under each blob's lock, and collects each released blob once it is a day old.
The blob's `media_blob` row is immutable and stays; the backup archive skips a row whose file is gone when nothing references it, and still fails for a referenced blob with no file.
When the dispatcher is busy, the worker leaves the render eligible without spending an attempt. The supervised drain checks for photos before servicing another figure.

The Processing read gives each `/2` question's figures a state (`processing/questions/question-figures.service.ts`): `removed` for a removed photo, otherwise `preparing`, `ready` or `failed` from its view render.
`GET /api/v1/batches/:batchId/processing/sessions/:jobId/questions/:questionId/figures/:index/:size` serves the `view` or `thumb` WebP under the session history's scope, 404 for an unknown figure or a removed photo and 409 while it is preparing, after it failed, or once its view is no longer kept.

### Images crops and confirmed images

An Images session's `images/1` crops (recipe `/2`, `bench-intake-view/2`) are rendered for review through the question figures' queue: each crop is a view render keyed by its recipe digest and kept while `processing_proposal_image` (migration `0048`) names it.
`GET /api/v1/batches/:id/processing/images` returns each lot's proposals with their crops' render states and the lot's confirmed images, and `GET /api/v1/batches/:batchId/processing/images/:proposalId/crops/:index/:size` serves a rendered crop under the batch's scope.

The operator confirms with the media edit `select_images` (`media/image-selections/image-selection-edit.service.ts`): each recipe `/2` must name a present, ready original of the batch with its digest and page size and fit its page; it becomes a derived crop through `media_derivation` and a decode command, reusing a queued or ready derivation of the same recipe.
The set is appended to `media_image_selection` and its items (one Part image, up to eight ordered stock images); the latest row is the lot's current set, and an empty row clears it.
The media worker derives a recipe `/2` as the decoder's lossless PNG crop. Removing a photo writes a new set without its crops for each affected lot; restoring it keeps them cleared.
Preparation seals a lot's confirmed images into its plan (`review/stage-plan.service.ts`): each stock image becomes its own stock attachment, up to eight per lot with its ordinary attachment selection, and the Part image becomes one `part_image` effect for a Part the run creates or for an existing target that pass 3 read as having none.

### PDF page extracts

The media edit `derive` also cuts one run of up to 30 pages from a retained PDF. The cut is a derivation like a crop, with recipe `pdf-page-extract/1` naming the range and the source's digest, and a queued or ready one of the same range is used again. A failed one keeps its reason (`media_decode_result.reason`, migration `0100`), which Capture explains.
An extract is a PDF version of its source's evidence, so it can be selected wherever a PDF can. `isUsableVersion` (`@invimport/contracts/media`) is the one rule for that: a ready version, or an original PDF the decoder opened but has too many pages to preview.

### Fetched datasheets

`POST /api/v1/batches/:batchId/media/datasheets` (`media/fetch/`) retains the PDF at a lot's current Research datasheet address. The request names the lot and the address, which must be the current one before the fetch and again after it.
The fetch keeps Research's source policy: a public address, no redirect, and limits on size and time. It also refuses the app's own and InvenTree's origins. Each refusal has a reason the operator can act on.
A reply is judged by its bytes: a web page is refused by its type, and anything else unless it starts as a PDF, whatever type it was served as. The PDF is kept with its address and time (`source_url`, `fetched_at`). It is then decoded like an upload. It isn't linked to the lot, since new input would run the lot's agents again; the lot's record shows it. Nor does it wake Examine's lead until the operator links or groups it (`media/lead-evidence.ts`, and `leadEvidenceSql` for queries).
Every host the app protects is looked up first. When one gives no answer the fetch is refused with `datasheet_check_failed`, and the log's `datasheet_protected_host_unresolved` names it.
The route holds its connection open past the server's 10 s limit on a silent one (`api/hold-connection.ts`), for the fetch and 20 s more. The browser waits 10 s longer still.
A fetch goes on when the browser has gone. The same command sent again fetches again unless a copy is already kept, and then answers with whichever copy was kept first, even when its own fetch was refused.

### Field-question figures

An Examine record's question material may carry figures for each doubtful field. `publish` checks them as `ask` checks its own, stores them in `processing_proposal_figure` (migration `0085`) by record, field and index, and queues each as a view render keyed by its recipe digest.
NOS signals never ask, so their figures are checked and then neither stored there nor rendered.
The sweep keeps such a view while a row names it, and queues it again after a removed photo comes back, as it does for a question's. A field question shows each stored figure with its render state and leaves out one whose photo was removed.
`GET /api/v1/batches/:batchId/processing/proposals/:proposalId/figures/:field/:index/:size` serves the `view` or `thumb` WebP under the batch's scope, 404 for an unknown field or figure or a removed photo and 409 while it is preparing or after it failed.

### Removed evidence

Migration `0031` adds append-only `media_evidence_removal`: one row per remove or restore of an evidence item, under the media revision and actor.
An item's latest row is its state, and no row means present. Bytes, versions, notes, links and history are kept; the immutability trigger refuses UPDATE and DELETE.
`media/removal/removal.service.ts` owns the state reads and `media/removal/removals.repository.ts` owns `versionRemovedSql`, the SQL check other modules use; `media/removal/removal-edit.service.ts` owns the `remove` and `restore` edits that `media/edit.service.ts` dispatches.

`remove` refuses an item an approval pinned (`media_removal_refused`), clears every attachment selection of its versions with an `unset` row, and calls `evidenceRemoved` in `processing/currentness.service.ts`.
That marks `evidence_removed` on every current session proposal citing or relying on one of its versions, an observation on one of them, or one of its evidence notes, wherever the proposal names it (its sources, any catalogue value's sources or `relies_on`), cascades to proposals built on those, and sends revision notices keyed by the removal revision to the proposals' sessions, the Examine lead and the fed lots' Research and Images sessions. The lead's notice names only the files that are its own or that it knows of: it has them, or was told they were removed. So it isn't told of a fetched datasheet nobody linked or grouped.
`restore` refuses an item that is not removed, returns it ungrouped when its group was retired, keeps cleared selections cleared and stale proposals stale, and sends the lead each restored original, by the same rule (`toldToLead`), as an `evidence` notice keyed `restored:<evidence>:<revision>`.
Both are refused in an archived batch, and record `media_removed` or `media_restored` events.

`mediaSnapshot` leaves removed items and their derivations out of `evidence` and lists them in `removed` (label, first-page preview, each version's ID, kind and media type, so a value citing one still reads as a photo or document, and `position`, the item's index among all the batch's files in upload order, so clients number shared names over present and removed files alike), so every consumer built on it skips them: Processing inputs and their evidence notes, the Examine lead manifest, preparation and its `no_supporting_evidence` gate, records and operator review.
A media edit is answered with the operator's snapshot but retains only the revision it made, so a batch whose snapshot is over 256 KiB can still be edited, and brought back under a limit.
Removed items still count towards the 200-item capacity. The operator's snapshot (`operatorMediaSnapshot`, for the routes and edit responses) adds `pinned_by` (the earliest pinning approval, timed by its run's command), `lot_ids`, `sole_evidence_lot_ids` and `selected_attachment_of`, computed by `media/removal/removal-impact.ts` with the same supporting-evidence rule as Review.
`GET /media/removal-impact?evidence_ids=…` (`MediaRemovalImpact`) computes the same fields for several items removed together, so a bulk delete can name a lot that only their combination leaves without evidence. It also names the active lots that would lose a confirmed image cropped from one of them (`cleared_image_lot_ids`). The delete dialog reads it for one file too. `remove` carries what the operator confirmed as `confirmed_impact`. Under the Capture and media locks the command works it out again and refuses a difference with `impact_changed`, removing nothing, since a Capture edit can change it without moving the media revision.

Paths that read media rows directly check removal themselves. Edits acting on a removed item (`move`, `move_many`, `link`, `evidence_note`, `derive`, `select_attachment`) are refused with `media_evidence_removed`; `ungroup` also moves removed members.
`media/content.service.ts` serves a removed version only as its `thumb` preview, refusing its original, other sizes and observation crops, which also covers session fetches.
`requireEvidenceRegion` takes the media revision lock after the capture lock and refuses observations on removed versions; the capture snapshot's `evidence_observations` and the lead's `read_batch` view omit them.
The Examine trigger skips removed originals. Session tools refuse fetching a removed version and publishing a proposal whose sources or reliance name a removed version, an observation on one or a removed item's evidence note, with `media_evidence_removed`.
Approval checks the preparation's plan evidence before re-materializing it (`approval_evidence_removed`), and `lockApprovedMedia` refuses removed versions as defence in depth.
Batch-list evidence counts and thumbnails skip removed items. `grantMedia` gives every media role but GC read access to the new table, and `grantCaptureRead` gives capture readers it and `media_version(id,batch_id,evidence_id)`, for the snapshot filter.

The packaged media worker uses a private Unix socket to dispatch decode and rendition packets. The dispatcher owns the fixed container launch in `media/docker-decoder.ts`.
Admission and execution use the installation's immutable decoder image. The Compose overlay gives engine access exclusively to this dispatcher.
The API, media worker, coordinator and provider workers receive no engine socket. Local development routes workers through the elected local dispatcher.
