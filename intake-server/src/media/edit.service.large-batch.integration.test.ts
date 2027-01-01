import type { MediaEditDto, MediaSnapshotDto } from '@invimport/contracts'
import { testCleanup } from '@invimport/test-kit'
import { randomUUID } from 'node:crypto'
import { assert, expect, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { seedLinkedPhotos } from '#test/support/stage-images.ts'
import { editMedia } from './edit.service.ts'
import { mediaService } from './media.service.ts'

useSystemClock()

/** What one retained answer may hold (`idempotency_record.response_bytes`). */
const RETAINED_LIMIT = 256 * 1024

describe('editMedia, of a batch whose media is larger than a retained answer', () => {
  test('saves each edit once, whichever way it takes the batch', async (t) => {
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch, a } = await fixture.seedCapture()
    const { pool } = fixture.api
    const media = mediaService(pool, fixture.config, fixture.store!)
    const snapshot = async () => (await media.snapshot(batch.id)) as MediaSnapshotDto
    const [first, second] = await seedLinkedPhotos(fixture, batch.id, a.id, 33, {
      noteLength: 8192,
    })
    const before = await snapshot()
    assert.isAbove(Buffer.byteLength(JSON.stringify(before)), RETAINED_LIMIT)
    const send = (key: string, expected_revision: string, change: MediaEditDto['change']) =>
      editMedia(pool, fixture.config, batch.id, key, { expected_revision, change })
    const note = (evidence_id: string, text: string) =>
      ({ kind: 'evidence_note', evidence_id, text }) as const
    const key = randomUUID()

    const saved = await send(key, before.revision, note(first!, ''))

    assert.deepEqual(saved, await snapshot())
    assert.strictEqual(saved.revision, String(BigInt(before.revision) + 1n))
    const later = await send(randomUUID(), saved.revision, note(second!, 'n'.repeat(8191)))
    // The replay answers with the batch as it is by now, and saves nothing.
    assert.deepEqual(await send(key, before.revision, note(first!, '')), later)
    assert.deepEqual(await snapshot(), later)
    await expect(send(key, before.revision, note(first!, 'Other'))).rejects.toMatchObject({
      code: 'payload_conflict',
    })
  })
})
