import sharp from 'sharp'
import { assert, describe, expect, test } from 'vitest'
import type { RotatedMediaRecipeDto } from '@invimport/contracts/media'
import { MEDIA_LIMITS } from './decoder-protocol.ts'
import {
  decodeRotatedRegion,
  RotatedRegionLimitError,
  sampleRotatedWindow,
} from './rotated-region.ts'

const SIZE = 16
const BLACK = [0, 0, 0]
const RED = [230, 30, 30]
const WHITE = [255, 255, 255]

/** A black square with a red right-hand column. */
const pixels = Buffer.concat(
  Array.from({ length: SIZE * SIZE }, (_, index) =>
    Buffer.from(index % SIZE === SIZE - 1 ? RED : BLACK),
  ),
)
const raw = { width: SIZE, height: SIZE, channels: 3 as const }
const source = { input: pixels, raw, width: SIZE, height: SIZE }
const WHOLE = { centerX: 8, centerY: 8, width: SIZE, height: SIZE, cosine: 1, sine: 0 }
const at = (data: Buffer, width: number, x: number, y: number) => [
  ...data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3),
]

describe('rotated-region', () => {
  test('a window level with its source gives back its pixels', async () => {
    const { data } = await sampleRotatedWindow(source, WHOLE, { width: SIZE, height: SIZE })

    assert.isTrue(data.equals(pixels))
  })

  test('a window turned a quarter clockwise sees its source turned the other way', async () => {
    const { data } = await sampleRotatedWindow(
      source,
      { ...WHOLE, cosine: 0, sine: 1 },
      { width: SIZE, height: SIZE },
    )

    // The source's right edge comes to the top.
    assert.deepEqual(at(data, SIZE, 8, 0), RED)
    assert.deepEqual(at(data, SIZE, 8, 1), BLACK)
    assert.deepEqual(at(data, SIZE, 15, 8), BLACK)
  })

  test('what lies past the source is white', async () => {
    const { data } = await sampleRotatedWindow(
      source,
      { ...WHOLE, centerX: 0 },
      { width: SIZE, height: SIZE },
    )

    assert.deepEqual(at(data, SIZE, 0, 8), WHITE)
    assert.deepEqual(at(data, SIZE, 12, 8), BLACK)
  })

  test('a sample too large to hold is refused before any pixel is read', async () => {
    const unread = { ...source, input: Buffer.from('not an image'), raw: undefined }
    const side = Math.ceil(Math.sqrt(MEDIA_LIMITS.pixels)) + 1

    await expect(
      sampleRotatedWindow(
        unread,
        { ...WHOLE, width: 1e6, height: 1e6 },
        { width: side, height: side },
      ),
    ).rejects.toThrow(RotatedRegionLimitError)
    // A small output of a window so narrow that the whole source would be blown up with it.
    await expect(
      sampleRotatedWindow(
        unread,
        { ...WHOLE, width: 0.001, height: 0.001 },
        { width: 8, height: 8 },
      ),
    ).rejects.toThrow(RotatedRegionLimitError)
    await expect(sampleRotatedWindow(unread, WHOLE, { width: SIZE, height: SIZE })).rejects.toThrow(
      /unsupported image format/,
    )
  })

  test('a recipe’s region is decoded to a page of its own', async () => {
    const recipe: RotatedMediaRecipeDto = {
      version: 'documentary-rotated-region/1',
      source_version_id: '20000000-0000-4000-8000-000000000022',
      source_digest: 'a'.repeat(64),
      page: 3,
      source_width: SIZE,
      source_height: SIZE,
      center_x_micro: '12000000',
      center_y_micro: '8000000',
      width_micro: '8000000',
      height_micro: '4000000',
      rotation_millidegrees: 0,
      output_width: 8,
      output_height: 4,
      aspect_ratio: null,
    }
    const png = await sharp(pixels, { raw }).png().toBuffer()

    const page = await decodeRotatedRegion(
      { page: 3, width: SIZE, height: SIZE, bytes: png },
      recipe,
    )
    const { data, info } = await sharp(page.bytes).raw().toBuffer({ resolveWithObject: true })

    assert.deepInclude(page, { page: 1, width: 8, height: 4 })
    assert.deepInclude(info, { width: 8, height: 4, format: 'raw' })
    assert.deepEqual([at(data, 8, 0, 0), at(data, 8, 7, 3)], [BLACK, RED])
  })
})
