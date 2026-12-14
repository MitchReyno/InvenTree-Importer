import type { Pool, PoolClient } from 'pg'

/** Each stream's head, with the transaction's time as text so its microseconds survive. */
export async function streamHeads(db: Pool | PoolClient, streamIds: readonly string[]) {
  const result = await db.query<{ id: string; head: string; at: string }>(
    `SELECT id, head::text AS head, now()::text AS at
     FROM public.ui_stream WHERE id = ANY($1::uuid[])`,
    [streamIds],
  )
  return result.rows
}
