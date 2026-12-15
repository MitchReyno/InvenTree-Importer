import type { Clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { EventLog } from '#/events/log.ts'
import { keyedFailureRun, type KeyedFailureRun } from '#/events/failure-run.ts'
import {
  assertMediaLitViewRecipe,
  assertMediaViewMarks,
  assertMediaViewRecipe,
  type MediaLitViewRecipeDto,
  type MediaViewMarkDto,
  type MediaViewRecipeDto,
} from '@invimport/contracts/media'
import { strictJson } from '@invimport/contracts/json'
import { appendEvent, sha256, verifyBytes } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { sealed } from '#/processing/model.ts'
import { BlobStore, MIN_GC_AGE_MS } from './blob-store.service.ts'
import { lockBlob, tryLockBlob } from './blob-locks.service.ts'
import { blobReferenced, retainBlob } from './blob-reference.service.ts'
import { prepareMediaTransaction } from './transaction.ts'
import { tryLockMediaRevision } from './batches.service.ts'
import {
  countQueuedPreviews,
  deferFigureRenderLease,
  delayFigureRenderLease,
  deleteFigureBlobRelease,
  deleteSweptFigureRenders,
  insertFigureBlobRelease,
  insertPreviewRender,
  insertViewRender,
  leaseFigureRender,
  lockLeasedFigureRender,
  lockNextClaimableRender,
  lockRequeueCandidates,
  notifyFigureRender,
  requeueFigureRenders,
  selectDueBlobReleases,
  selectFigureBlobRelease,
  selectFigureRenderStates,
  selectPreviewRender,
  selectRenderPhotoRemoved,
  selectRequeueBatches,
  selectViewRender,
  settleFigureRender,
  settleRenderedPreview,
  settleRenderedView,
  type ClaimableRender,
  type PreviewRow,
  type ReleasedBlob,
} from './figure-renders.repository.ts'
import { selectPagePreview } from './previews.repository.ts'
export type { PreviewRow, ReleasedBlob } from './figure-renders.repository.ts'
import { DecoderDispatcherBusyError } from './dispatcher-client.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/** A render that fails this many times settles as failed. */
export const MAX_RENDER_ATTEMPTS = 3
/** How long a claimed render may run before another consumer may take it over. */
export const RENDER_LEASE_MS = 120_000
/** A failed attempt waits this long before it is claimed again. */
const RENDER_RETRY_DELAY_MS = 5_000
/** At most this many unsettled previews per session; beyond it a preview is refused as busy. */
export const MAX_PENDING_PREVIEWS = 20
/** Preview renders and their blobs are kept this long. */
export const PREVIEW_RETENTION_MS = 24 * 60 * 60 * 1000
/** Released blobs a sweep collects at most. */
const RELEASES_PER_SWEEP = 100

/** A question figure's view recipe, or an Images crop's recipe `/2`, which has no marks. */
export type RenderRecipe = MediaViewRecipeDto | MediaLitViewRecipeDto

export type FigureRenderRequest =
  | {
      recipe: MediaViewRecipeDto
      /** Present for a marked agent preview, absent for the operator's view. */
      marks?: MediaViewMarkDto[]
    }
  | { recipe: MediaLitViewRecipeDto; marks?: undefined }

/** The recipe's digest keys a view; a preview is keyed by its marks' digest too. */
export function figureRecipeDigest(recipe: RenderRecipe) {
  return sealed(recipe).digest
}

/**
 * Stores the render requests in the caller's transaction and notifies the consumer on commit.
 * An existing request with the same key is reused, so a view shared by two questions renders once.
 * Returns each request's ID in order.
 */
export async function enqueueFigureRenders(
  client: PoolClient,
  batchId: string,
  requests: FigureRenderRequest[],
  previewFor?: string,
): Promise<string[]> {
  const ids: string[] = []
  for (const request of requests) {
    ids.push(await enqueueFigureRender(client, batchId, request, previewFor))
  }
  await notifyFigureRender(client, batchId)
  return ids
}

/** How many times a view's enqueue retries when the request it conflicted with is swept meanwhile. */
const ENQUEUE_ATTEMPTS = 3

/** Stores one render request, or returns the existing request for the same output. */
async function enqueueFigureRender(
  client: PoolClient,
  batchId: string,
  request: FigureRenderRequest,
  previewFor?: string,
): Promise<string> {
  const recipe = sealed(request.recipe)
  const marks = request.marks === undefined ? undefined : sealed(request.marks)
  const purpose = marks ? 'preview' : 'view'
  for (let attempt = 0; attempt < ENQUEUE_ATTEMPTS; attempt += 1) {
    const insertRender = purpose === 'preview' ? insertPreviewRender : insertViewRender
    const inserted = await insertRender(client, {
      id: randomUUID(),
      batchId,
      versionId: request.recipe.source_version_id,
      page: request.recipe.page,
      purpose,
      recipeBytes: recipe.bytes,
      recipeDigest: recipe.digest,
      marksBytes: marks?.bytes ?? null,
      marksDigest: marks?.digest ?? null,
      sessionLineageId: marks ? (previewFor ?? null) : null,
    })
    if (inserted) {
      return inserted.id
    }
    const existing =
      purpose === 'view'
        ? await selectViewRender(client, recipe.digest)
        : await selectPreviewRender(client, recipe.digest, marks!.digest)
    // The sweep can delete the conflicting request between the insert and this read.
    if (existing) {
      return existing.id
    }
  }
  throw new Error('figure_render_enqueue_conflict')
}

/** How many of a session's previews are still waiting to render. */
export async function pendingPreviewCount(client: PoolClient, lineageId: string) {
  return countQueuedPreviews(client, lineageId)
}

/** A preview render's state; `gone` once the sweep deleted it, as for a removed photo. */
export type SettledPreview = PreviewRow | { id: string; state: 'gone' }

/** The current state of preview renders, in the order asked. */
export async function previewRenders(client: PoolClient, ids: string[]): Promise<SettledPreview[]> {
  const rows = await selectFigureRenderStates(client, ids)
  const byId = new Map(rows.map((row) => [row.id, row]))
  return ids.map((id): SettledPreview => byId.get(id) ?? { id, state: 'gone' })
}

interface ClaimedRender {
  id: string
  batch_id: string
  purpose: 'view' | 'preview'
  recipe: RenderRecipe
  marks: MediaViewMarkDto[] | null
  attempts: number
  owner: string
}

/** One rendered output the decoder returned, already checked against its header. */
export interface RenderedImage {
  bytes: Buffer
  width: number
  height: number
}

export type RenderedView =
  | { state: 'ready'; view: RenderedImage; thumb: RenderedImage; preview: RenderedImage | null }
  | { state: 'malformed' }

export interface ViewRenderInput {
  digest: string
  bytes: Buffer
  width: number
  height: number
  recipe: RenderRecipe
  /** Always null for a recipe `/2`. */
  marks: MediaViewMarkDto[] | null
}

export type RenderView = (input: ViewRenderInput) => Promise<RenderedView>

type RenderClaim = { kind: 'claimed'; render: ClaimedRender } | { kind: 'exhausted' } | null

/**
 * Claims the first claimable render in queue order that no other consumer holds; a request that
 * has used its attempts and lost its lease settles as failed instead. Removing or restoring a
 * photo holds its batch's media revision lock, so the claim takes that lock too and checks the
 * photo again under it: a photo removed before the claim is never rendered. Choosing a candidate
 * never waits: a render another consumer holds is skipped, a batch being edited is passed over
 * for the next render in another batch, and a rejected candidate's locks are released before
 * the next is tried. Settling an exhausted request as failed appends an event to the batch's
 * stream, which can wait for another writer. A render claimed before a removal may still
 * finish; the sweep returns it to the queue.
 */
async function claimRender(pool: Pool, binding: CaptureBinding, now: Date): Promise<RenderClaim> {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const busyBatches: string[] = []
    const removedRenders: string[] = []
    // A rejected candidate is rolled back to here, releasing its row and batch locks; the one
    // savepoint serves every candidate.
    await client.query('SAVEPOINT render_candidate')
    for (;;) {
      const candidate = await lockNextClaimableRender(
        client,
        binding,
        now,
        busyBatches,
        removedRenders,
      )
      if (!candidate) {
        return null
      }
      const batchFree = await tryLockMediaRevision(client, candidate.batch_id)
      if (!batchFree) {
        busyBatches.push(candidate.batch_id)
        await client.query('ROLLBACK TO SAVEPOINT render_candidate')
        continue
      }
      // A fresh read under the batch lock sees a removal that committed after the list was read.
      if (await renderPhotoRemoved(client, candidate.id)) {
        removedRenders.push(candidate.id)
        await client.query('ROLLBACK TO SAVEPOINT render_candidate')
        continue
      }
      return leaseCandidate(client, binding, candidate, now)
    }
  })
}

