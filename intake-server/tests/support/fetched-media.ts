import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'

/** Records a seeded file as Fetch PDF keeps one: `retainOriginal` writes both columns once. */
export function markFetched(pool: Pool, evidenceId: string, url: string) {
  return transaction(pool, async (client) => {
    // The row is immutable, and the seeds write it without a source.
    await client.query('SET LOCAL session_replication_role = replica')
    await client.query('UPDATE media_evidence SET source_url=$2,fetched_at=now() WHERE id=$1', [
      evidenceId,
      url,
    ])
  })
}
