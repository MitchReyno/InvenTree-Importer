import { GRID_MIN_PREVIEW_WIDTH } from '@invimport/contracts/media'
import type { GridInput, PreviewInput, ViewInput } from '@invimport/media-decoder/protocol'
import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  decodedPage,
  decoderReply,
  describedImage,
  extractedPage,
  fakePng,
  renditionsOf,
} from '#test/support/decoder-images.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import {
  DECODER_IMAGE,
  packetHeader,
  renderedView,
  scriptedDecoder,
} from '#test/support/scripted-decoder.ts'
import {
  decodeIsolated,
  extractIsolated,
  gridIsolated,
  logoMatchIsolated,
  previewIsolated,
  renderIsolated,
  renderViewIsolated,
} from './decoder-runner.ts'

useSystemClock()

const page = fakePng(1000, 500)
const digest = sha256Hex(page)
const source = { digest, bytes: page, width: 1000, height: 500 }
const body = (packet: Buffer) => packet.subarray(packet.indexOf(10) + 1)

/** Runs one request against a decoder giving `reply`, and what it was sent. */
async function sent<T>(
  t: TestHooks,
  reply: Buffer | ((packet: Buffer) => Buffer),
  run: () => Promise<T>,
) {
  const { packets } = await scriptedDecoder(t, (packet) =>
    typeof reply === 'function' ? reply(packet) : reply,
  )
  const result = await run()
  return { result, header: packetHeader(packets[0]!), bytes: body(packets[0]!) }
}

describe('decoder-runner', () => {
  test('a page extract sends the PDF whole with its range, and refuses a range it can’t make', async (t) => {
    const pdf = Buffer.from('%PDF-1.7 three pages')
    const input = {
      version: 'media-extract/1' as const,
      digest: sha256Hex(pdf),
      bytes: pdf,
      first_page: 3,
      last_page: 3,
    }
    const cut = Buffer.from('%PDF-1.7 one page')

    const { header, bytes, result } = await sent(t, extractedPage(cut, 100, 50), () =>
      extractIsolated(DECODER_IMAGE, input),
    )

    const { bytes: _pdf, ...asked } = input
    assert.deepEqual(header, asked)
    assert.isTrue(bytes.equals(pdf))
    assert.deepEqual(result.state === 'ready' && result.extract, cut)
    await expect(extractIsolated(DECODER_IMAGE, { ...input, last_page: 40 })).rejects.toThrow(
      'invalid_decode_input',
    )
  })

  test('an upload is sent whole after its header, and its pages come back', async (t) => {
    const input = { version: 'media-decode/1', digest, bytes: page } as const

    const { result, header, bytes } = await sent(t, decodedPage(1000, 500), () =>
      decodeIsolated(DECODER_IMAGE, input),
    )

    assert.deepEqual(header, { version: 'media-decode/1', digest, recipe: null })
    assert.isTrue(bytes.equals(page))
    assert.strictEqual(result.state, 'ready')
    assert.deepEqual(
      result.pages.map(({ width, height }) => [width, height]),
      [[1000, 500]],
    )
  })

  test('only a pinned image is run', async () => {
    const input = { version: 'media-decode/1', digest, bytes: page } as const

    for (const image of ['decoder:latest', `sha256:${'A'.repeat(64)}`, `${DECODER_IMAGE}0`]) {
      await expect(decodeIsolated(image, input)).rejects.toThrow('immutable_decoder_image_required')
    }
  })

  test('renditions are asked for at the page’s own size', async (t) => {
    const { headers, images } = renditionsOf(1000, 500)
    const reply = decoderReply({ state: 'ready', renditions: headers }, ...images)

    const { result, header } = await sent(t, reply, () =>
      renderIsolated(DECODER_IMAGE, { version: 'media-renditions/1', ...source }),
    )

    assert.deepInclude(header, { digest, width: 1000, height: 500 })
    assert.lengthOf(result.renditions, 2)
  })

  test('a view is asked for by its recipe, with its marks', async (t) => {
    const crop = croppedFrom({ ...originalVersion(1), digest }, 2).recipe as ViewInput['recipe']
    const small = { ...source, bytes: fakePng(100, 100), width: 100, height: 100 }
    const input = {
      version: 'media-view/1',
      ...small,
      digest: sha256Hex(small.bytes),
      recipe: crop,
      marks: null,
    } as const

    const { result, header } = await sent(t, renderedView, () =>
      renderViewIsolated(DECODER_IMAGE, input),
    )

    assert.deepEqual([header.recipe, header.marks], [crop, null])
    assert.strictEqual(result.state, 'ready')
  })

  test('a preview sends its pages in order, each named by its size', async (t) => {
    const pages = [originalVersion(1), originalVersion(2)].map((version, index) => {
      const bytes = fakePng(100, 100 + index)
      return {
        source_version_id: version.versionId,
        source_digest: version.digest,
        page: 1,
        digest: sha256Hex(bytes),
        width: 100,
        height: 100 + index,
        bytes,
      }
    })
    const plain = croppedFrom(originalVersion(1), 3)
      .recipe as PreviewInput['crops'][number]['recipe']
    // Only a crop that asks for white balance can be refused for its hue.
    const recipe = { ...plain, light: { ...plain.light, white_balance: true } }
    // One row of the montage (`MONTAGE_GEOMETRY` in `media-decoder/src/preview.ts`).
    const montage = fakePng(1440, 382)
    const crops = [{ state: 'refused', label: 'A', reason: 'white_balance_hue_guard' }]
    const reply = decoderReply(
      { state: 'ready', montage: describedImage(montage, 1440, 382), crops },
      montage,
    )

    const { header, bytes } = await sent(t, reply, () =>
      previewIsolated(DECODER_IMAGE, {
        version: 'media-preview/1',
        pages,
        crops: [{ label: 'A', page: 0, recipe }],
      } as PreviewInput),
    )

    const described = pages.map(({ bytes: image, ...named }) => ({
      ...named,
      byte_size: image.length,
    }))
    assert.deepEqual(header.pages, described)
    assert.isTrue(bytes.equals(Buffer.concat(pages.map((item) => item.bytes))))
  })

  test('a grid and a logo match send the page after the question asked of it', async (t) => {
    // The query's own row of the sheet (`SHEET_GEOMETRY` in `media-decoder/src/logo-match.ts`).
    const sheet = fakePng(1000, 140)
    const failed = decoderReply({ state: 'limit_exceeded' })
    const grid = {
      version: 'media-grid/1',
      ...source,
      region: null,
      preview_width: GRID_MIN_PREVIEW_WIDTH,
      step: null,
      object: null,
      boxes: [],
    } satisfies GridInput
    const match = {
      version: 'media-logo-match/1',
      ...source,
      view: {
        region: { x: 0, y: 0, width: 100, height: 100 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      top: 3,
    } as const

    const inspected = await sent(t, failed, () => gridIsolated(DECODER_IMAGE, grid))
    const matched = await sent(
      t,
      decoderReply(
        { state: 'ready', sheet: describedImage(sheet, 1000, 140), candidates: [] },
        sheet,
      ),
      () => logoMatchIsolated(DECODER_IMAGE, match),
    )

    const { bytes: _page, ...asked } = grid
    assert.deepEqual(inspected.header, asked)
    assert.isTrue(inspected.bytes.equals(page))
    assert.strictEqual(inspected.result.state, 'limit_exceeded')
    assert.deepInclude(matched.header, { version: 'media-logo-match/1', top: 3 })
    assert.strictEqual(matched.result.state, 'ready')
  })
})
