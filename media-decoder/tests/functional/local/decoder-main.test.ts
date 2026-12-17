import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import { spawn } from 'node:child_process'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import {
  assertMediaGridOutputHeader,
  assertMediaLogoMatchOutputHeader,
  assertMediaOutputHeader,
  assertMediaPreviewOutputHeader,
  assertMediaViewOutputHeader,
} from '@invimport/contracts/media'
import sharp from 'sharp'
import { sha256Hex } from '@invimport/test-kit'
import { decode } from '../../../src/decode.ts'
import { MONTAGE_GEOMETRY } from '../../../src/preview.ts'
import { renderView } from '../../../src/view.ts'
import { fixtureBytes, NO_LIGHT, parityFixtures, recipeForCrop } from '../../support/parity.ts'

const DECODER_MAIN = fileURLToPath(new URL('../../../src/decoder-main.ts', import.meta.url))

/** Runs the container entry point on raw stdin bytes. */
async function spawnDecoder(input: Buffer) {
  const child = spawn(process.execPath, [DECODER_MAIN], { stdio: ['pipe', 'pipe', 'pipe'] })
  const output: Buffer[] = []
  const errors: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
  child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
  child.stdin.end(input)
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve))
  return {
    code,
    output: Buffer.concat(output),
    errors: Buffer.concat(errors).toString('utf8'),
  }
}

/** Runs the container entry point on one framed request: a header line, then the bytes. */
async function runDecoder(header: unknown, bytes: Buffer) {
  return runFrame(Buffer.concat([Buffer.from(JSON.stringify(header) + '\n'), bytes]))
}

/** Runs the container entry point on an already framed request that must succeed. */
async function runFrame(input: Buffer) {
  const { code, output: result, errors } = await spawnDecoder(input)
  assert.strictEqual(code, 0, errors)
  const headerEnd = result.indexOf(10)
  return {
    header: JSON.parse(result.subarray(0, headerEnd).toString('utf8')) as Record<string, unknown>,
    body: result.subarray(headerEnd + 1),
  }
}

/** The single image after the header matches the size and digest the header gives it. */
function assertOneImage(body: Buffer, image: { byte_size: number; digest: string }) {
  assert.strictEqual(body.length, image.byte_size)
  assert.strictEqual(sha256Hex(body), image.digest)
}

async function benchPage() {
  const fixtures = await parityFixtures()
  const original = await fixtureBytes(fixtures.photo)
  const decoded = await decode({
    version: 'media-decode/1',
    digest: sha256Hex(original),
    bytes: original,
  })
  assert.strictEqual(decoded.state, 'ready')
  return { page: decoded.pages[0], originalDigest: sha256Hex(original) }
}

test('the entry point frames a preview of crops on two distinct pages', async () => {
  const { page, originalDigest } = await benchPage()
  const photoRecipe = {
    ...recipeForCrop(
      { region: [150, 160, 330, 240], quarter_turns: 1, straighten: -3.5, wb: false },
      { width: page.width, height: page.height, digest: originalDigest },
    ),
    light: { ...NO_LIGHT, white_balance: true },
  }
  // A second page of another evidence version, a different size and colour, so a frame that read
  // the first page's bytes twice would show.
  const card = await sharp({
    create: { width: 50, height: 40, channels: 3, background: '#2050c0' },
  })
    .png()
    .toBuffer()
  const cardRecipe = {
    ...recipeForCrop(
      { region: [0, 0, 50, 40], quarter_turns: 0, straighten: 0, wb: false },
      { width: 50, height: 40, digest: 'b'.repeat(64) },
    ),
    source_version_id: '00000000-0000-4000-8000-000000000005',
  }
  const entry = (
    recipe: typeof cardRecipe,
    bytes: Buffer,
    size: { width: number; height: number },
  ) => ({
    source_version_id: recipe.source_version_id,
    source_digest: recipe.source_digest,
    page: recipe.page,
    digest: sha256Hex(bytes),
    width: size.width,
    height: size.height,
    byte_size: bytes.length,
  })
  assert.notStrictEqual(card.length, page.bytes.length)
  const { header, body } = await runDecoder(
    {
      version: 'media-preview/1',
      pages: [
        entry(photoRecipe, page.bytes, page),
        entry(cardRecipe, card, { width: 50, height: 40 }),
      ],
      crops: [
        { label: 'photo', page: 0, recipe: photoRecipe },
        { label: 'card', page: 1, recipe: cardRecipe },
      ],
    },
    Buffer.concat([page.bytes, card]),
  )
  assertMediaPreviewOutputHeader(header)
  assert.ok(header.state === 'ready')
  assertOneImage(body, header.montage)
  const [photo, cardCrop] = header.crops
  assert.ok(photo.state === 'rendered' && cardCrop.state === 'rendered')
  assert.deepEqual([photo.width, photo.height], [80, 180])
  assert.deepEqual([cardCrop.width, cardCrop.height], [50, 40])

  const { cell, inset } = MONTAGE_GEOMETRY
  const { data, info } = await sharp(body).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const at = (x: number, y: number) => [
    ...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3),
  ]
  assert.deepEqual(
    at(cell + inset + 10, inset + 10),
    [0x20, 0x50, 0xc0],
    'the card tile shows page 2',
  )
  assert.notDeepEqual(at(inset + 10, inset + 10), [0x20, 0x50, 0xc0], 'the photo tile shows page 1')
})

