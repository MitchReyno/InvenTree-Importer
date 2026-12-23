import type { Route } from '@invimport/test-kit/fake-pool'
import { sha256Hex, type TestHooks, testCleanup } from '@invimport/test-kit'
import { observationCropRevision } from '@invimport/contracts/media'
import { testId } from '@invimport/contracts/testing'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  PAGE,
  photoDigest,
  photoIds,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { mediaContent } from './content.service.ts'

const { original, preview } = photoIds(1)
const PAGE_DIGEST = sha256Hex(Buffer.from('page'))
const THUMB_DIGEST = sha256Hex(Buffer.from('thumb'))

/** The photo's page preview, with a rendition only at thumbnail size. */
const pages: Route[] = [
  {
    match: /^select "blob_digest", "version_id" from "media_preview"/,
    reply: (values) =>
      values.includes(preview) ? [[Buffer.from(PAGE_DIGEST, 'hex'), original]] : [],
  },
  {
    match: /^select "blob_digest" from "media_preview" /,
    reply: () => [[Buffer.from(PAGE_DIGEST, 'hex')]],
  },
  {
    match: 'from "media_preview_rendition"',
    reply: (values) => (values.includes('thumb') ? [[Buffer.from(THUMB_DIGEST, 'hex')]] : []),
  },
]

/** The batch's content, whose store holds each blob's own digest unless `blobs` gives bytes. */
function content(batch: FakeMediaBatch = {}, blobs: Record<string, Buffer> = {}) {
  const { pool, binding } = fakeMediaBatch({
    ...batch,
    routes: [...(batch.routes ?? []), ...pages],
  })
  const store = {
    read: async (digest: string) => blobs[digest] ?? Buffer.from(digest),
  } as unknown as BlobStore
  return mediaContent(pool, binding, store)
}
const removedPhoto = { photos: [{ n: 1, removed: true }] }

