import type { Pool, PoolClient } from 'pg'

import { type CaptureBinding } from '#/capture/model.ts'

import { MAX_ATTEMPTS } from './rendition-backfill-policy.ts'

export interface BackfillCandidate {
  id: string
  batch_id: string
  width: number
  height: number
  digest: string
}

// Joined read: previews in the worker's scope whose dimensions call for a rendition they lack,
// with no settled or live attempt, attempts remaining and no backoff pending. Sizes follow
// renditionDimensions(): a long edge above 320, 960 or 2048 pixels.
const ELIGIBLE = `
  FROM public.media_preview p
  JOIN public.capture_batch b ON b.id = p.batch_id
  WHERE b.actor_id = $1 AND b.target_id = $2 AND b.target_context_id = $3
    AND greatest(p.width, p.height) > 320
    AND (SELECT count(*) FROM public.media_preview_rendition r WHERE r.preview_id = p.id) <
        CASE WHEN greatest(p.width, p.height) > 2048 THEN 3
             WHEN greatest(p.width, p.height) > 960 THEN 2 ELSE 1 END
    AND NOT EXISTS (SELECT 1 FROM public.media_rendition_backfill a WHERE a.preview_id = p.id
                    AND a.outcome IN ('completed', 'skipped_mismatch', 'claimed'))
    AND (SELECT count(*) FROM public.media_rendition_backfill a WHERE a.preview_id = p.id) < ${MAX_ATTEMPTS}
    AND NOT EXISTS (SELECT 1 FROM public.media_rendition_backfill a WHERE a.preview_id = p.id
                    AND a.retry_after > $4)`

const COLUMNS = `p.id, p.batch_id, p.width, p.height, encode(p.blob_digest, 'hex') AS digest`

function scope(binding: CaptureBinding, now: Date) {
  return [binding.actorId, binding.targetId, binding.targetContextId, now]
}

/** Serializes backfill attempts on one preview. */
export async function lockRenditionBackfillPreview(client: PoolClient, previewId: string) {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('bench-media-rendition/1:' || $1, 0))`,
    [previewId],
  )
}

/** Joined write: settles claims in the worker's scope taken before `claimedBefore`. */
export async function interruptAbandonedBackfills(
  client: PoolClient,
  binding: CaptureBinding,
  settlement: { claimedBefore: Date; outcome: string; retryAfter: [Date, Date] },
) {
  await client.query(
    `UPDATE public.media_rendition_backfill a
       SET outcome = $5,
           retry_after = CASE a.attempt WHEN 1 THEN $6::timestamptz
                                        WHEN 2 THEN $7::timestamptz END
       FROM public.capture_batch b
       WHERE b.id = a.batch_id AND b.actor_id = $1 AND b.target_id = $2 AND b.target_context_id = $3
         AND a.outcome = 'claimed' AND a.claimed_at < $4`,
    [
      binding.actorId,
      binding.targetId,
      binding.targetContextId,
      settlement.claimedBefore,
      settlement.outcome,
      settlement.retryAfter[0],
      settlement.retryAfter[1],
    ],
  )
}

export async function selectEligiblePreview(
  client: PoolClient,
  binding: CaptureBinding,
  now: Date,
  previewId: string,
) {
  const rows = await client.query<BackfillCandidate>(
    `SELECT ${COLUMNS} ${ELIGIBLE} AND p.id = $5`,
    [...scope(binding, now), previewId],
  )
  return rows.rows[0]
}

export async function selectEligiblePreviews(
  pool: Pool,
  binding: CaptureBinding,
  now: Date,
  limit: number,
) {
  const rows = await pool.query<BackfillCandidate>(
    `SELECT ${COLUMNS} ${ELIGIBLE} ORDER BY p.id LIMIT $5`,
    [...scope(binding, now), limit],
  )
  return rows.rows
}

export async function countPreviewBackfills(client: PoolClient, previewId: string) {
  const prior = await client.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM public.media_rendition_backfill WHERE preview_id = $1',
    [previewId],
  )
  return prior.rows[0].count
}

export async function insertBackfillClaim(
  client: PoolClient,
  claim: {
    id: string
    batchId: string
    previewId: string
    attempt: number
    outcome: string
    ownerId: string
    claimedAt: Date
  },
) {
  await client.query(
    `INSERT INTO public.media_rendition_backfill(id, batch_id, preview_id, attempt, outcome, owner_id, claimed_at)
       VALUES($1, $2, $3, $4, $5, $6, $7)`,
    [
      claim.id,
      claim.batchId,
      claim.previewId,
      claim.attempt,
      claim.outcome,
      claim.ownerId,
      claim.claimedAt,
    ],
  )
}

/** Settles an attempt only while this owner still holds its claim. */
export function settleBackfillClaim(
  client: PoolClient,
  attemptId: string,
  ownerId: string,
  outcome: string,
  retryAfter: Date | null,
) {
  return client.query(
    `UPDATE public.media_rendition_backfill SET outcome = $3, retry_after = $4
     WHERE id = $1 AND owner_id = $2 AND outcome = 'claimed'`,
    [attemptId, ownerId, outcome, retryAfter],
  )
}

/** Locks the attempt's row if this owner still holds its claim. */
export function lockOwnedBackfillClaim(client: PoolClient, attemptId: string, ownerId: string) {
  return client.query(
    `SELECT 1 FROM public.media_rendition_backfill
     WHERE id = $1 AND owner_id = $2 AND outcome = 'claimed' FOR UPDATE`,
    [attemptId, ownerId],
  )
}
