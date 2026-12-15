import type { PoolClient } from 'pg'

import { lockMatchRows } from './match.repository.ts'

export function lockMatchRowsForShare(client: PoolClient, lotIds: string[]) {
  return lockMatchRows(client, lotIds)
}
