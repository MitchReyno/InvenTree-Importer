import type { PoolClient } from 'pg'

import { selectCancelVersion } from './recoveries.repository.ts'

export async function cancellationVersion(client: PoolClient, runId: string): Promise<string> {
  const rows = await selectCancelVersion(client, runId)
  // No cancellation yet is version 0.
  return rows[0].version ?? '0'
}
