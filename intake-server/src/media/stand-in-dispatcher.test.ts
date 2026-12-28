import { createHash } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import sharp from 'sharp'
import { useSystemClock } from '#test/support/clocks.ts'
import { decodeIsolated, renderIsolated } from '#/media/decoder-runner.ts'
import { parseDecoderOutput, parseRenditionOutput } from '#/media/decoder-output.ts'
import {
  IN_PROCESS_DECODER_IMAGE,
  inProcessDecodePacket,
  installInProcessDispatcher,
} from '#test/support/stand-in-dispatcher.ts'

useSystemClock()

describe('stand-in-dispatcher (in-process mode)', () => {
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

  test('inProcessDecodePacket frames media-decode/1 and media-renditions/1 for the real parsers', async () => {
    const png = await sharp({
      create: { width: 640, height: 480, channels: 3, background: '#406080' },
    })
      .png()
      .toBuffer()
    const decodePacket = Buffer.concat([
      Buffer.from(
        JSON.stringify({
          version: 'media-decode/1',
          digest: sha256(png),
          recipe: null,
        }) + '\n',
      ),
      png,
    ])
    const decoded = parseDecoderOutput(await inProcessDecodePacket(decodePacket))
    assert.strictEqual(decoded.state, 'ready')
    assert.strictEqual(decoded.pages.length, 1)
    assert.strictEqual(decoded.pages[0].width, 640)
    assert.strictEqual(decoded.pages[0].height, 480)
    assert.deepEqual(
      decoded.pages[0].renditions.map((item) => item.size),
      ['thumb'],
    )

    const page = decoded.pages[0].bytes
    const renditionPacket = Buffer.concat([
      Buffer.from(
        JSON.stringify({
          version: 'media-renditions/1',
          digest: sha256(page),
          width: 640,
          height: 480,
        }) + '\n',
      ),
      page,
    ])
    const rendered = parseRenditionOutput(await inProcessDecodePacket(renditionPacket), {
      width: 640,
      height: 480,
    })
    assert.strictEqual(rendered.state, 'ready')
    assert.deepEqual(
      rendered.renditions.map((item) => item.size),
      ['thumb'],
    )

    const mismatchPacket = Buffer.concat([
      Buffer.from(
        JSON.stringify({
          version: 'media-renditions/1',
          digest: sha256(page),
          width: 999,
          height: 480,
        }) + '\n',
      ),
      page,
    ])
    const malformed = parseRenditionOutput(await inProcessDecodePacket(mismatchPacket), {
      width: 999,
      height: 480,
    })
    assert.strictEqual(malformed.state, 'malformed')
    assert.deepEqual(malformed.renditions, [])

    const badBytes = Buffer.from('not an image')
    const unsupportedPacket = Buffer.concat([
      Buffer.from(
        JSON.stringify({
          version: 'media-decode/1',
          digest: sha256(badBytes),
          recipe: null,
        }) + '\n',
      ),
      badBytes,
    ])
    const unsupported = parseDecoderOutput(await inProcessDecodePacket(unsupportedPacket))
    assert.strictEqual(unsupported.state, 'unsupported')

    await expect(inProcessDecodePacket(Buffer.from('no-newline'))).rejects.toThrow(
      'invalid_decoder_header',
    )
  })

  test('installInProcessDispatcher serves decode and renditions, refuses unknown images and supports fail mode', async () => {
    const dispatcher = await installInProcessDispatcher()
    try {
      const png = await sharp({
        create: { width: 400, height: 300, channels: 3, background: '#406080' },
      })
        .png()
        .toBuffer()
      const decoded = await decodeIsolated(dispatcher.image, {
        version: 'media-decode/1',
        digest: sha256(png),
        bytes: png,
      })
      assert.strictEqual(decoded.state, 'ready')
      assert.strictEqual(decoded.pages[0].width, 400)

      const page = decoded.pages[0].bytes
      const rendered = await renderIsolated(dispatcher.image, {
        version: 'media-renditions/1',
        digest: sha256(page),
        width: 400,
        height: 300,
        bytes: page,
      })
      assert.strictEqual(rendered.state, 'ready')
      assert.strictEqual(rendered.renditions[0].size, 'thumb')

      const missingImage = `sha256:${'0'.repeat(64)}`
      assert.notStrictEqual(missingImage, IN_PROCESS_DECODER_IMAGE)
      await expect(
        renderIsolated(missingImage, {
          version: 'media-renditions/1',
          digest: sha256(page),
          width: 400,
          height: 300,
          bytes: page,
        }),
      ).rejects.toThrow(/decoder_dispatch_refused/)

      dispatcher.set('fail')
      await expect(
        decodeIsolated(dispatcher.image, {
          version: 'media-decode/1',
          digest: sha256(png),
          bytes: png,
        }),
      ).rejects.toThrow(/decoder_dispatch_refused/)
    } finally {
      await dispatcher.restore()
    }
  })
})
