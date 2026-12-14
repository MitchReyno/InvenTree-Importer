import type { PoolClient } from 'pg'

/** The command row, only while it keeps the given owner and target. */
export function selectOwnedCommand(
  client: PoolClient,
  commandId: string,
  owner: { actorId: string; targetId: string; targetContextId: string },
) {
  return client.query(
    `SELECT 1 FROM public.command WHERE id=$1 AND actor_id=$2 AND target_id=$3 AND target_context_id=$4`,
    [commandId, owner.actorId, owner.targetId, owner.targetContextId],
  )
}
