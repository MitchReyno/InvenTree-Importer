import type { PoolClient } from 'pg'

import { selectAwaitingFirstExamine } from './inputs.repository.ts'

/** Before a lead exists there can be no delivery to its inbox or opening manifest. */
export async function awaitingFirstExamine(client: PoolClient, batchId: string) {
  const result = await selectAwaitingFirstExamine(client, batchId)
  return result.rows[0].waiting
}