async function renderPhotoRemoved(client: PoolClient, renderId: string) {
  const row = await selectRenderPhotoRemoved(client, renderId)
  return row?.removed !== false
}

/** Leases a locked candidate, or settles it as failed once its attempts are used up. */
async function leaseCandidate(
  client: PoolClient,
  binding: CaptureBinding,
  candidate: ClaimableRender,
  now: Date,
): Promise<RenderClaim> {
  if (candidate.attempts >= MAX_RENDER_ATTEMPTS) {
    await settleFailed(client, candidate.id, candidate.batch_id, binding)
    return { kind: 'exhausted' }
  }
  const owner = randomUUID()
  await leaseFigureRender(client, candidate.id, owner, new Date(now.getTime() + RENDER_LEASE_MS))
  return {
    kind: 'claimed',
    render: {
      id: candidate.id,
      batch_id: candidate.batch_id,
      purpose: candidate.purpose,
      recipe: retainedRecipe(candidate.recipe_bytes, candidate.recipe_digest),
      marks: retainedMarks(candidate.marks_bytes, candidate.marks_digest),
      attempts: candidate.attempts + 1,
      owner,
    },
  }
}

function retainedRecipe(bytes: Buffer, digest: Buffer): RenderRecipe {
  verifyBytes(bytes, digest)
  const recipe = strictJson(bytes.toString('utf8'))
  if (typeof recipe === 'object' && recipe !== null && 'light' in recipe) {
    assertMediaLitViewRecipe(recipe)
    return recipe
  }
  assertMediaViewRecipe(recipe)
  return recipe
}

