import type { Pool, PoolClient } from 'pg'
import type { CaptureBinding } from '#/capture/model.ts'
import { versionRemovedSql } from '#/media/removal/removals.repository.ts'

/** Joined read: a question figure's render, under the job's batch and actor. */
export function selectQuestionFigureRender(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  figure: { jobId: string; questionId: string; index: number },
  size: 'view' | 'thumb',
) {
  return client.query<{
    removed: boolean
    state: 'queued' | 'ready' | 'failed' | null
    digest: string | null
  }>(
    `SELECT ${versionRemovedSql('v')} AS removed, r.state,
             encode(CASE WHEN $8='view' THEN r.view_digest ELSE r.thumb_digest END,'hex') AS digest
           FROM public.processing_question_figure f
           JOIN public.processing_question q ON q.id=f.question_id
           JOIN public.processing_job j ON j.id=q.job_id
           JOIN public.processing_attempt a ON a.id=q.attempt_id
           JOIN public.command c ON c.id=a.command_id
           JOIN public.media_version v ON v.batch_id=f.batch_id AND v.id=f.version_id
           LEFT JOIN public.processing_figure_render r
             ON r.purpose='view' AND r.recipe_digest=f.recipe_digest
           WHERE f.question_id=$1 AND f.figure_index=$2 AND j.id=$3 AND j.batch_id=$4
             AND c.actor_id=$5 AND c.target_id=$6 AND c.target_context_id=$7`,
    [
      figure.questionId,
      figure.index,
      figure.jobId,
      batchId,
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
      size,
    ],
  )
}

/** Joined read: an Images proposal crop's render. */
export function selectProposalImageRender(
  client: PoolClient,
  batchId: string,
  crop: { proposalId: string; index: number },
  size: 'view' | 'thumb',
) {
  return client.query<{
    removed: boolean
    state: 'queued' | 'ready' | 'failed' | null
    digest: string | null
  }>(
    `SELECT ${versionRemovedSql('v')} AS removed, r.state,
             encode(CASE WHEN $3='view' THEN r.view_digest ELSE r.thumb_digest END,'hex') AS digest
           FROM public.processing_proposal_image i
           JOIN public.media_version v ON v.batch_id=i.batch_id AND v.id=i.version_id
           LEFT JOIN public.processing_figure_render r
             ON r.purpose='view' AND r.recipe_digest=i.recipe_digest
           WHERE i.proposal_id=$1 AND i.image_index=$2 AND i.batch_id=$4`,
    [crop.proposalId, crop.index, size, batchId],
  )
}

/** Joined read: a field question's figure render, by the Examine record, field and index. */
export function selectProposalFigureRender(
  client: PoolClient,
  batchId: string,
  figure: { proposalId: string; field: string; index: number },
  size: 'view' | 'thumb',
) {
  return client.query<{
    removed: boolean
    state: 'queued' | 'ready' | 'failed' | null
    digest: string | null
  }>(
    `SELECT ${versionRemovedSql('v')} AS removed, r.state,
             encode(CASE WHEN $4='view' THEN r.view_digest ELSE r.thumb_digest END,'hex') AS digest
           FROM public.processing_proposal_figure f
           JOIN public.media_version v ON v.batch_id=f.batch_id AND v.id=f.version_id
           LEFT JOIN public.processing_figure_render r
             ON r.purpose='view' AND r.recipe_digest=f.recipe_digest
           WHERE f.proposal_id=$1 AND f.field=$2 AND f.figure_index=$3 AND f.batch_id=$5`,
    [figure.proposalId, figure.field, figure.index, size, batchId],
  )
}

/** The channel the ask transaction notifies so a waiting consumer claims at once. */
export const FIGURE_RENDER_CHANNEL = 'processing_figure_render'

/** Wakes the figure-render consumer when the caller's transaction commits. */
export async function notifyFigureRender(client: PoolClient, batchId: string) {
  await client.query('SELECT pg_notify($1, $2)', [FIGURE_RENDER_CHANNEL, batchId])
}

/**
 * A preview asked again is kept a day from now. The row lock this takes orders the ask against
 * the sweep: the sweep either deleted the old request first, so a new one is inserted, or sees
 * the new time and keeps it.
 */
const PREVIEW_ASKED_AGAIN = `ON CONFLICT (recipe_digest, marks_digest) WHERE purpose='preview'
       DO UPDATE SET requested_at=now()`

export interface FigureRenderRow {
  id: string
  batchId: string
  versionId: string
  page: number
  purpose: 'view' | 'preview'
  recipeBytes: Buffer
  recipeDigest: Buffer
  marksBytes: Buffer | null
  marksDigest: Buffer | null
  sessionLineageId: string | null
}

