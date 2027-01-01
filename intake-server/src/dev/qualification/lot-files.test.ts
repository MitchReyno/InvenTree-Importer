import { assert, describe, expect, test } from 'vitest'
import sharp from 'sharp'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { useClock } from '#test/support/clocks.ts'
import { instantClock, qualificationWorld } from '#test/support/qualification-world.ts'
import type { AppApi } from './app-api.ts'
import { openBatch } from './batch.ts'
import { lotFiles, onePagePdf, picture } from './lot-files.ts'

describe('lot-files', () => {
  /** A batch's media, whose uploads are decoded by the second read. */
  function mediaApp({ decoded = 'ready', crop = 'ready' }: Record<string, string> = {}) {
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
        derivations: changes
          .filter(({ kind }) => kind === 'select_images')
          .flatMap(({ part_image, stock_images }) => [part_image, ...(stock_images as unknown[])])
          .filter((recipe) => recipe !== null)
          .map((recipe) => {
            const { source_version_id: of } = recipe as { source_version_id: string }
            const made = crop === 'ready' ? `crop-${of}` : null
            return { state: crop, recipe: { source_version_id: of }, version_id: made }
          }),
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
    assert.deepEqual(await lotFiles(app, 'abc').images('batch', 'lot', true), {
      partImage: 'crop-v-Photo 1',
      stockImage: 'crop-v-Photo 2',
    })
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
    const chosen = await lotFiles(app, 'abc').datasheet('batch', 'lot', 'part')
    assert.strictEqual(chosen, 'v-Datasheet 1')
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
    await expect(
      lotFiles(mediaApp({ decoded: 'malformed' }).app, 'abc').images('b', 'l', false),
    ).rejects.toThrow('Photo 1 was not decoded: malformed')
  })

  test('a crop that can’t be made stops the round', async (t) => {
    useClock(t, instantClock())
    const { app } = mediaApp({ crop: 'limit_exceeded' })
    await expect(lotFiles(app, 'abc').images('b', 'l', false)).rejects.toThrow(
      'a crop was not made: limit_exceeded',
    )
  })

  test('two runs send no file the same', async (t) => {
    const sent: Buffer[] = []
    for (const stamp of ['abc', 'abd']) {
      const { tools } = qualificationWorld(t)
      const app: AppApi = {
        ...tools.app,
        upload: (batchId, revision, label, bytes) => {
          sent.push(bytes)
          return tools.app.upload(batchId, revision, label, bytes)
        },
      }
      const batch = await openBatch(app, { title: stamp, location: '4' })
      const files = lotFiles(app, stamp)
      await files.images(batch.id, batch.lotIds[0]!, true)
      await files.datasheet(batch.id, batch.lotIds[0]!, batch.partId)
    }
    assert.strictEqual(new Set(sent.map((bytes) => bytes.toString('base64'))).size, 6)
  })

  test('each file is what its type says', async () => {
    const one = await picture('one')
    assert.strictEqual((await sharp(one).metadata()).format, 'png')
    const pdf = onePagePdf('abc 3').toString('latin1')
    const start = Number(/startxref\n(\d+)/.exec(pdf)![1])
    assert.strictEqual(pdf.slice(start, start + 4), 'xref')
    const [, offset] = /\n(\d{10}) 00000 n \n/.exec(pdf)!
    assert.strictEqual(pdf.slice(Number(offset), Number(offset) + 7), '1 0 obj')
  })
})