function retainedMarks(bytes: Buffer | null, digest: Buffer | null): MediaViewMarkDto[] | null {
  if (!bytes || !digest) {
    return null
  }
  verifyBytes(bytes, digest)
  const marks = strictJson(bytes.toString('utf8'))
  assertMediaViewMarks(marks)
  return marks
}

async function batchStream(client: PoolClient, binding: CaptureBinding, batchId: string) {
  const capture = await captureInTransaction(client, binding, batchId)
  return capture.streamId
}

async function settleFailed(
  client: PoolClient,
  id: string,
  batchId: string,
  binding: CaptureBinding,
) {
  await settleFigureRender(client, id, 'failed')
  await appendEvent(client, await batchStream(client, binding, batchId), 'processing_changed', {
    batch_id: batchId,
  })
}

/** The page preview a recipe renders from, or null when the page no longer exists. */
async function pagePreview(pool: Pool, recipe: RenderRecipe) {
  return (await selectPagePreview(pool, recipe.source_version_id, recipe.page)) ?? null
}

/**
 * Publishes the outputs and settles the claim, if it is still this consumer's; otherwise nothing
 * is published.
 */
async function settleReady(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  claim: ClaimedRender,
  rendered: Extract<RenderedView, { state: 'ready' }>,
) {
  const outputs = claim.purpose === 'view' ? [rendered.view, rendered.thumb] : [rendered.preview!]
  await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const streamId = await batchStream(client, binding, claim.batch_id)
    // The row before its blobs, the order the sweep takes them in, so neither waits on the other.
    const owned = await lockLeasedFigureRender(client, claim.id, claim.owner)
    // Another consumer took over the expired lease, or the sweep deleted the request.
    if (!owned.rowCount) {
      return
    }
    const digests = outputs.map((output) => sha256(output.bytes).toString('hex'))
    for (const digest of [...new Set(digests)].sort()) {
      await lockBlob(client, digest)
    }
    for (const output of outputs) {
      await retainBlob(client, await store.publish(client, output.bytes))
    }
    const settled =
      claim.purpose === 'view'
        ? await settleRenderedView(client, {
            id: claim.id,
            owner: claim.owner,
            state: 'ready',
            viewDigest: Buffer.from(digests[0], 'hex'),
            viewWidth: rendered.view.width,
            viewHeight: rendered.view.height,
            thumbDigest: Buffer.from(digests[1], 'hex'),
          })
        : await settleRenderedPreview(client, {
            id: claim.id,
            owner: claim.owner,
            state: 'ready',
            previewDigest: Buffer.from(digests[0], 'hex'),
            previewWidth: rendered.preview!.width,
            previewHeight: rendered.preview!.height,
          })
    if (!settled.rowCount) {
      throw new Error('figure_render_claim_changed')
    }
    await appendEvent(client, streamId, 'processing_changed', { batch_id: claim.batch_id })
  })
}

