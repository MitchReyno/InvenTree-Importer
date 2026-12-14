import type { Pool, PoolClient } from 'pg'

/** The IDs of every batch of one actor, target and context, archived ones included. */
export async function batchIdsInContext(
  db: Pool | PoolClient,
  actorId: string,
  targetId: string,
  targetContextId: string,
) {
  const result = await db.query<{ id: string }>(
    `SELECT id FROM public.capture_batch
     WHERE actor_id=$1 AND target_id=$2 AND target_context_id=$3`,
    [actorId, targetId, targetContextId],
  )
  return result.rows.map((row) => row.id)
}
