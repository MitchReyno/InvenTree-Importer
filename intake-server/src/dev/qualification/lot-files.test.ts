import { assert, describe, expect, test } from 'vitest'
import sharp from 'sharp'
import type { MediaSnapshotDto, MediaVersionDto } from '@invimport/contracts'
import { useClock } from '#test/support/clocks.ts'
import { instantClock, qualificationWorld } from '#test/support/qualification-world.ts'
import type { AppApi } from './app-api.ts'
import { openBatch } from './batch.ts'
import { lotFiles, onePagePdf, picture } from './lot-files.ts'

describe('lot-files', () => {
  /** A batch's media, whose uploads are decoded by the second read. */
  function mediaApp(decoded: MediaVersionDto['state'] = 'ready') {
    const evidence: { id: string; reads: number }[] = []
    const changes: Record<string, unknown>[] = []
    const app = {
      get: async () => ({
        revision: '1',
        evidence: evidence.map((file) => {
          file.reads += 1
          const state = file.reads > 1 ? decoded : 'queued'
          const pages = [{ page: 1, width: 64, height: 48 }]
          return { id: file.id, versions: [{ id: `v-${file.id}`, digest: 'd', state, pages }] }
        }),
        derivations: [{ state: 'ready' }],
      }),
      send: async (_path: string, { change }: { change: Record<string, unknown> }) => {
        changes.push(change)
      },
      upload: async (_batch: string, _revision: string, label: string) => {
        evidence.push({ id: label, reads: 0 })
        return { evidence_id: label, version: { id: `v-${label}` } }
      },
    } as unknown as AppApi
    return { app, changes }
  }

  test('each photo is decoded and linked, then the whole of each is confirmed', async (t) => {
    useClock(t, instantClock())
    const { app, changes } = mediaApp()
    await lotFiles(app).images('batch', 'lot', true)
    assert.deepEqual(
      changes.map(({ kind }) => kind),
      ['link', 'link', 'select_images'],
    )
    assert.deepInclude(changes[2]!.part_image, { source_version_id: 'v-Photo 1', page_width: 64 })
    assert.strictEqual((changes[2]!.stock_images as unknown[]).length, 1)
  })

  test('the PDF is chosen as its Part’s datasheet', async (t) => {
    useClock(t, instantClock())
    const { app, changes } = mediaApp()
    await lotFiles(app).datasheet('batch', 'lot', 'part')
    assert.deepInclude(changes[1], {
      kind: 'select_attachment',
      subject_id: 'part',
      version_id: 'v-Datasheet 1',
    })
  })

  test('a file and a choice the media worker’s edit overtook are sent again', async (t) => {
    for (const on of [/originals$/, /commands$/]) {
      const { tools } = qualificationWorld(t, { races: { on, times: 1 } })
      const batch = await openBatch(tools.app, { title: 'One', location: '4' })
      await tools.files.images(batch.id, batch.lotIds[0]!, true)
      const { evidence } = await tools.app.get<MediaSnapshotDto>(`/batches/${batch.id}/media`)
      assert.strictEqual(evidence.length, 2)
    }
  })

  test('a file the decoder can’t read stops the round', async (t) => {
    useClock(t, instantClock())
    await expect(lotFiles(mediaApp('malformed').app).images('b', 'l', false)).rejects.toThrow(
      'Photo 1 was not decoded: malformed',
    )
  })

  test('each file differs from the last and is what its type says', async () => {
    const [one, two] = [await picture(1), await picture(2)]
    assert.isFalse(one.equals(two))
    assert.strictEqual((await sharp(one).metadata()).format, 'png')
    const pdf = onePagePdf(3).toString('latin1')
    const start = Number(/startxref\n(\d+)/.exec(pdf)![1])
    assert.strictEqual(pdf.slice(start, start + 4), 'xref')
    const [, offset] = /\n(\d{10}) 00000 n \n/.exec(pdf)!
    assert.strictEqual(pdf.slice(Number(offset), Number(offset) + 7), '1 0 obj')
  })
})