/** A failed attempt frees its lease after a short delay, or settles once attempts are used up. */
async function settleAttemptFailed(
  pool: Pool,
  binding: CaptureBinding,
  claim: ClaimedRender,
  permanent: boolean,
  now: Date,
): Promise<'failed' | 'retrying'> {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const owned = await lockLeasedFigureRender(client, claim.id, claim.owner)
    // Another consumer took over the expired lease; it owns the outcome now.
    if (!owned.rowCount) {
      return 'retrying'
    }
    if (permanent || claim.attempts >= MAX_RENDER_ATTEMPTS) {
      await settleFailed(client, claim.id, claim.batch_id, binding)
      return 'failed'
    }
    await delayFigureRenderLease(client, claim.id, new Date(now.getTime() + RENDER_RETRY_DELAY_MS))
    return 'retrying'
  })
}

/** Gives a claim back without spending its attempt, to be claimed again after the retry delay. */
async function deferClaim(pool: Pool, claim: ClaimedRender, now: Date) {
  await deferFigureRenderLease(
    pool,
    claim.id,
    claim.owner,
    new Date(now.getTime() + RENDER_RETRY_DELAY_MS),
  )
}

export type RenderStepOutcome = 'rendered' | 'failed' | 'retrying' | 'idle'

/** Renders whose attempt failed, keyed by render request; a consumer keeps one across steps. */
export type FigureRenderRuns = KeyedFailureRun<
  'figure_render_attempt_failed',
  'figure_render_recovered'
>

export function figureRenderRuns(log: EventLog): FigureRenderRuns {
  return keyedFailureRun(log, {
    failed: 'figure_render_attempt_failed',
    recovered: 'figure_render_recovered',
  })
}

/**
 * Claims and renders one figure request. An unreadable blob or a decoder failure is retried up to
 * the attempt limit; a decoder `malformed` result or a page that no longer exists fails at once.
 */