/** Inserts a view render request unless one exists. Returns the stored ID, if any. */
export function insertViewRender(client: PoolClient, row: FigureRenderRow) {
  return insertFigureRender(client, row, 'ON CONFLICT DO NOTHING')
}

/** Inserts a preview render request; a preview asked again keeps its row. Returns its ID. */
export function insertPreviewRender(client: PoolClient, row: FigureRenderRow) {
  return insertFigureRender(client, row, PREVIEW_ASKED_AGAIN)
}

async function insertFigureRender(client: PoolClient, row: FigureRenderRow, onConflict: string) {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.processing_figure_render(
         id, batch_id, version_id, page, purpose, recipe_bytes, recipe_digest,
         marks_bytes, marks_digest, session_lineage_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ${onConflict}
       RETURNING id`,
    [
      row.id,
      row.batchId,
      row.versionId,
      row.page,
      row.purpose,
      row.recipeBytes,
      row.recipeDigest,
      row.marksBytes,
      row.marksDigest,
      row.sessionLineageId,
    ],
  )
  return inserted.rows[0]
}

export async function selectViewRender(client: PoolClient, recipeDigest: Buffer) {
  const rows = await client.query<{ id: string }>(
    `SELECT id FROM public.processing_figure_render
           WHERE purpose='view' AND recipe_digest=$1`,
    [recipeDigest],
  )
  return rows.rows[0]
}

export async function selectPreviewRender(
  client: PoolClient,
  recipeDigest: Buffer,
  marksDigest: Buffer,
) {
  const rows = await client.query<{ id: string }>(
    `SELECT id FROM public.processing_figure_render
           WHERE purpose='preview' AND recipe_digest=$1 AND marks_digest=$2`,
    [recipeDigest, marksDigest],
  )
  return rows.rows[0]
}

export async function countQueuedPreviews(client: PoolClient, lineageId: string) {
  const rows = await client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM public.processing_figure_render
     WHERE purpose='preview' AND session_lineage_id=$1 AND state='queued'`,
    [lineageId],
  )
  return rows.rows[0].count
}

export interface PreviewRow {
  id: string
  state: 'queued' | 'ready' | 'failed'
  digest: string | null
  width: number | null
  height: number | null
}

export async function selectFigureRenderStates(client: PoolClient, ids: string[]) {
  const rows = await client.query<PreviewRow>(
    `SELECT id, state, encode(preview_digest,'hex') AS digest,
       preview_width AS width, preview_height AS height
     FROM public.processing_figure_render WHERE id = ANY($1::uuid[])`,
    [ids],
  )
  return rows.rows
}

/** Joined read fragment: queued renders in the consumer's scope whose lease is free or expired and whose photo is present. */
const CLAIMABLE = `FROM public.processing_figure_render r
       JOIN public.capture_batch b ON b.id=r.batch_id
       JOIN public.media_version v ON v.batch_id=r.batch_id AND v.id=r.version_id
       WHERE r.state='queued' AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
         AND (r.lease_expires_at IS NULL OR r.lease_expires_at<=$4)
         AND NOT ${versionRemovedSql('v')}`

export interface ClaimableRender {
  id: string
  batch_id: string
  purpose: 'view' | 'preview'
  recipe_bytes: Buffer
  recipe_digest: Buffer
  marks_bytes: Buffer | null
  marks_digest: Buffer | null
  attempts: number
}

/** Locks the next claimable render no other consumer holds, skipping the given batches and renders. */
export async function lockNextClaimableRender(
  client: PoolClient,
  binding: CaptureBinding,
  now: Date,
  skippedBatches: string[],
  skippedRenders: string[],
) {
  const next = await client.query<ClaimableRender>(
    `SELECT r.id, r.batch_id, r.purpose, r.recipe_bytes, r.recipe_digest, r.marks_bytes,
           r.marks_digest, r.attempts
         ${CLAIMABLE}
           AND NOT (r.batch_id = ANY($5::uuid[])) AND NOT (r.id = ANY($6::uuid[]))
         ORDER BY (r.purpose='preview') DESC, r.created_at, r.id
         LIMIT 1
         FOR UPDATE OF r SKIP LOCKED`,
    [
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
      now,
      skippedBatches,
      skippedRenders,
    ],
  )
  return next.rows[0]
}

