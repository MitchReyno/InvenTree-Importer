import { createHash, randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import sharp from 'sharp'
import {
  assertMediaGridOutputHeader,
  assertMediaLogoMatchOutputHeader,
  assertMediaPreviewOutputHeader,
} from '@invimport/contracts/media'
import { fakeImageOperations } from '#test/support/fake-image-operations.ts'

describe('fakeImageOperations', () => {
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
  const described = (image: { width: number; height: number; bytes: Buffer }) => ({
    width: image.width,
    height: image.height,
    byte_size: image.bytes.length,
    digest: sha256(image.bytes),
  })

  test('grid, preview and logo satisfy the decoder output contracts and record calls', async () => {
    const page = await sharp({
      create: { width: 768, height: 512, channels: 3, background: '#406080' },
    })
      .png()
      .toBuffer()
    const pageDigest = sha256(page)
    const calls: string[] = []
    const ops = fakeImageOperations(calls)

    const grid = await ops.grid({
      version: 'media-grid/1',
      digest: pageDigest,
      width: 768,
      height: 512,
      bytes: page,
      region: { x: 100, y: 50, width: 300, height: 200 },
      preview_width: 600,
      step: null,
      object: null,
      boxes: [{ name: 'part', box: { x: 150, y: 80, width: 120, height: 120 } }],
    })
    if (grid.state !== 'ready') throw new Error(`expected ready grid, got ${grid.state}`)
    assertMediaGridOutputHeader({ ...grid, image: described(grid.image) })
    assert.strictEqual((await sharp(grid.image.bytes).metadata()).width, grid.image.width)
    assert.strictEqual(grid.step, 20)
    assert.strictEqual(grid.x_labels[0], 120)
    assert.ok(grid.x_labels.every((x) => x > 100 && x < 400))

    const sourceId = randomUUID()
    const sourceDigest = sha256(Buffer.from('source-bytes'))
    const preview = await ops.preview({
      version: 'media-preview/1',
      pages: [
        {
          source_version_id: sourceId,
          source_digest: sourceDigest,
          page: 1,
          digest: pageDigest,
          width: 768,
          height: 512,
          bytes: page,
        },
      ],
      crops: [
        {
          label: 'part',
          page: 0,
          recipe: {
            version: 'bench-intake-view/2',
            source_version_id: sourceId,
            source_digest: sourceDigest,
            page: 1,
            page_width: 768,
            page_height: 512,
            view: {
              region: { x: 100, y: 50, width: 300, height: 200 },
              quarter_turns: 1,
              straighten_millidegrees: 3500,
            },
            light: {
              white_balance: false,
              contrast_clip_permille: null,
              gamma_thousandths: null,
              sharpen: false,
            },
          },
        },
      ],
    })
    if (preview.state !== 'ready') throw new Error(`expected ready preview, got ${preview.state}`)
    assertMediaPreviewOutputHeader({ ...preview, montage: described(preview.montage) })
    assert.strictEqual(preview.crops[0].state, 'rendered')

    const logo = await ops.logo({
      version: 'media-logo-match/1',
      digest: pageDigest,
      width: 768,
      height: 512,
      bytes: page,
      view: {
        region: { x: 100, y: 50, width: 300, height: 200 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      top: 3,
    })
    if (logo.state !== 'ready') throw new Error(`expected ready logo, got ${logo.state}`)
    assertMediaLogoMatchOutputHeader({ ...logo, sheet: described(logo.sheet) })
    assert.deepEqual(calls, ['grid', 'preview', 'logo'])

    const clipped = await ops.grid({
      version: 'media-grid/1',
      digest: pageDigest,
      width: 768,
      height: 512,
      bytes: page,
      region: { x: 700, y: 0, width: 300, height: 200 },
      preview_width: 600,
      step: null,
      object: null,
      boxes: [],
    })
    if (clipped.state !== 'ready')
      throw new Error(`expected ready clipped grid, got ${clipped.state}`)
    assert.deepEqual(clipped.region, { x: 700, y: 0, width: 68, height: 200 })

    const outside = await ops.grid({
      version: 'media-grid/1',
      digest: pageDigest,
      width: 768,
      height: 512,
      bytes: page,
      region: { x: 800, y: 0, width: 100, height: 100 },
      preview_width: 600,
      step: null,
      object: null,
      boxes: [],
    })
    assert.strictEqual(outside.state, 'malformed')
  })
})
