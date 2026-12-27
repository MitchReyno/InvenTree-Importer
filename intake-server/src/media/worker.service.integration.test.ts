import { randomUUID } from 'node:crypto'
import type { MediaReceiptDto } from '@invimport/contracts'
import { sha256Hex, testCleanup } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { decodedPage, extractedPage } from '#test/support/decoder-images.ts'
import { manualFixture } from '#test/support/manual.ts'
import { mediaEditor } from '#test/support/media-removal.ts'
import { DECODER_IMAGE, packetHeader, scriptedDecoder } from '#test/support/scripted-decoder.ts'
import { mediaService } from './media.service.ts'
import { processMediaCommand } from './worker.service.ts'

useSystemClock()

const PDF = Buffer.from('%PDF-1.7 one page')
const CUT = Buffer.from('%PDF-1.7 its first page')

describe('worker.service', () => {
  test('a PDF is decoded, then a run of its pages becomes a PDF beside it', async (t) => {
    const { packets } = await scriptedDecoder(t, (packet) =>
      packetHeader(packet).version === 'media-extract/1'
        ? extractedPage(CUT, 100, 50)
        : decodedPage(100, 50),
    )
    const fixture = await manualFixture({ media: true })
    testCleanup(t).after(() => fixture.dispose())
    const { batch } = await fixture.seedCapture()
    const media = mediaEditor(fixture.api.pool, fixture.config, batch.id)
    const service = mediaService(fixture.api.pool, fixture.config, fixture.store!)
    const { revision } = await media.snapshot()
    const receipt = await service.upload(batch.id, randomUUID(), revision, 'Datasheet', PDF)
    const { evidence_id, version } = receipt as MediaReceiptDto
    const pass = () =>
      processMediaCommand(fixture.db.pool, fixture.store!, fixture.config, DECODER_IMAGE, {})

    assert.isTrue(await pass())
    const derivation_id = randomUUID()
    await media.applied({
      kind: 'derive',
      evidence_id,
      derivation_id,
      recipe: {
        version: 'pdf-page-extract/1',
        source_version_id: version.id,
        source_digest: version.digest,
        first_page: 1,
        last_page: 1,
      },
    })
    assert.isTrue(await pass())
    assert.isFalse(await pass())

    assert.deepInclude(packetHeader(packets[1]!), { first_page: 1, last_page: 1 })
    const { versions } = (await media.snapshot()).evidence[0]
    const extract = versions.find((item) => item.kind === 'derived')!
    assert.deepInclude<object>(extract, {
      id: derivation_id,
      digest: sha256Hex(CUT),
      media_type: 'application/pdf',
      state: 'ready',
    })
    assert.lengthOf(extract.pages, 1)
  })
})
