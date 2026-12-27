import { randomUUID } from 'node:crypto'
import type { MediaReceiptDto } from '@invimport/contracts'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { mediaService } from './media.service.ts'

useSystemClock()

const PDF = Buffer.from('%PDF-1.7 uploaded')

describe('media.service', () => {
  test('an upload is kept once at the revision it names, with no address of its own', async (t) => {
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch } = await fixture.seedCapture()
    const service = mediaService(fixture.api.pool, fixture.config, fixture.store!)
    const { snapshot } = mediaEditor(fixture.api.pool, fixture.config, batch.id)
    const { revision } = await snapshot()
    const key = randomUUID()
    const upload = (label: string) => service.upload(batch.id, key, revision, label, PDF)

    const receipt = (await upload('Datasheet')) as MediaReceiptDto

    assert.deepEqual(await upload('Datasheet'), receipt)
    await expect(
      service.upload(batch.id, randomUUID(), revision, 'Datasheet', PDF),
    ).rejects.toMatchObject({ code: 'revision_conflict' })
    const { evidence } = await snapshot()
    assert.deepEqual(
      evidence.map((item) => [item.id, item.versions[0].digest]),
      [[receipt.evidence_id, sha256Hex(PDF)]],
    )
    assert.notProperty(evidence[0], 'fetched_from')
  })
})
