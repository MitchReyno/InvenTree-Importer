import { randomUUID } from 'node:crypto'
import type { Batch } from './lot-pipeline.ts'
import { sha256 } from '#/digest.ts'
import { editMedia } from '#/media/edit.service.ts'

/** The note of the batch's one photo, as an output cites it, and the operator's edit of it. */
export async function photoNote({ fixture, batchId }: Batch) {
  const { pool } = fixture.db
  const { rows } = await pool.query<{ id: string; text: string; evidence_id: string }>(
    `SELECT id, text, evidence_id FROM media_evidence_note
     WHERE batch_id=$1 ORDER BY revision DESC LIMIT 1`,
    [batchId],
  )
  const { id, text, evidence_id } = rows[0]!
  return {
    source: {
      kind: 'note',
      note_id: id,
      text_sha256: sha256(Buffer.from(text, 'utf8')).toString('hex'),
    },
    rewrite: async (rewritten: string) => {
      const media = await pool.query<{ revision: string }>(
        'SELECT revision::text FROM media_batch WHERE batch_id=$1',
        [batchId],
      )
      await editMedia(pool, fixture.config, batchId, randomUUID(), {
        expected_revision: media.rows[0]!.revision,
        change: { kind: 'evidence_note', evidence_id, text: rewritten },
      })
    },
  }
}