export async function renderFigureStep(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  render: RenderView,
  clock: Pick<Clock, 'wallNow'>,
  runs: FigureRenderRuns,
): Promise<RenderStepOutcome> {
  const claimed = await claimRender(pool, binding, clock.wallNow())
  if (!claimed) {
    return 'idle'
  }
  if (claimed.kind === 'exhausted') {
    return 'failed'
  }
  const claim = claimed.render
  const page = await pagePreview(pool, claim.recipe)
  if (!page || page.width !== claim.recipe.page_width || page.height !== claim.recipe.page_height) {
    await settleAttemptFailed(pool, binding, claim, true, clock.wallNow())
    return 'failed'
  }
  let rendered: RenderedView
  try {
    rendered = await render({
      digest: page.digest,
      bytes: await store.read(page.digest),
      width: page.width,
      height: page.height,
      recipe: claim.recipe,
      marks: claim.purpose === 'preview' ? (claim.marks ?? []) : null,
    })
  } catch (error) {
    // Another decode holds the dispatcher's slot: nothing ran, so no attempt is spent.
    if (error instanceof DecoderDispatcherBusyError) {
      await deferClaim(pool, claim, clock.wallNow())
      return 'retrying'
    }
    // An infrastructure failure doesn't prove the request bad, so it is retried.
    runs.failed(claim.id, { batch_id: claim.batch_id, render_id: claim.id, error })
    const outcome = await settleAttemptFailed(pool, binding, claim, false, clock.wallNow())
    if (outcome === 'failed') {
      runs.gone(claim.id)
    }
    return outcome
  }
  if (rendered.state !== 'ready' || (claim.purpose === 'preview' && !rendered.preview)) {
    await settleAttemptFailed(pool, binding, claim, true, clock.wallNow())
    runs.gone(claim.id)
    return 'failed'
  }
  await settleReady(pool, store, binding, claim, rendered)
  // TODO(#812): a lease lost before publishing still counts as this render's recovery.
  runs.succeeded(claim.id, { batch_id: claim.batch_id, render_id: claim.id })
  return 'rendered'
}

/**
 * Records blobs whose last render reference may be gone. Each is recorded under its blob lock,
 * which collection holds while it checks references and clears the record, so a release can't
 * land between that check and the clearing and be lost. Locks are taken in digest order.
 */
async function releaseBlobs(client: PoolClient, digests: (Buffer | string | null)[]) {
  const released = new Set<string>()
  for (const digest of digests) {
    if (digest !== null) {
      released.add(typeof digest === 'string' ? digest : digest.toString('hex'))
    }
  }
  for (const digest of [...released].sort()) {
    await lockBlob(client, digest)
    await insertFigureBlobRelease(client, Buffer.from(digest, 'hex'))
  }
}

export interface SweepOutcome {
  deleted: number
  /** Removed photos' question views returned to the queue for when the photo is restored. */
  requeued: number
  collected: number
}

/** A batch's requeue met a blob lock another transaction holds; it is left for the next sweep. */
class RequeueDeferred extends IntakeError {
  readonly code = 'figure_requeue_deferred'

  constructor() {
    super('figure_requeue_deferred')
  }
}

/**
 * Returns each view a question shows of a removed photo in one batch to the queue, with no
 * outputs, lease or spent attempts, and gives back its blobs. The claim skips it while the photo
 * is removed, so it renders again only once the photo is restored. A view already waiting so is
 * left alone.
 *
 * Removing and restoring a photo hold its batch's media revision lock, so the views are chosen
 * under that lock and a photo restored meanwhile keeps its picture. Nothing waits while the batch
 * lock is held: a batch being edited or a render being settled is skipped, and a blob lock that
 * is taken rolls the batch back. Each is left for the next sweep.
 */
