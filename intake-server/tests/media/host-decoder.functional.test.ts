import { useSystemClock } from '#test/support/clocks.ts'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import sharp from 'sharp'
import { mediaService } from '#/media/media.service.ts'
import { manualFixture } from '#test/support/manual.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import {
  HOST_TEST_DECODER_IMAGE,
  hostLauncher,
  installHostDecoder,
  type DecoderLaunch,
} from '#test/support/host-decoder.ts'
import { describe } from 'node:test'

useSystemClock()

describe('host-decoder', () => {
  /** Uploads a known-good PNG, decodes it with `launch` behind a host dispatcher, and reads it back. */
  async function decodeUpload(launch?: DecoderLaunch) {
    const fixture = await manualFixture({ media: true })
    try {
      const hostDecoder = await installHostDecoder(launch)
      try {
        const seeded = await fixture.seedCapture()
        assert.ok(fixture.store)
        const repository = mediaService(fixture.db.pool, fixture.config, fixture.store)
        const png = await sharp({
          create: { width: 4, height: 3, channels: 3, background: '#3a7bd5' },
        })
          .png()
          .toBuffer()
        await repository.upload(seeded.batch.id, randomUUID(), '1', 'Known-good packet', png)
        await decodeQueuedMedia(fixture.db.pool, fixture.store, fixture.config, hostDecoder.image)
        const snapshot = await repository.snapshot(seeded.batch.id)
        return snapshot.evidence[0].versions[0]
      } finally {
        await hostDecoder.restore()
      }
    } finally {
      await fixture.dispose()
    }
  }

  test('a host decode is stored ready and names the host test image', async () => {
    const version = await decodeUpload()
    assert.equal(version.state, 'ready')
    assert.equal(version.pages.length, 1)
    assert.match(version.decoder_build ?? '', new RegExp(`;${HOST_TEST_DECODER_IMAGE}$`))
  })

  test('a host decode that fails is stored as interrupted', async () => {
    const version = await decodeUpload(hostLauncher({ program: ['-e', 'process.exit(1)'] }))
    assert.equal(version.state, 'interrupted')
    assert.deepEqual(version.pages, [])
  })
})