async function cacheDirectory(t: TestHooks) {
  const directory = await mkdtemp(join(tmpdir(), 'media-content-'))
  testCleanup(t).after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

describe('content.service', () => {
  test('an original is read by its version, and not once removed or unknown', async () => {
    assert.strictEqual((await content().original(FAKE_BATCH, original)).toString(), photoDigest(1))
    await expect(content().original(FAKE_BATCH, testId('c', 9))).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(content(removedPhoto).original(FAKE_BATCH, original)).rejects.toMatchObject({
      code: 'media_evidence_removed',
    })
  })

  test('a page is served at a size that has no rendition from the page itself', async () => {
    const thumb = await content().preview(FAKE_BATCH, preview, 'thumb')
    const card = await content().preview(FAKE_BATCH, preview, 'card')
    const full = await content().preview(FAKE_BATCH, preview, 'full')

    assert.deepInclude(thumb, { digest: THUMB_DIGEST, rendition: true })
    assert.deepInclude(card, { digest: PAGE_DIGEST, rendition: false })
    assert.deepInclude(full, { digest: PAGE_DIGEST, rendition: false })
    assert.strictEqual(thumb.bytes.toString(), THUMB_DIGEST)
  })

  test('a removed photo keeps only its thumbnail', async () => {
    const removed = content(removedPhoto)

    assert.isTrue((await removed.preview(FAKE_BATCH, preview, 'thumb')).rendition)
    for (const size of ['card', 'full'] as const) {
      await expect(removed.preview(FAKE_BATCH, preview, size)).rejects.toMatchObject({
        code: 'media_evidence_removed',
      })
    }
    await expect(removed.preview(FAKE_BATCH, testId('e', 9), 'thumb')).rejects.toMatchObject({
      code: 'not_found',
    })
  })

  test('a figure and a proposed crop say why there is no picture yet', async () => {
    const rendered = (row?: object) => {
      const reply = () =>
        row ? [{ removed: false, state: 'ready', digest: THUMB_DIGEST, ...row }] : []
      const media = content({
        routes: [
          { match: 'FROM public.processing_question_figure f', reply },
          { match: 'FROM public.processing_proposal_image i', reply },
        ],
      })
      const figure = { jobId: testId('8', 1), questionId: testId('8', 2), index: 1 }
      return [
        media.questionFigure(FAKE_BATCH, figure, 'view'),
        media.proposalImage(FAKE_BATCH, { proposalId: testId('8', 3), index: 1 }, 'view'),
      ]
    }

    for (const picture of await Promise.all(rendered({}))) {
      assert.deepEqual(picture, { bytes: Buffer.from(THUMB_DIGEST), mediaType: 'image/webp' })
    }
    for (const [row, code] of [
      [undefined, 'not_found'],
      [{ removed: true }, 'not_found'],
      [{ state: 'queued', digest: null }, 'figure_preparing'],
      [{ state: 'failed', digest: null }, 'figure_render_failed'],
      [{ state: null, digest: null }, 'figure_render_failed'],
    ] as const) {
      for (const refused of rendered(row).map((asked) => expect(asked).rejects)) {
        await refused.toMatchObject({ code })
      }
    }
  })

  describe('a crop of a page', () => {
    /** A page that is red but for a blue square in its corner. */
    const page = () =>
      sharp({ create: { ...PAGE, channels: 3, background: '#ff0000' } })
        .composite([
          {
            input: { create: { width: 64, height: 64, channels: 3, background: '#0000ff' } },
            left: 0,
            top: 0,
          },
        ])
        .png()
        .toBuffer()
    const corner = { x: 0, y: 0, width: 64, height: 64 }

    const viewed = (region: object): Route[] => [
      {
        match: 'FROM public.agent_session_outbox o',
        reply: () => [
          {
            payload: {
              evidence_id: photoIds(1).evidence,
              version_id: original,
              page: 1,
              region,
              delivered: {
                width: 32,
                height: 32,
                media_type: 'image/png',
                sha256: sha256Hex('delivered'),
              },
            },
          },
        ],
      },
      { match: 'AS removed FROM public.media_version v', reply: () => [{ removed: false }] },
      {
        match: 'SELECT id, width, height FROM public.media_preview',
        reply: () => [{ id: preview, ...PAGE }],
      },
    ]
    const view = { jobId: testId('8', 1), attemptId: testId('8', 2), seq: '1' }

    test('a recorded view is cut again at the size delivered', async (t) => {
      const media = content({ routes: viewed(corner) }, { [PAGE_DIGEST]: await page() })

      const crop = await media.photoViewCrop(FAKE_BATCH, view, await cacheDirectory(t))

      const { data, info } = await sharp(crop.bytes).raw().toBuffer({ resolveWithObject: true })
      assert.deepInclude(info, { width: 32, height: 32 })
      assert.deepEqual([...data.subarray(0, 3)], [0, 0, 255])
    })

    test('a view that no longer fits its page is a conflict', async (t) => {
      const outside = { x: 600, y: 0, width: 64, height: 64 }

      await expect(
        content({ routes: viewed(outside) }).photoViewCrop(
          FAKE_BATCH,
          view,
          await cacheDirectory(t),
        ),
      ).rejects.toMatchObject({ code: 'region_preview_mismatch' })
    })

    test('an observation is cut from the revision asked for, and no other', async (t) => {
      const region = { kind: 'pixels', ...corner, source_width: 640, source_height: 480 } as const
      const observed: Route = {
        match: 'FROM public.capture_evidence_observation o WHERE o.batch_id=$1 AND o.id=$2',
        reply: () => [{ version_id: original, page: 1, region, preview_id: preview }],
      }
      const media = content({ routes: [observed] }, { [PAGE_DIGEST]: await page() })
      const directory = await cacheDirectory(t)
      const cut = (rev?: string) =>
        media.observationCrop(FAKE_BATCH, testId('8', 4), directory, 'full', rev)

      const { bytes } = await cut(observationCropRevision(original, 1, region))

      assert.deepInclude(await sharp(bytes).metadata(), { width: 64, height: 64 })
      await expect(cut(observationCropRevision(original, 2, region))).rejects.toMatchObject({
        code: 'region_revision_conflict',
      })
    })

    test('an observation of a removed photo, or with no page to cut, has no crop', async (t) => {
      const directory = await cacheDirectory(t)
      const cut = (row: object[], batch: FakeMediaBatch = {}) =>
        content({
          ...batch,
          routes: [{ match: 'FROM public.capture_evidence_observation o WHERE', reply: () => row }],
        }).observationCrop(FAKE_BATCH, testId('8', 4), directory)
      const observed = {
        version_id: original,
        page: 1,
        region: { kind: 'lines', from_line: 1, to_line: 2 },
        preview_id: preview,
      }

      await expect(cut([])).rejects.toMatchObject({ code: 'not_found' })
      await expect(cut([observed])).rejects.toMatchObject({ code: 'not_found' })
      await expect(cut([observed], removedPhoto)).rejects.toMatchObject({
        code: 'media_evidence_removed',
      })
    })
  })
})
