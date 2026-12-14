import type { PoolClient } from 'pg'

/** One page of retained blobs after `after`, in digest order. */
export async function readBlobPage(client: PoolClient, after: Buffer, ARCHIVE_BLOB_PAGE: number) {
  return client.query<{ digest: Buffer; size: string }>(
    `SELECT digest, byte_size AS size FROM public.media_blob
       WHERE digest > $1 ORDER BY digest LIMIT $2`,
    [after, ARCHIVE_BLOB_PAGE],
  )
}
