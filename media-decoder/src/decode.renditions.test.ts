import { assert, expect, test } from 'vitest'
import sharp from 'sharp'
import { sha256Hex } from '@invimport/test-kit'
import {
  expectedRenditionSizes,
  MEDIA_TOOLCHAIN,
  renditionDimensions,
} from '@invimport/contracts/media'
import { decode, LimitError, rendered, renderRetained } from './decode.ts'
import type { DecodeInput } from './decoder-protocol.ts'

/** Reads a rendition's size with sharp, independently of the server's WebP header parser. */
async function webpSize(bytes: Buffer) {
  const metadata = await sharp(bytes).metadata()
  assert.strictEqual(metadata.format, 'webp')
  return { width: metadata.width, height: metadata.height }
}

function input(bytes: Buffer, recipe?: DecodeInput['recipe']): DecodeInput {
  return { version: 'media-decode/1', digest: sha256Hex(bytes), bytes, recipe }
}

function photo(width: number, height: number, orientation?: number) {
  const image = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } },
  })
  return (orientation ? image.withMetadata({ orientation }) : image).jpeg().toBuffer()
}

function pdf(pages: number, width: number, height: number) {
  const kids = Array.from({ length: pages }, (_, index) => `${3 + index * 2} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
  ]
  for (let index = 0; index < pages; index++) {
    const content = `0 0 1 rg 0 0 ${width / 2} ${height} re f\n`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << >> /Contents ${4 + index * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    )
  }
  let bytes = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(bytes))
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = Buffer.byteLength(bytes)
  bytes += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    bytes += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  bytes += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(bytes)
}

test('rendition dimensions scale the long edge, round the short edge and never upscale', () => {
  assert.deepEqual(renditionDimensions(4032, 3024, 'thumb'), { width: 320, height: 240 })
  assert.deepEqual(renditionDimensions(4032, 3024, 'card'), { width: 960, height: 720 })
  assert.deepEqual(renditionDimensions(4032, 3024, 'view'), { width: 2048, height: 1536 })
  assert.deepEqual(renditionDimensions(3024, 4032, 'thumb'), { width: 240, height: 320 })
  assert.deepEqual(renditionDimensions(1000, 1000, 'thumb'), { width: 320, height: 320 })
  assert.deepEqual(renditionDimensions(1000, 101, 'thumb'), { width: 320, height: 32 })
  assert.deepEqual(renditionDimensions(10000, 101, 'view'), { width: 2048, height: 21 })
  assert.deepEqual(renditionDimensions(10000, 1, 'thumb'), { width: 320, height: 1 })
  assert.strictEqual(renditionDimensions(320, 100, 'thumb'), null)
  assert.strictEqual(renditionDimensions(1, 1, 'thumb'), null)
  assert.deepEqual(expectedRenditionSizes(800, 600), ['thumb'])
  assert.deepEqual(expectedRenditionSizes(4032, 3024), ['thumb', 'card', 'view'])
  assert.deepEqual(expectedRenditionSizes(300, 200), [])
})

test('a photo decodes to its unchanged full page plus WebP renditions of exact dimensions', async () => {
  const bytes = await photo(1200, 900, 6)
  const result = await decode(input(bytes))
  assert.strictEqual(result.state, 'ready')
  assert.strictEqual(result.toolchain, MEDIA_TOOLCHAIN)
  const [page] = result.pages
  // EXIF orientation 6 is a quarter turn: the full page is upright and still a PNG.
  assert.deepEqual([page.width, page.height], [900, 1200])
  assert.deepEqual((await sharp(page.bytes).metadata()).format, 'png')
  assert.deepEqual(
    page.renditions.map((item) => [item.size, item.width, item.height]),
    [
      ['thumb', 240, 320],
      ['card', 720, 960],
    ],
  )
  for (const item of page.renditions) {
    assert.deepEqual(await webpSize(item.bytes), { width: item.width, height: item.height })
  }
})

test('an awkward aspect ratio still gets exactly the predicted rendition size', async () => {
  const bytes = await sharp({
    create: { width: 1000, height: 101, channels: 3, background: '#335577' },
  })
    .png()
    .toBuffer()
  const [page] = (await decode(input(bytes))).pages
  assert.deepEqual(await webpSize(page.renditions[0].bytes), { width: 320, height: 32 })
})

test('a small source has no renditions', async () => {
  const bytes = await sharp({
    create: { width: 300, height: 200, channels: 3, background: '#fff' },
  })
    .png()
    .toBuffer()
  const result = await decode(input(bytes))
  assert.strictEqual(result.state, 'ready')
  assert.deepEqual(result.pages[0].renditions, [])
})

test('each page of a multi-page PDF gets its own renditions', async () => {
  const result = await decode(input(pdf(3, 900, 600)))
  assert.strictEqual(result.state, 'ready')
  assert.deepEqual(
    result.pages.map((page) => [page.page, page.renditions.map((item) => item.size)]),
    [
      [1, ['thumb']],
      [2, ['thumb']],
      [3, ['thumb']],
    ],
  )
})

test('a turned crop is sized and oriented from the crop output, not the source page', async () => {
  // Each quarter of the 500 × 400 selection at (100, 50) has its own colour.
  const quarter = (background: string, left: number, top: number) => ({
    input: { create: { width: 250, height: 200, channels: 3 as const, background } },
    left,
    top,
  })
  const bytes = await sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#808080' },
  })
    .composite([
      quarter('#ff0000', 100, 50),
      quarter('#00ff00', 350, 50),
      quarter('#0000ff', 100, 250),
      quarter('#ffff00', 350, 250),
    ])
    .png()
    .toBuffer()
  const recipe = {
    version: 'documentary-rotated-region/1' as const,
    source_version_id: '00000000-0000-4000-8000-000000000001',
    source_digest: sha256Hex(bytes),
    page: 1,
    source_width: 1200,
    source_height: 900,
    center_x_micro: '350000000',
    center_y_micro: '250000000',
    width_micro: '400000000',
    height_micro: '500000000',
    rotation_millidegrees: 270000,
    output_width: 400,
    output_height: 500,
    aspect_ratio: null,
  }
  const result = await decode(input(bytes, recipe))
  assert.strictEqual(result.state, 'ready')
  const [page] = result.pages
  assert.deepEqual([page.width, page.height], [400, 500])
  assert.deepEqual(
    page.renditions.map((item) => [item.size, item.width, item.height]),
    [['thumb', 256, 320]],
  )
  // Turned a quarter clockwise: the selection's left edge becomes the top.
  const pixels = await sharp(page.bytes).removeAlpha().raw().toBuffer()
  const at = (x: number, y: number) => [
    ...pixels.subarray((y * 400 + x) * 3, (y * 400 + x) * 3 + 3),
  ]
  assert.deepEqual(
    [at(100, 125), at(300, 125), at(100, 375), at(300, 375)],
    [
      [0, 0, 255],
      [255, 0, 0],
      [255, 255, 0],
      [0, 255, 0],
    ],
  )
})

test('renditions share the total output budget and report it as a limit', async () => {
  const bytes = await photo(1200, 900)
  const [page] = (await decode(input(bytes))).pages
  await expect(rendered([page], page.bytes.length + 10)).rejects.toSatisfy(
    (value) =>
      ((error) => error instanceof LimitError && error.message === 'total_output_limit')(value) ===
      true,
  )
})

test('an encoder failure is not a limit, so the worker records it as interrupted', async () => {
  const broken = { page: 1, width: 2000, height: 1000, bytes: Buffer.from('not an image') }
  await expect(rendered([broken])).rejects.toSatisfy(
    (value) => ((error) => !(error instanceof LimitError))(value) === true,
  )
})

test('a retained page is malformed only on positive evidence; other failures propagate', async () => {
  const page = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: '#123456' },
  })
    .png()
    .toBuffer()
  const input = (bytes: Buffer, width = 1200, height = 800) => ({
    version: 'media-renditions/1' as const,
    digest: sha256Hex(bytes),
    bytes,
    width,
    height,
  })
  const ready = await renderRetained(input(page))
  assert.deepEqual(
    ready.renditions.map((item) => item.size),
    ['thumb', 'card'],
  )
  assert.strictEqual((await renderRetained(input(page, 1199))).state, 'malformed')
  const notPng = await sharp(page).jpeg().toBuffer()
  assert.strictEqual((await renderRetained(input(notPng))).state, 'malformed')
  // An unexpected inspection failure is not evidence about the bytes.
  await expect(
    renderRetained(input(page), async () => {
      throw new Error('vips_out_of_memory')
    }),
  ).rejects.toThrow(/vips_out_of_memory/)
})
