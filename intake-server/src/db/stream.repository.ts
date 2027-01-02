import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from './database.ts'
import type { Statements } from './statements.ts'
import { eq, sql } from 'drizzle-orm'
import { events, streams } from './schema.ts'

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

/** Takes the stream's next sequence; the row lock holds until the transaction ends. */
export function updateStreamHead(client: PoolClient, streamId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(streams)
      .set({ head: sql`${streams.head}+1` })
      .where(eq(streams.id, streamId))
      .returning({ head: streams.head }),
  )
}

export function insertEvent(client: PoolClient, row: typeof events.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(events).values(row))
}

export function selectStreamHead(client: PoolClient, streamId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ head: streams.head })
      .from(streams)
      .where(eq(streams.id, streamId)),
  )
}

export function selectStreamHeadText(client: PoolClient, streamId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ head: sql<string>`${streams.head}::text` })
      .from(streams)
      .where(eq(streams.id, streamId)),
  )
}

/** The stream's events after `cursor` up to `head`, oldest first, with the bytes of `payloadsOf`. */
export function selectEventWindow(
  db: Statements,
  streamId: string,
  cursor: string,
  head: string,
  limit: number,
  payloadsOf: string,
) {
  return db.query<{ sequence: string; kind: string; payload: Buffer | null }>(
    `SELECT sequence,kind,CASE WHEN kind=$5 THEN public_bytes END AS payload FROM public.ui_event
     WHERE stream_id=$1 AND sequence>$2 AND sequence<=$3
     ORDER BY sequence LIMIT $4`,
    [streamId, cursor, head, limit, payloadsOf],
  )
}
