import {
  expectedRenditionSizes,
  MEDIA_TOOLCHAIN,
  renditionDimensions,
} from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'
import sharp from 'sharp'
import { assert, describe, test } from 'vitest'
import { fakePng, fakeWebp } from '#test/support/decoder-images.ts'
import { parseDecoderOutput, webpDimensions } from './decoder-output.ts'

describe('decoder-output', () => {
  function framed(
    pages: { width: number; height: number; sizes?: string[] }[],
    tamper?: (header: {
      pages: { renditions: { width: number; byte_size: number; digest: string }[] }[]
    }) => void,
    /** Rewrites a rendition's bytes before its digest is taken, so later guards are reached. */
    corrupt?: (bytes: Buffer) => Buffer,
  ) {
    const payload: Buffer[] = []
    const header = {
      state: 'ready',
      toolchain: MEDIA_TOOLCHAIN,
      pages: pages.map((spec, index) => {
        const page = fakePng(spec.width, spec.height)
        payload.push(page)
        const sizes = spec.sizes ?? expectedRenditionSizes(spec.width, spec.height)
        return {
          page: index + 1,
          width: spec.width,
          height: spec.height,
          byte_size: page.length,
          digest: sha256Hex(page),
          renditions: sizes.map((size) => {
            // An invalid size still needs bytes, so it falls back to the page's own dimensions.
            const target = renditionDimensions(spec.width, spec.height, size as 'thumb') ?? spec
            const original = fakeWebp(target.width, target.height)
            const bytes = corrupt ? corrupt(original) : original
            payload.push(bytes)
            return {
              size,
              width: target.width,
              height: target.height,
              byte_size: bytes.length,
              digest: sha256Hex(bytes),
            }
          }),
        }
      }),
    }
    tamper?.(header)
    return Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), ...payload])
  }

  test('real lossy and lossless WebP from the encoder parse to their exact size', async () => {
    const image = sharp({
      create: { width: 321, height: 123, channels: 3, background: { r: 10, g: 90, b: 200 } },
    })
    const lossy = await image.clone().webp({ quality: 80 }).toBuffer()
    const lossless = await image.clone().webp({ lossless: true }).toBuffer()
    assert.strictEqual(lossy.subarray(12, 16).toString('latin1'), 'VP8 ')
    assert.strictEqual(lossless.subarray(12, 16).toString('latin1'), 'VP8L')
    assert.deepEqual(webpDimensions(lossy), { width: 321, height: 123 })
    assert.deepEqual(webpDimensions(lossless), { width: 321, height: 123 })
  })

  test('a 30-page result with every rendition fits the decoder header bound', () => {
    const bytes = framed(Array.from({ length: 30 }, () => ({ width: 3000, height: 1000 })))
    assert.ok(bytes.indexOf(10) > 8192, 'header exceeds the old 8192-byte bound')
    const result = parseDecoderOutput(bytes)
    assert.strictEqual(result.state, 'ready')
    assert.strictEqual(result.pages.length, 30)
    assert.deepEqual(
      result.pages[29].renditions.map((item) => [item.size, item.width, item.height]),
      [
        ['thumb', 320, 107],
        ['card', 960, 320],
        ['view', 2048, 683],
      ],
    )
  })

  test('decoder output with missing, extra or mis-sized renditions is refused', () => {
    assert.throws(
      () => parseDecoderOutput(framed([{ width: 3000, height: 1000, sizes: ['thumb', 'card'] }])),
      /invalid_decoder_rendition/,
    )
    assert.throws(
      () => parseDecoderOutput(framed([{ width: 800, height: 600, sizes: ['thumb', 'card'] }])),
      /invalid_decoder_rendition|invalid_decoder_output/,
    )
    assert.throws(
      () =>
        parseDecoderOutput(
          framed([{ width: 3000, height: 1000 }], (header) => {
            header.pages[0].renditions[0].width = 321
          }),
        ),
      /invalid_decoder_rendition/,
    )
  })

  test('each rendition integrity guard refuses its own corruption', () => {
    const page = [{ width: 1000, height: 500, sizes: ['thumb', 'card'] }]
    assert.strictEqual(parseDecoderOutput(framed(page)).state, 'ready')
    // Not a WebP container, with a digest matching the corrupt bytes.
    assert.throws(
      () =>
        parseDecoderOutput(
          framed(page, undefined, (bytes) =>
            Buffer.concat([Buffer.from('JUNK'), bytes.subarray(4)]),
          ),
        ),
      /invalid_decoder_rendition/,
    )
    // A high bit set on any magic byte is not a WebP, even though `ascii` decoding would hide it.
    for (const offset of [0, 8, 12]) {
      assert.throws(
        () =>
          parseDecoderOutput(
            framed(page, undefined, (bytes) => {
              const copy = Buffer.from(bytes)
              copy[offset] |= 0x80
              return copy
            }),
          ),
        /invalid_decoder_rendition/,
      )
    }
    // A WebP whose encoded dimensions disagree with its header entry.
    assert.throws(
      () =>
        parseDecoderOutput(
          framed(page, undefined, (bytes) => {
            const copy = Buffer.from(bytes)
            copy.writeUIntLE(100, 24, 3)
            return copy
          }),
        ),
      /invalid_decoder_rendition/,
    )
    assert.throws(
      () =>
        parseDecoderOutput(
          framed(page, undefined, (bytes) => {
            const copy = Buffer.from(bytes)
            copy.writeUIntLE(10, 27, 3)
            return copy
          }),
        ),
      /invalid_decoder_rendition/,
    )
    // Correct bytes under a false digest.
    assert.throws(
      () =>
        parseDecoderOutput(
          framed(page, (header) => {
            header.pages[0].renditions[0].digest = 'b'.repeat(64)
          }),
        ),
      /decoder_output_digest_mismatch/,
    )
    // A declared length that disagrees with the payload; the framing digest and trailing checks
    // also catch this, so the length guard is defence in depth.
    assert.throws(
      () =>
        parseDecoderOutput(
          framed(page, (header) => {
            header.pages[0].renditions[0].byte_size += 1
          }),
        ),
      /invalid_decoder_rendition|decoder_output_trailing_bytes|decoder_output_digest_mismatch/,
    )
  })

  test('a failed decode is its header alone, with no pages', () => {
    const header = (state: string) =>
      JSON.stringify({ state, toolchain: MEDIA_TOOLCHAIN, pages: [] })

    for (const state of ['unsupported', 'encrypted', 'malformed', 'limit_exceeded']) {
      const parsed = parseDecoderOutput(Buffer.from(`${header(state)}\n`))
      assert.deepEqual<unknown>(parsed, { state, toolchain: MEDIA_TOOLCHAIN, pages: [] })
    }
    assert.throws(
      () => parseDecoderOutput(Buffer.from(`${header('malformed')}\nx`)),
      'decoder_output_trailing_bytes',
    )
    assert.throws(
      () => parseDecoderOutput(Buffer.from(header('malformed'))),
      'invalid_decoder_header',
    )
    assert.throws(() => parseDecoderOutput(Buffer.from('{}\n')), 'invalid_decoder_output')
  })

  test('a page is refused when its PNG is not the one its header describes', () => {
    const page = { width: 100, height: 50 }
    const valid = framed([page])
    const body = valid.indexOf(10) + 1
    const altered = (offset: number) => {
      const bytes = Buffer.from(valid)
      bytes[body + offset]! ^= 1
      return bytes
    }

    assert.strictEqual(parseDecoderOutput(valid).state, 'ready')
    assert.throws(() => parseDecoderOutput(altered(0)), 'invalid_decoder_output')
    assert.throws(() => parseDecoderOutput(altered(19)), 'decoder_png_dimensions_mismatch')
    assert.throws(() => parseDecoderOutput(altered(30)), 'decoder_output_digest_mismatch')
    assert.throws(
      () => parseDecoderOutput(Buffer.concat([valid, Buffer.from('x')])),
      'decoder_output_trailing_bytes',
    )
  })
})