async function requeueRemovedViews(pool: Pool, binding: CaptureBinding, batchId: string) {
  try {
    return await transaction(pool, async (client) => {
      await prepareMediaTransaction(client)
      const batchFree = await tryLockMediaRevision(client, batchId)
      if (!batchFree) {
        return 0
      }
      const views = await lockRequeueCandidates(client, binding, batchId)
      if (!views.length) {
        return 0
      }
      await requeueFigureRenders(
        client,
        views.map((view) => view.id),
        'queued',
        0,
      )
      const released = await tryReleaseBlobs(
        client,
        views.flatMap((view) => [view.view_digest, view.thumb_digest]),
      )
      if (!released) {
        throw new RequeueDeferred()
      }
      return views.length
    })
  } catch (error) {
    if (error instanceof RequeueDeferred) {
      return 0
    }
    throw error
  }
}

/** As `releaseBlobs`, but false at once, before recording anything, when a blob lock is taken. */
async function tryReleaseBlobs(client: PoolClient, digests: (Buffer | null)[]) {
  const released = new Set<string>()
  for (const digest of digests) {
    if (digest !== null) {
      released.add(digest.toString('hex'))
    }
  }
  const sorted = [...released].sort()
  for (const digest of sorted) {
    if (!(await tryLockBlob(client, digest))) {
      return false
    }
  }
  for (const digest of sorted) {
    await insertFigureBlobRelease(client, Buffer.from(digest, 'hex'))
  }
  return true
}

/**
 * Deletes preview renders older than a day, view renders no question references, and a removed
 * version's previews, releasing their blobs, as one transaction that takes no batch lock; then
 * returns removed versions' question views to the queue a batch at a time; then collects
 * released blobs that are a day old and that nothing else references.
 */
export async function sweepFigureRenders(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  /** Picks what is due. */
  clock: Pick<Clock, 'wallNow'>,
  /** Sets each collected blob's deletion cutoff; a separate input from `clock`. */
  collectClock: Pick<Clock, 'epochMs'>,
): Promise<SweepOutcome> {
  const now = clock.wallNow()
  const deleted = await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    const removed = await deleteSweptFigureRenders(
      client,
      binding,
      new Date(now.getTime() - PREVIEW_RETENTION_MS),
    )
    await releaseBlobs(
      client,
      removed.rows.flatMap((row) => [row.view_digest, row.thumb_digest, row.preview_digest]),
    )
    return removed.rowCount ?? 0
  })
  const batches = await selectRequeueBatches(pool, binding)
  let requeued = 0
  for (const batch of batches) {
    requeued += await requeueRemovedViews(pool, binding, batch.batch_id)
  }
  const due = await selectDueBlobReleases(
    pool,
    new Date(now.getTime() - MIN_GC_AGE_MS),
    RELEASES_PER_SWEEP,
  )
  let collected = 0
  for (const released of due) {
    if (await collectReleasedBlob(pool, store, released, collectClock)) {
      collected += 1
    }
  }
  return { deleted, requeued, collected }
}

/**
 * Collects one released blob under its blob lock, the lock releases are recorded under. A release
 * recorded since it was selected is left for a later sweep. A blob something references again,
 * or whose file is already gone, only clears its release; one whose file is too young keeps it. The blob's
 * `media_blob` row is immutable and stays; the archive skips such a row once its file is gone.
 */
export async function collectReleasedBlob(
  pool: Pool,
  store: BlobStore,
  released: ReleasedBlob,
  clock: Pick<Clock, 'epochMs'>,
) {
  const digest = Buffer.from(released.digest, 'hex')
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await lockBlob(client, released.digest)

    const clearRelease = () => deleteFigureBlobRelease(client, digest, released.released)

    const current = await selectFigureBlobRelease(client, digest, released.released)
    if (!current.rowCount) {
      return false
    }
    if (await blobReferenced(client, released.digest)) {
      await clearRelease()
      return false
    }
    const cutoff = new Date(clock.epochMs() - MIN_GC_AGE_MS)
    const removedFile = await store.collect(client, released.digest, cutoff, blobReferenced, clock)
    // A file too young to collect keeps its release for a later sweep; an absent one has none.
    if (removedFile || !(await store.has(released.digest))) {
      await clearRelease()
    }
    return removedFile
  })
}
