import type { Pool, PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from './database.ts'
import { streams } from './schema.ts'

/** Each stream's head, with the transaction's time as text so its microseconds survive. */
export async function streamHeads(db: Pool | PoolClient, streamIds: readonly string[]) {
  const result = await db.query<{ id: string; head: string; at: string }>(
    `SELECT id, head::text AS head, now()::text AS at
     FROM public.ui_stream WHERE id = ANY($1::uuid[])`,
    [streamIds],
  )
  return result.rows
}

/** A new event stream under the key its owner chose. */
export function insertStream(client: PoolClient, stream: { id: string; streamKey: string }) {
  return executeDatabaseQuery(queryDatabase(client).insert(streams).values(stream))
}