test('the entry point frames a grid and a logo match', async () => {
  const { page } = await benchPage()
  const grid = await runDecoder(
    {
      version: 'media-grid/1',
      digest: sha256Hex(page.bytes),
      width: page.width,
      height: page.height,
      region: { x: 100, y: 100, width: 200, height: 100 },
      preview_width: 600,
      step: null,
      object: { x: 170, y: 182, width: 140, height: 36 },
      boxes: [{ name: 'resistor', box: { x: 160, y: 172, width: 160, height: 56 } }],
    },
    page.bytes,
  )
  assertMediaGridOutputHeader(grid.header)
  assert.ok(grid.header.state === 'ready')
  assertOneImage(grid.body, grid.header.image)

  const fixtures = await parityFixtures()
  const query = await fixtureBytes(fixtures.logos[0].query)
  const logoPage = (
    await decode({ version: 'media-decode/1', digest: sha256Hex(query), bytes: query })
  ).pages[0]
  const match = await runDecoder(
    {
      version: 'media-logo-match/1',
      digest: sha256Hex(logoPage.bytes),
      width: logoPage.width,
      height: logoPage.height,
      view: {
        region: { x: 0, y: 0, width: logoPage.width, height: logoPage.height },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      top: 3,
    },
    logoPage.bytes,
  )
  assertMediaLogoMatchOutputHeader(match.header)
  assert.ok(match.header.state === 'ready')
  assert.strictEqual(match.header.candidates[0].id, fixtures.logos[0].id)
  assertOneImage(match.body, match.header.sheet)
})

test('a failed operation writes its header alone', async () => {
  const { page } = await benchPage()
  const { header, body } = await runDecoder(
    {
      version: 'media-grid/1',
      digest: sha256Hex(page.bytes),
      width: page.width,
      height: page.height,
      region: { x: 5000, y: 0, width: 10, height: 10 },
      preview_width: 600,
      step: null,
      object: null,
      boxes: [],
    },
    page.bytes,
  )
  assertMediaGridOutputHeader(header)
  assert.strictEqual(header.state, 'malformed')
  assert.strictEqual(body.length, 0)
})

test('a header that is not valid UTF-8 is refused, not repaired', async () => {
  const { page } = await benchPage()
  const gridHeader = (name: string) => ({
    version: 'media-grid/1',
    digest: sha256Hex(page.bytes),
    width: page.width,
    height: page.height,
    region: null,
    preview_width: 400,
    step: null,
    object: null,
    boxes: [{ name, box: { x: 160, y: 172, width: 160, height: 56 } }],
  })
  const accented = await runDecoder(gridHeader('résistor'), page.bytes)
  assertMediaGridOutputHeader(accented.header)
  assert.ok(accented.header.state === 'ready')

  // The same request with the name's two UTF-8 bytes for é replaced by the invalid pair C3 28.
  const valid = Buffer.from(JSON.stringify(gridHeader('résistor')) + '\n')
  const at = valid.indexOf(Buffer.from('é'))
  const invalid = Buffer.from(valid)
  invalid[at + 1] = 0x28
  const refused = await spawnDecoder(Buffer.concat([invalid, page.bytes]))
  assert.notStrictEqual(refused.code, 0)
  assert.match(refused.errors, /invalid_decoder_header/)
  assert.strictEqual(refused.output.length, 0)
})

test('a header starting with a byte order mark is refused', async () => {
  const { page } = await benchPage()
  const header = {
    version: 'media-grid/1',
    digest: sha256Hex(page.bytes),
    width: page.width,
    height: page.height,
    region: null,
    preview_width: 400,
    step: null,
    object: null,
    boxes: [],
  }
  const marked = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(JSON.stringify(header) + '\n'),
    page.bytes,
  ])
  const refused = await spawnDecoder(marked)
  assert.notStrictEqual(refused.code, 0)
  assert.strictEqual(refused.output.length, 0)
})

