import { eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import { mediaBatches } from './schema.ts'

/** Shared media publishers/readers serialize without granting decoders mutable draft rights. */
export async function lockMediaRevisionKey(client: PoolClient, batchId: string) {
  await executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || ${batchId},0))`,
    ),
  )
}

/**
 * Takes the media revision lock only if it is free now, for background work that skips a batch
 * being edited rather than waiting for it.
 */
export async function tryLockMediaRevisionKey(client: PoolClient, batchId: string) {
  const rows = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_xact_lock(hashtextextended('bench-media-batch/1:' || $1, 0)) AS locked`,
    [batchId],
  )
  return rows.rows[0]?.locked === true
}

export function insertMediaBatch(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(mediaBatches).values({ batchId }).onConflictDoNothing(),
  )
}

export function lockMediaBatchRow(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: mediaBatches.revision })
      .from(mediaBatches)
      .where(eq(mediaBatches.batchId, batchId))
      .for('update'),
  )
}

export function incrementMediaRevision(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(mediaBatches)
      .set({ revision: sql`${mediaBatches.revision}+1` })
      .where(eq(mediaBatches.batchId, batchId)),
  )
}

export function selectMediaRevision(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ revision: mediaBatches.revision })
      .from(mediaBatches)
      .where(eq(mediaBatches.batchId, batchId)),
  )
}

/** The batch's media row, if it has retained media. */
export function selectMediaBatch(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ batchId: mediaBatches.batchId })
      .from(mediaBatches)
      .where(eq(mediaBatches.batchId, batchId)),
  )
}

/** The batch's media revision as text, if the batch has media. */
export function selectMediaRevisionText(client: PoolClient, batchId: string) {
  return client.query<{ revision: string }>(
    'SELECT revision::text FROM public.media_batch WHERE batch_id=$1',
    [batchId],
  )
}
