import type { Pool, PoolClient } from 'pg'

import { id } from '#/execution/plan.ts'

import { selectMediaStoreIdentity } from './blobs.repository.ts'

/** Read-only at runtime. Only the migration creates this durable database authority. */
export async function readMediaStoreIdentity(connection: Pool | PoolClient): Promise<string> {
  const result = await selectMediaStoreIdentity(connection)
  const rows = result.rows
  if (rows.length !== 1) {
    throw new Error('media_store_identity_missing')
  }
  const storeId = rows[0].store_id
  id(storeId)
  return storeId
}