/** Recipe /2 on the bench resistor: a quarter turn, -3.5° and every light adjustment. */
async function litRecipe() {
  const fixtures = await parityFixtures()
  const original = await fixtureBytes(fixtures.photo)
  const decoded = await decode({
    version: 'media-decode/1',
    digest: sha256Hex(original),
    bytes: original,
  })
  assert.strictEqual(decoded.state, 'ready')
  const page = decoded.pages[0]
  const recipe = {
    ...recipeForCrop(
      { region: [150, 160, 330, 240], quarter_turns: 1, straighten: -3.5, wb: false },
      { width: page.width, height: page.height, digest: sha256Hex(original) },
    ),
    light: {
      white_balance: true,
      contrast_clip_permille: 20,
      gamma_thousandths: 1200,
      sharpen: true,
    },
  }
  return { original, page, recipe }
}

test('the entry point derives a recipe /2 crop through media-decode/1, with its renditions', async () => {
  // A crop over 2048 px on its long edge, so it gets every rendition size.
  const [width, height] = [2600, 1800]
  const pixels = Buffer.alloc(width * height * 3)
  for (let offset = 0; offset < pixels.length; offset += 3) {
    const x = (offset / 3) % width
    const y = Math.floor(offset / 3 / width)
    pixels.set([(x * 7) % 256, (y * 5) % 256, ((x + y) * 3) % 256], offset)
  }
  const original = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer()
  const recipe = {
    ...recipeForCrop(
      { region: [100, 100, 2500, 1700], quarter_turns: 0, straighten: 0, wb: false },
      { width, height, digest: sha256Hex(original) },
    ),
    light: {
      white_balance: true,
      contrast_clip_permille: 20,
      gamma_thousandths: 1200,
      sharpen: true,
    },
  }
  const expected = await decode({
    version: 'media-decode/1',
    digest: sha256Hex(original),
    bytes: original,
    recipe,
  })
  assert.strictEqual(expected.state, 'ready')
  const [expectedPage] = expected.pages
  assert.deepEqual(
    expectedPage.renditions.map((rendition) => rendition.size),
    ['thumb', 'card', 'view'],
  )
  const { header, body } = await runDecoder(
    { version: 'media-decode/1', digest: sha256Hex(original), recipe },
    original,
  )
  assertMediaOutputHeader(header)
  assert.strictEqual(header.state, 'ready')
  assert.ok('pages' in header)
  assert.strictEqual(header.pages.length, 1)
  const [described] = header.pages
  assert.deepEqual([described.width, described.height], [2400, 1600])
  assert.strictEqual(described.digest, sha256Hex(expectedPage.bytes))
  assert.ok(body.subarray(0, described.byte_size).equals(expectedPage.bytes))
  // The crop's renditions follow it in header order, and the last one ends the body.
  assert.deepEqual(
    described.renditions.map((rendition) => rendition.size),
    ['thumb', 'card', 'view'],
  )
  let offset = described.byte_size
  for (const [index, rendition] of described.renditions.entries()) {
    const wanted: { width: number; height: number; bytes: Buffer } = expectedPage.renditions[index]
    const end: number = offset + rendition.byte_size
    assert.deepEqual([rendition.width, rendition.height], [wanted.width, wanted.height])
    assert.strictEqual(rendition.digest, sha256Hex(wanted.bytes))
    assert.ok(body.subarray(offset, end).equals(wanted.bytes))
    offset = end
  }
  assert.strictEqual(offset, body.length)
})

