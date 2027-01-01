import type { PoolClient } from 'pg'
import { selectHeldAmendments } from './identity-work.repository.ts'
import { lockMatchRows } from './match.repository.ts'

export function lockMatchRowsForShare(client: PoolClient, lotIds: string[]) {
  return lockMatchRows(client, lotIds)
}

/** The batch's identity amendments that Match keeps, or has yet to decide on. */
export async function heldAmendments(client: PoolClient, batchId: string) {
  const rows = await selectHeldAmendments(client, batchId)
  return new Set(rows.rows.map((row) => row.proposal_id))
}
