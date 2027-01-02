// The one photo of a Processing batch, as the image tools' suites use it.
import { randomUUID } from 'node:crypto'
import type { Batch } from './lot-pipeline.ts'

import { confirmedEdit } from './media-removal.ts'
import { grantMedia } from '#/media/grants.ts'

/** The batch's one photo, as a recipe names it. */
export async function batchPhoto(batch: Batch) {
  const rows = await batch.fixture.db.pool.query<{
    evidence_id: string
    id: string
    digest: string
    width: number
    height: number
  }>(
    `SELECT v.evidence_id, v.id, encode(v.blob_digest,'hex') AS digest, p.width, p.height
     FROM media_version v JOIN media_preview p ON p.version_id=v.id AND p.page=1
    WHERE v.batch_id=$1 AND v.kind='original'`,
    [batch.batchId],
  )
  return rows.rows[0]
}

/** Removes the batch's photo as the operator would, through the media edit. */
export async function removeBatchPhoto(batch: Batch) {
  const { fixture, batchId } = batch
  await grantMedia(fixture.db.pool, fixture.api.name, 'api')
  const media = await fixture.db.pool.query<{ revision: string }>(
    'SELECT revision::text FROM media_batch WHERE batch_id=$1',
    [batchId],
  )
  await confirmedEdit(fixture.api.pool, fixture.config, batchId, randomUUID(), {
    expected_revision: media.rows[0].revision,
    change: { kind: 'remove', evidence_ids: [(await batchPhoto(batch)).evidence_id] },
  })
}