test('the entry point renders a recipe /2 view through media-view/1, with no preview', async () => {
  const { page, recipe } = await litRecipe()
  const input = {
    version: 'media-view/1' as const,
    digest: sha256Hex(page.bytes),
    width: page.width,
    height: page.height,
    recipe,
    marks: null,
  }
  const expected = await renderView({ ...input, bytes: page.bytes })
  assert.ok(expected.state === 'ready')
  const { header, body } = await runDecoder(input, page.bytes)
  assertMediaViewOutputHeader(header)
  assert.ok(header.state === 'ready')
  assert.strictEqual(header.preview, null)
  assert.strictEqual(header.view.digest, sha256Hex(expected.view.bytes))
  assert.strictEqual(header.thumb.digest, sha256Hex(expected.thumb.bytes))
  assert.strictEqual(body.length, header.view.byte_size + header.thumb.byte_size)
  assert.ok(body.subarray(0, header.view.byte_size).equals(expected.view.bytes))
  assert.ok(body.subarray(header.view.byte_size).equals(expected.thumb.bytes))
})

/** A valid 50 x 40 PNG padded with a tEXt chunk to exactly `size` bytes. */
async function pngOfSize(size: number) {
  const base = await sharp({
    create: { width: 50, height: 40, channels: 3, background: '#2050c0' },
  })
    .png()
    .toBuffer()
  const afterHeader = 8 + 25
  const keyword = Buffer.from('pad\0')
  const text = Buffer.alloc(size - base.length - 12 - keyword.length, 0x78)
  const type = Buffer.from('tEXt')
  const data = Buffer.concat([keyword, text])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([type, data])))
  const chunk = Buffer.concat([length, type, data, crc])
  const png = Buffer.concat([base.subarray(0, afterHeader), chunk, base.subarray(afterHeader)])
  assert.strictEqual(png.length, size)
  return png
}

/** A preview frame of one card crop per page, its header padded with spaces to `headerBytes`. */
function previewFrame(pages: Buffer[], headerBytes: number | null) {
  const recipes = pages.map((_page, index) => ({
    ...recipeForCrop(
      { region: [0, 0, 50, 40], quarter_turns: 0, straighten: 0, wb: false },
      { width: 50, height: 40, digest: 'd'.repeat(64) },
    ),
    source_version_id: `00000000-0000-4000-8000-00000000001${index}`,
  }))
  const header = JSON.stringify({
    version: 'media-preview/1',
    pages: pages.map((page, index) => ({
      source_version_id: recipes[index].source_version_id,
      source_digest: recipes[index].source_digest,
      page: recipes[index].page,
      digest: sha256Hex(page),
      width: 50,
      height: 40,
      byte_size: page.length,
    })),
    crops: recipes.map((recipe, index) => ({ label: `card ${index}`, page: index, recipe })),
  })
  const padded = headerBytes === null ? header : header.padEnd(headerBytes, ' ')
  return Buffer.concat([Buffer.from(padded + '\n'), ...pages])
}

/** The documented budgets, stated here rather than read from the code under test. */
const PAGE_BUDGET_BYTES = 64 * 1024 * 1024

test('a preview frame may be 64 MiB plus 8 KiB, header and newline included, with pages of 64 MiB together', async () => {
  const fullPage = await pngOfSize(PAGE_BUDGET_BYTES)
  // An 8,191-byte header, its newline and a 64 MiB page: exactly the frame budget.
  const atLimit = previewFrame([fullPage], 8191)
  assert.strictEqual(atLimit.length, PAGE_BUDGET_BYTES + 8192)
  const accepted = await runFrame(atLimit)
  assertMediaPreviewOutputHeader(accepted.header)
  assert.strictEqual(accepted.header.state, 'ready')

  // The same page under an 8,192-byte header is one byte over the frame.
  const overFrame = await spawnDecoder(previewFrame([fullPage], 8192))
  assert.notStrictEqual(overFrame.code, 0)
  assert.strictEqual(overFrame.output.length, 0)
  assert.match(overFrame.errors, /decoder_input_limit/)

  // Two pages one byte over 64 MiB together are refused, though each fits and so does the frame.
  const half = PAGE_BUDGET_BYTES / 2
  const pages = [await pngOfSize(half + 1), await pngOfSize(half)]
  const overPages = await spawnDecoder(previewFrame(pages, null))
  assert.notStrictEqual(overPages.code, 0)
  assert.strictEqual(overPages.output.length, 0)
  assert.notMatch(overPages.errors, /decoder_input_limit/)
  assert.match(overPages.errors, /invalid_decode_input/)
})
