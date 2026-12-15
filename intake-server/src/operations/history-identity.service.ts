import type { Pool } from 'pg'

import { readHistoryIdentity } from './history-identity.repository.ts'

/** The database history's identity, which a restore replaces. */
export async function readHistoryId(pool: Pool): Promise<string> {
  const row = await readHistoryIdentity(pool)
  if (row.rowCount !== 1) {
    throw new Error('history_identity_missing')
  }
  return row.rows[0].id
}
