import { randomUUID } from 'node:crypto'
import type { MediaReceiptDto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import { mediaService } from './media.service.ts'

const PDF = Buffer.from('%PDF-1.7 datasheet')
const blob = { digest: sha256Hex(PDF), size: String(PDF.length) }

/** Uploads the PDF to a batch at revision 4. */
function upload(batch: FakeMediaBatch = {}, expected = '4') {
  const { store, sizes, published } = fakeBlobStore()
  const db = fakeMediaBatch({ ...batch, routes: [sizes] })
  const service = mediaService(db.pool, db.binding, store)
  const receipt = service.upload(FAKE_BATCH, randomUUID(), expected, 'Datasheet', PDF)
  return { ...db, published, receipt: receipt as Promise<MediaReceiptDto> }
}

describe('media.service', () => {
  test('an upload is retained as new evidence whose original waits to be decoded', async () => {
    const { receipt, written, published } = upload()

    const { evidence_id, version } = await receipt

    assert.deepEqual(published, [PDF])
    assert.deepInclude(version, {
      kind: 'original',
      digest: blob.digest,
      byte_size: blob.size,
      media_type: 'application/pdf',
      state: 'queued',
    })
    assert.deepInclude(written('media_evidence')[0], { id: evidence_id, label: 'Datasheet' })
    assert.deepInclude(written('media_version')[0], { id: version.id, evidence_id })
    assert.deepInclude(written('media_decode_command')[0], { version_id: version.id })
    assert.deepInclude(written('ui_event')[0], { kind: 'media_retained' })
  })

  test('an upload to a batch that is full or has moved on keeps nothing', async () => {
    const full = upload({ photos: Array.from({ length: 200 }, (_, n) => ({ n: n + 1 })) })
    const stale = upload({}, '3')

    await expect(full.receipt).rejects.toMatchObject({ code: 'media_capacity' })
    await expect(stale.receipt).rejects.toMatchObject({ code: 'revision_conflict' })
    assert.deepEqual([full.published, stale.published], [[], []])
    assert.strictEqual(stale.queries.at(-1)?.text, 'ROLLBACK')
  })
})
