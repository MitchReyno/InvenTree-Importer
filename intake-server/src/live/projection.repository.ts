import type { Statements } from '#/db/statements.ts'

/** The account's batches with their stream heads, most recently updated first. */
export function selectBatchHeads(
  db: Statements,
  actorId: string,
  targetId: string,
  targetContextId: string,
  limit: number,
) {
  return db.query<{ batch_id: string; stream_id: string; sequence: string }>(
    `SELECT b.id AS batch_id,b.stream_id,s.head AS sequence
     FROM public.capture_batch b JOIN public.ui_stream s ON s.id=b.stream_id
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
     ORDER BY b.updated_at DESC,b.id DESC LIMIT $4`,
    [actorId, targetId, targetContextId, limit],
  )
}
