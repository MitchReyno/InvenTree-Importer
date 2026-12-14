import type { Pool, PoolClient } from 'pg'
import { eq, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { digestLockKey } from './blob-digest.ts'
import { mediaBlobs } from './schema.ts'

/** Publication and GC retain this transaction lock through their DB decision. */
export async function lockBlob(client: PoolClient, digest: string) {
  await executeDatabaseQuery(
    queryDatabase(client).execute(
      sql`SELECT pg_advisory_xact_lock(${digestLockKey(digest).toString()}::bigint)`,
    ),
  )
}

/** Takes the blob's lock only if it is free now; see `lockBlob`. */
export async function tryLockBlob(client: PoolClient, digest: string) {
  const rows = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_xact_lock($1::bigint) AS locked',
    [digestLockKey(digest).toString()],
  )
  return rows.rows[0]?.locked === true
}

export function insertBlob(client: PoolClient, digest: Buffer, byteSize: string) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(mediaBlobs).values({ digest, byteSize }).onConflictDoNothing(),
  )
}

export function selectBlobByteSize(client: PoolClient, digest: Buffer) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ byteSize: mediaBlobs.byteSize })
      .from(mediaBlobs)
      .where(eq(mediaBlobs.digest, digest)),
  )
}

/** Positive references, not an increment/decrement refcount. Caller holds digest GC lock. */
export function selectBlobReferenced(client: PoolClient, digest: string) {
  return client.query<{ referenced: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM media_version WHERE blob_digest=$1)
         OR EXISTS(SELECT 1 FROM media_preview WHERE blob_digest=$1)
         OR EXISTS(SELECT 1 FROM media_preview_rendition WHERE blob_digest=$1)
         OR EXISTS(SELECT 1 FROM media_approval_pin WHERE blob_digest=$1)
         OR EXISTS(SELECT 1 FROM media_command_pin WHERE blob_digest=$1)
         OR EXISTS(SELECT 1 FROM processing_figure_render
                   WHERE view_digest=$1 OR thumb_digest=$1 OR preview_digest=$1) AS referenced`,
    [Buffer.from(digest, 'hex')],
  )
}

/** Read-only at runtime. Only the migration creates this durable database authority. */
export function selectMediaStoreIdentity(connection: Pool | PoolClient) {
  // Drizzle does not allow pgSchema('public'); startup must not rely on search_path.
  return executeDatabaseQuery(
    queryDatabase(connection).execute<{ store_id: unknown }>(
      sql`SELECT store_id FROM public.media_store_identity WHERE singleton=true`,
    ),
  )
}

/** One page of retained blobs after `after`, in digest order. */
export async function selectBlobPage(client: PoolClient, after: Buffer, limit: number) {
  return client.query<{ digest: Buffer; size: string }>(
    `SELECT digest, byte_size AS size FROM public.media_blob
       WHERE digest > $1 ORDER BY digest LIMIT $2`,
    [after, limit],
  )
}