/** Joined read: whether the render's photo is removed. */
export async function selectRenderPhotoRemoved(client: PoolClient, renderId: string) {
  const rows = await client.query<{ removed: boolean }>(
    `SELECT ${versionRemovedSql('v')} AS removed
     FROM public.processing_figure_render r
     JOIN public.media_version v ON v.batch_id=r.batch_id AND v.id=r.version_id
     WHERE r.id=$1`,
    [renderId],
  )
  return rows.rows[0]
}

/** Takes the render's lease and spends one attempt. */
export async function leaseFigureRender(
  client: PoolClient,
  id: string,
  owner: string,
  leaseExpiresAt: Date,
) {
  await client.query(
    `UPDATE public.processing_figure_render
     SET attempts=attempts+1, lease_owner=$2, lease_expires_at=$3
     WHERE id=$1`,
    [id, owner, leaseExpiresAt],
  )
}

/** Settles the render with no outputs, freeing its lease. */
export async function settleFigureRender(client: PoolClient, id: string, state: string) {
  await client.query(
    `UPDATE public.processing_figure_render
     SET state=$2, settled_at=now(), lease_owner=NULL, lease_expires_at=NULL WHERE id=$1`,
    [id, state],
  )
}

/** Locks the render if `owner` still leases it and it is queued. */
export function lockLeasedFigureRender(client: PoolClient, id: string, owner: string) {
  return client.query(
    `SELECT 1 FROM public.processing_figure_render
       WHERE id=$1 AND lease_owner=$2 AND state='queued' FOR UPDATE`,
    [id, owner],
  )
}

/** Stores a view's outputs if `owner` still leases it. */
export function settleRenderedView(
  client: PoolClient,
  settled: {
    id: string
    owner: string
    state: string
    viewDigest: Buffer
    viewWidth: number
    viewHeight: number
    thumbDigest: Buffer
  },
) {
  return client.query(
    `UPDATE public.processing_figure_render
           SET state=$7, settled_at=now(), lease_owner=NULL, lease_expires_at=NULL,
             view_digest=$3, view_width=$4, view_height=$5, thumb_digest=$6
           WHERE id=$1 AND lease_owner=$2 AND state='queued'`,
    [
      settled.id,
      settled.owner,
      settled.viewDigest,
      settled.viewWidth,
      settled.viewHeight,
      settled.thumbDigest,
      settled.state,
    ],
  )
}

/** Stores a preview's output if `owner` still leases it. */
export function settleRenderedPreview(
  client: PoolClient,
  settled: {
    id: string
    owner: string
    state: string
    previewDigest: Buffer
    previewWidth: number
    previewHeight: number
  },
) {
  return client.query(
    `UPDATE public.processing_figure_render
           SET state=$6, settled_at=now(), lease_owner=NULL, lease_expires_at=NULL,
             preview_digest=$3, preview_width=$4, preview_height=$5
           WHERE id=$1 AND lease_owner=$2 AND state='queued'`,
    [
      settled.id,
      settled.owner,
      settled.previewDigest,
      settled.previewWidth,
      settled.previewHeight,
      settled.state,
    ],
  )
}

/** Frees the render's lease until `leaseExpiresAt`. */
export async function delayFigureRenderLease(client: PoolClient, id: string, leaseExpiresAt: Date) {
  await client.query(
    `UPDATE public.processing_figure_render SET lease_owner=NULL, lease_expires_at=$2
       WHERE id=$1`,
    [id, leaseExpiresAt],
  )
}

/** Gives back `owner`'s lease and the attempt it spent, until `leaseExpiresAt`. */
export async function deferFigureRenderLease(
  pool: Pool,
  id: string,
  owner: string,
  leaseExpiresAt: Date,
) {
  await pool.query(
    `UPDATE public.processing_figure_render
     SET attempts=attempts-1, lease_owner=NULL, lease_expires_at=$3
     WHERE id=$1 AND lease_owner=$2 AND state='queued'`,
    [id, owner, leaseExpiresAt],
  )
}

/** Records that a blob's last render reference may be gone. The caller holds its blob lock. */
export async function insertFigureBlobRelease(client: PoolClient, digest: Buffer) {
  await client.query(
    `INSERT INTO public.processing_figure_blob_release(digest) VALUES($1)
       ON CONFLICT DO NOTHING`,
    [digest],
  )
}

/**
 * Processing-only fragment: SQL true when a stored question, an Images proposal or a field
 * question's figure shows the view render aliased `r`.
 */
