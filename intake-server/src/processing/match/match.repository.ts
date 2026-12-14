import type { Pool, PoolClient } from 'pg'

type Scope = { actorId: string; targetId: string; targetContextId: string }

/**
 * One page of the scope's lots whose Capture binding has moved on from Match's, oldest look or
 * write first. `looks` is a jsonb array of `{ lot_id, skip, looked_at }`: a skipped lot is left
 * out, and a look orders its lot by the later of that look and the lot's last Match write.
 */
export async function driftedLots(
  db: Pool | PoolClient,
  scope: Scope,
  looks: string,
  limit: number,
) {
  const result = await db.query<{ lot_id: string; batch_id: string; stream_id: string }>(
    `WITH looked AS (
       SELECT l.lot_id, l.skip, l.looked_at
       FROM jsonb_to_recordset($5::jsonb) AS l(lot_id uuid, skip boolean, looked_at timestamptz)
     )
     SELECT m.lot_id, m.batch_id, b.stream_id FROM public.processing_match m
     JOIN public.capture_batch b ON b.id=m.batch_id
     LEFT JOIN looked l ON l.lot_id=m.lot_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
       AND m.search_generation=m.settled_generation
       AND NOT EXISTS (SELECT 1 FROM public.capture_lot_retirement r WHERE r.lot_id=m.lot_id)
       AND public.processing_match_binding(m.lot_id) IS DISTINCT FROM m.binding
       AND l.skip IS NOT TRUE
     ORDER BY GREATEST(l.looked_at, m.updated_at), m.lot_id
     LIMIT $4`,
    [scope.actorId, scope.targetId, scope.targetContextId, limit, looks],
  )
  return result.rows
}

/**
 * Milliseconds until the earliest unsettled request of these batches is due, negative or zero
 * once one is due or has no backoff, and null when none is unsettled.
 */
export async function earliestRetryInMs(db: Pool | PoolClient, batchIds: readonly string[]) {
  const result = await db.query<{ due_in_ms: number | null }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM (MIN(COALESCE(retry_after, now())) - now())) * 1000)::float8
              AS due_in_ms
     FROM public.processing_match_search
     WHERE settlement IS NULL AND batch_id = ANY($1::uuid[])`,
    [batchIds],
  )
  return result.rows[0]?.due_in_ms ?? null
}
