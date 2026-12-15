import type { Pool, PoolClient } from 'pg'

import { sha256 } from '#/digest.ts'

export function insertIssuePage(client: PoolClient, id: string, batchId: string, bytes: Buffer) {
  return client.query(
    'INSERT INTO manual_preparation_issue_page(id,batch_id,page_bytes,page_digest) VALUES ($1,$2,$3,$4)',
    [id, batchId, bytes, sha256(bytes)],
  )
}

/** Joined: a retained page, visible only inside the batch's actor and target context. */
export function selectIssuePage(
  pool: Pool,
  binding: { actorId: string; targetId: string; targetContextId: string },
  id: string,
) {
  return pool.query<{ page_bytes: Buffer; page_digest: Buffer }>(
    `SELECT p.page_bytes,p.page_digest FROM manual_preparation_issue_page p
     JOIN capture_batch b ON b.id=p.batch_id
     WHERE p.id=$1 AND b.actor_id=$2 AND b.target_id=$3 AND b.target_context_id=$4`,
    [id, binding.actorId, binding.targetId, binding.targetContextId],
  )
}