const VIEW_REFERENCED = `(EXISTS (
  SELECT 1 FROM public.processing_question_figure f WHERE f.recipe_digest=r.recipe_digest)
  OR EXISTS (
  SELECT 1 FROM public.processing_proposal_image i WHERE i.recipe_digest=r.recipe_digest)
  OR EXISTS (
  SELECT 1 FROM public.processing_proposal_figure pf WHERE pf.recipe_digest=r.recipe_digest))`

/** Joined read fragment: views a question shows of a removed photo that still hold outputs, a lease or spent attempts. */
const REQUEUE_CANDIDATES = `FROM public.processing_figure_render r
     JOIN public.capture_batch b ON b.id=r.batch_id
     JOIN public.media_version v ON v.batch_id=r.batch_id AND v.id=r.version_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       AND r.purpose='view' AND ${VIEW_REFERENCED} AND ${versionRemovedSql('v')}
       AND (r.state<>'queued' OR r.attempts>0 OR r.lease_owner IS NOT NULL)`

/** Joined read: locks one batch's requeue candidates that no other transaction holds. */
export async function lockRequeueCandidates(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
) {
  const views = await client.query<{
    id: string
    view_digest: Buffer | null
    thumb_digest: Buffer | null
  }>(
    `SELECT r.id, r.view_digest, r.thumb_digest ${REQUEUE_CANDIDATES} AND r.batch_id=$4
         FOR UPDATE OF r SKIP LOCKED`,
    [binding.actorId, binding.targetId, binding.targetContextId, batchId],
  )
  return views.rows
}

/** Returns renders to the queue with no outputs, lease or settlement. */
export async function requeueFigureRenders(
  client: PoolClient,
  ids: string[],
  state: string,
  attempts: number,
) {
  await client.query(
    `UPDATE public.processing_figure_render
         SET state=$2, attempts=$3, lease_owner=NULL, lease_expires_at=NULL,
           settled_at=NULL, view_digest=NULL, view_width=NULL, view_height=NULL, thumb_digest=NULL
         WHERE id = ANY($1::uuid[])`,
    [ids, state, attempts],
  )
}

/** Joined write: deletes the scope's swept renders, returning the blobs they held. */
export async function deleteSweptFigureRenders(
  client: PoolClient,
  binding: CaptureBinding,
  cutoff: Date,
) {
  return client.query<{
    view_digest: Buffer | null
    thumb_digest: Buffer | null
    preview_digest: Buffer | null
  }>(
    `DELETE FROM public.processing_figure_render r
       USING public.capture_batch b
       WHERE b.id=r.batch_id AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
         AND (
           (r.purpose='preview' AND r.requested_at < $4)
           OR (r.purpose='view' AND r.created_at < $4 AND NOT ${VIEW_REFERENCED})
           OR ((r.purpose='preview' OR NOT ${VIEW_REFERENCED}) AND EXISTS (
             SELECT 1 FROM public.media_version v
             WHERE v.batch_id=r.batch_id AND v.id=r.version_id AND ${versionRemovedSql('v')}))
         )
       RETURNING r.view_digest, r.thumb_digest, r.preview_digest`,
    [binding.actorId, binding.targetId, binding.targetContextId, cutoff],
  )
}

/** Joined read: batches in scope with views to requeue. */
export async function selectRequeueBatches(pool: Pool, binding: CaptureBinding) {
  const batches = await pool.query<{ batch_id: string }>(
    `SELECT DISTINCT r.batch_id ${REQUEUE_CANDIDATES} ORDER BY r.batch_id`,
    [binding.actorId, binding.targetId, binding.targetContextId],
  )
  return batches.rows
}

export interface ReleasedBlob {
  digest: string
  /** The release's exact time, as text, so a newer release of the digest is told apart. */
  released: string
}

export async function selectDueBlobReleases(pool: Pool, releasedBefore: Date, limit: number) {
  const due = await pool.query<ReleasedBlob>(
    `SELECT encode(digest,'hex') AS digest, released_at::text AS released
     FROM public.processing_figure_blob_release
     WHERE released_at < $1 ORDER BY released_at LIMIT $2`,
    [releasedBefore, limit],
  )
  return due.rows
}

export function deleteFigureBlobRelease(client: PoolClient, digest: Buffer, released: string) {
  return client.query(
    `DELETE FROM public.processing_figure_blob_release
         WHERE digest=$1 AND released_at=$2::timestamptz`,
    [digest, released],
  )
}

export function selectFigureBlobRelease(client: PoolClient, digest: Buffer, released: string) {
  return client.query(
    `SELECT 1 FROM public.processing_figure_blob_release
       WHERE digest=$1 AND released_at=$2::timestamptz`,
    [digest, released],
  )
}
