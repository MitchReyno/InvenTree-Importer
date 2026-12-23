import sharp from 'sharp'
import { assert, describe, test } from 'vitest'
import {
  boundedImage,
  evidenceImageMode,
  recordMediaDelivery,
  releaseImageBudget,
  reserveImageBudget,
} from './image-delivery.service.ts'
import type { DeliveredMedia, SessionToolContext } from './session-tool-context.ts'

describe('image delivery', () => {
  test('evidence images are previews unless originals are asked for by name', () => {
    assert.strictEqual(evidenceImageMode(undefined), 'preview')
    assert.strictEqual(evidenceImageMode(''), 'preview')
    assert.strictEqual(evidenceImageMode('preview'), 'preview')
    assert.strictEqual(evidenceImageMode('original'), 'original')
    assert.throws(() => evidenceImageMode('Original'), /^invalid_vm_evidence_image$/)
  })

  test("deliveries add up by job, version and attempt without mixing attempts' pages", () => {
    const media: DeliveredMedia = new Map()
    recordMediaDelivery(media, 'job', 'photo', { attemptId: 'first', page: 1 })
    recordMediaDelivery(media, 'job', 'photo', { attemptId: 'first', page: 3 })
    recordMediaDelivery(media, 'job', 'photo', { attemptId: 'first', page: 3 })
    recordMediaDelivery(media, 'job', 'photo', { attemptId: 'second', page: 2 })
    recordMediaDelivery(media, 'job', 'label', { attemptId: 'second', page: 1 })
    recordMediaDelivery(media, 'other', 'photo', { attemptId: 'third', page: 1 })

    assert.deepEqual(
      media,
      new Map([
        [
          'job',
          new Map([
            [
              'photo',
              new Map([
                ['first', new Set([1, 3])],
                ['second', new Set([2])],
              ]),
            ],
            ['label', new Map([['second', new Set([1])]])],
          ]),
        ],
        ['other', new Map([['photo', new Map([['third', new Set([1])]])]])],
      ]),
    )
  })

  describe('the image budget of a run', () => {
    const BUDGET = 8_388_608

    /** Only the delivery mode and the budget are read from the context here. */
    function context(evidenceDelivery?: SessionToolContext['evidenceDelivery']) {
      return { evidenceDelivery, imageBudget: new Map() } as unknown as SessionToolContext
    }

    test('inline images may use the last byte of the budget, and none past it', () => {
      const inline = context('inline')
      assert.isTrue(reserveImageBudget(inline, 'run', BUDGET - 10))
      assert.isFalse(reserveImageBudget(inline, 'run', 11))
      assert.strictEqual(inline.imageBudget.get('run'), BUDGET - 10)
      assert.isTrue(reserveImageBudget(inline, 'run', 10))
      assert.strictEqual(inline.imageBudget.get('run'), BUDGET)
      assert.isFalse(reserveImageBudget(inline, 'run', 1))
      assert.isTrue(reserveImageBudget(inline, 'another run', BUDGET))
    })

    test('releasing a reservation gives its bytes back and forgets an unused run', () => {
      const inline = context('inline')
      reserveImageBudget(inline, 'run', BUDGET)
      releaseImageBudget(inline, 'run', 100)
      assert.strictEqual(inline.imageBudget.get('run'), BUDGET - 100)
      assert.isTrue(reserveImageBudget(inline, 'run', 100))

      releaseImageBudget(inline, 'run', BUDGET)
      assert.isFalse(inline.imageBudget.has('run'))
    })

    test('images a guest writes to files are neither counted nor refused', () => {
      for (const files of [context(), context('file')]) {
        assert.isTrue(reserveImageBudget(files, 'run', BUDGET + 1))
        releaseImageBudget(files, 'run', 1)
        assert.strictEqual(files.imageBudget.size, 0)
      }
    })
  })

  describe('a bounded image', () => {
    /** A flat image, or a noisy one that compresses as badly as a detailed photo. */
    function picture(width: number, height: number, noisy = false) {
      const base = { width, height, channels: 3 as const, background: { r: 40, g: 90, b: 160 } }
      return sharp({
        create: noisy ? { ...base, noise: { type: 'gaussian', mean: 128, sigma: 60 } } : base,
      })
        .png({ compressionLevel: 1 })
        .toBuffer()
    }

    async function bounded(
      size: { width: number; height: number },
      longEdge: number,
      options: { lossless: boolean; noisy?: boolean },
    ) {
      const source = await picture(size.width, size.height, options.noisy)
      const image = await boundedImage(source, size, longEdge, options.lossless)
      assert.isNotNull(image)
      const { format, width, height } = await sharp(image.bytes).metadata()
      return {
        format,
        decoded: { width, height },
        bytes: image.bytes.length,
        described: { type: image.mediaType, size: [image.width, image.height], scale: image.scale },
      }
    }

    test('one that already fits keeps its size, in the encoding asked for', async () => {
      const size = { width: 400, height: 300 }
      const png = await bounded(size, 400, { lossless: true })
      assert.strictEqual(png.format, 'png')
      assert.deepEqual(png.decoded, size)
      assert.deepEqual(png.described, { type: 'image/png', size: [400, 300], scale: 1 })

      const jpeg = await bounded(size, 400, { lossless: false })
      assert.strictEqual(jpeg.format, 'jpeg')
      assert.deepEqual(jpeg.described, { type: 'image/jpeg', size: [400, 300], scale: 1 })
    })

    test('a larger one shrinks to the long edge and says by how much', async () => {
      const image = await bounded({ width: 300, height: 900 }, 768, { lossless: true })
      assert.deepEqual(image.decoded, { width: 256, height: 768 })
      assert.deepEqual(image.described, {
        type: 'image/png',
        size: [256, 768],
        scale: 0.8533,
      })
    })

    test('one whose PNG is too large to send comes back as a JPEG that fits', async () => {
      const size = { width: 900, height: 700 }
      const image = await bounded(size, 2576, { lossless: true, noisy: true })
      assert.strictEqual(image.format, 'jpeg')
      assert.deepEqual(image.described, { type: 'image/jpeg', size: [900, 700], scale: 1 })
      assert.isAtMost(image.bytes, 1_310_720)
    })
  })
})
