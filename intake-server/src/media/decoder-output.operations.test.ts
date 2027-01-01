import {
  MEDIA_TOOLCHAIN,
  PDF_EXTRACT_TOOLCHAIN,
  renditionDimensions,
  viewLayout,
} from '@invimport/contracts/media'
import type { ViewInput } from '@invimport/media-decoder/protocol'
import { assert, describe, test } from 'vitest'
import {
  decoderReply,
  describedImage,
  extractedPage,
  fakePng,
  fakeWebp,
} from '#test/support/decoder-images.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import {
  parseExtractOutput,
  parseGridOutput,
  parseLogoMatchOutput,
  parsePreviewOutput,
  parseRenditionOutput,
  parseViewOutput,
} from './decoder-output.ts'

const READY = { state: 'ready', toolchain: MEDIA_TOOLCHAIN }

describe('decoder-output: operations on one image', () => {
  describe('a page extract', () => {
    const PDF = Buffer.from('%PDF-1.7 cut')
    const one = { first_page: 4, last_page: 4 }

    test('comes back as its PDF and its rendered pages', () => {
      const parsed = parseExtractOutput(extractedPage(PDF, 100, 50), one)

      assert.strictEqual(parsed.state, 'ready')
      assert.deepEqual(parsed.state === 'ready' && parsed.extract, PDF)
      assert.lengthOf(parsed.state === 'ready' ? parsed.pages : [], 1)
    })

    test('is refused unless it is a PDF of the pages asked for, whole and unchanged', () => {
      const reply = extractedPage(PDF, 100, 50)
      const changed = Buffer.from(reply)
      changed.write('X', changed.indexOf('%PDF-1.7 cut') + 9)

      const two = { first_page: 4, last_page: 5 }
      assert.throws(() => parseExtractOutput(reply, two), 'invalid_decoder_extract')
      assert.throws(() => parseExtractOutput(changed, one), 'decoder_output_digest_mismatch')
      const page = extractedPage(Buffer.from('<html> page'), 100, 50)
      assert.throws(() => parseExtractOutput(page, one), 'invalid_decoder_extract')
      const long = Buffer.concat([reply, Buffer.from('x')])
      assert.throws(() => parseExtractOutput(long, one), 'decoder_output_trailing_bytes')
      assert.throws(
        () => parseExtractOutput(Buffer.from('no header'), one),
        'invalid_decoder_header',
      )
    })

    test('says why there is none, with nothing after it', () => {
      const refused = {
        state: 'refused',
        toolchain: PDF_EXTRACT_TOOLCHAIN,
        reason: 'pdf_encrypted',
      }

      assert.deepEqual<unknown>(parseExtractOutput(decoderReply(refused), one), refused)
      assert.throws(
        () => parseExtractOutput(decoderReply(refused, Buffer.from('x')), one),
        'decoder_output_trailing_bytes',
      )
      assert.throws(
        () => parseExtractOutput(decoderReply({ ...refused, reason: 'other' }), one),
        'invalid_decoder_output',
      )
    })
  })

  describe('renditions of a retained page', () => {
    const page = { width: 1000, height: 500 }
    const items = (['thumb', 'card'] as const).map((size) => {
      const { width, height } = renditionDimensions(page.width, page.height, size)!
      const bytes = fakeWebp(width, height)
      return { header: { size, ...describedImage(bytes, width, height) }, bytes }
    })
    const renditions = (chosen = items) =>
      decoderReply(
        { ...READY, renditions: chosen.map((item) => item.header) },
        ...chosen.map((item) => item.bytes),
      )

    test('come back in the sizes the page calls for', () => {
      const parsed = parseRenditionOutput(renditions(), page)

      assert.deepEqual(
        parsed.renditions.map(({ size, width, height }) => [size, width, height]),
        [
          ['thumb', 320, 160],
          ['card', 960, 480],
        ],
      )
    })

    test('are refused with a size missing or bytes left over', () => {
      assert.throws(
        () => parseRenditionOutput(renditions(items.slice(0, 1)), page),
        'invalid_decoder_rendition',
      )
      assert.throws(
        () => parseRenditionOutput(Buffer.concat([renditions(), Buffer.from('x')]), page),
        'decoder_output_trailing_bytes',
      )
    })

    test('are none for bytes that are not the recorded PNG', () => {
      const malformed = { state: 'malformed', toolchain: MEDIA_TOOLCHAIN, renditions: [] }

      assert.deepEqual<unknown>(parseRenditionOutput(decoderReply(malformed), page), malformed)
      assert.throws(
        () => parseRenditionOutput(decoderReply(malformed, Buffer.from('x')), page),
        'decoder_output_trailing_bytes',
      )
    })
  })

  describe('a rendered view', () => {
    const recipe = croppedFrom(originalVersion(1), 2).recipe as ViewInput['recipe']
    const layout = viewLayout(recipe)
    const view = fakeWebp(layout.width, layout.height)
    const thumb = fakeWebp(layout.thumbWidth, layout.thumbHeight)
    const preview = fakePng(layout.width, layout.height)
    const marks = [] as unknown as NonNullable<ViewInput['marks']>
    const header = {
      ...READY,
      view: describedImage(view, layout.width, layout.height),
      thumb: describedImage(thumb, layout.thumbWidth, layout.thumbHeight),
      preview: null,
    }
    const marked = { ...header, preview: describedImage(preview, layout.width, layout.height) }

    test('holds the view and thumbnail, and a preview only when marks were sent', () => {
      const plain = parseViewOutput(decoderReply(header, view, thumb), { recipe, marks: null })
      const drawn = parseViewOutput(decoderReply(marked, view, thumb, preview), { recipe, marks })

      assert.deepInclude(plain, { state: 'ready', preview: null })
      assert.isTrue(drawn.state === 'ready' && drawn.preview?.bytes.equals(preview))
      assert.throws(
        () => parseViewOutput(decoderReply(header, view, thumb), { recipe, marks }),
        'invalid_decoder_view',
      )
      assert.throws(
        () => parseViewOutput(decoderReply(marked, view, thumb, preview), { recipe, marks: null }),
        'invalid_decoder_view',
      )
    })

    test('is refused at another size than its recipe gives', () => {
      const wide = fakeWebp(layout.width + 1, layout.height)
      const other = { ...header, view: describedImage(wide, layout.width + 1, layout.height) }

      assert.throws(
        () => parseViewOutput(decoderReply(other, wide, thumb), { recipe, marks: null }),
        'invalid_decoder_view',
      )
      // The header says the right size, but the image holds another.
      const lying = { ...header, view: describedImage(wide, layout.width, layout.height) }
      assert.throws(
        () => parseViewOutput(decoderReply(lying, wide, thumb), { recipe, marks: null }),
        'invalid_decoder_view',
      )
    })

    test('is refused under a false digest or with bytes left over', () => {
      const forged = { ...header, thumb: { ...header.thumb, digest: 'b'.repeat(64) } }

      assert.throws(
        () => parseViewOutput(decoderReply(forged, view, thumb), { recipe, marks: null }),
        'decoder_output_digest_mismatch',
      )
      assert.throws(
        () => parseViewOutput(decoderReply(header, view, thumb, thumb), { recipe, marks: null }),
        'decoder_output_trailing_bytes',
      )
    })

    test('is nothing but its state when the page or recipe does not fit', () => {
      const malformed = { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }

      assert.deepEqual(parseViewOutput(decoderReply(malformed), { recipe, marks: null }), malformed)
      assert.throws(
        () => parseViewOutput(decoderReply(malformed, view), { recipe, marks: null }),
        'decoder_output_trailing_bytes',
      )
    })
  })

  const image = fakePng(640, 480)
  // One row each (`MONTAGE_GEOMETRY`, `SHEET_GEOMETRY` in `media-decoder/src`).
  const montageImage = fakePng(1440, 382)
  const sheetImage = fakePng(1000, 140)
  const described = describedImage(sheetImage, 1000, 140)
  const crops = [
    { state: 'refused' as const, label: 'A', reason: 'white_balance_hue_guard' as const },
  ]
  const candidates = [
    { id: 'acme-1', manufacturer: 'Acme', family: 'round', page: 'round-1', score: 0.5 },
  ]
  const grid = {
    region: { x: 0, y: 0, width: 640, height: 480 },
    scale: 1,
    step: 100,
    x_labels: [0, 100],
    y_labels: [0, 100],
    boxes: [],
  }

  test('a montage, a grid and a logo sheet each come with what the header says of them', () => {
    const montage = parsePreviewOutput(
      decoderReply(
        { ...READY, montage: describedImage(montageImage, 1440, 382), crops },
        montageImage,
      ),
    )
    const inspected = parseGridOutput(
      decoderReply({ ...READY, image: describedImage(image, 640, 480), ...grid }, image),
    )
    const ranked = parseLogoMatchOutput(
      decoderReply({ ...READY, sheet: described, candidates }, sheetImage),
    )

    assert.isTrue(montage.state === 'ready' && montage.montage.bytes.equals(montageImage))
    assert.deepInclude(montage, { crops })
    assert.isTrue(inspected.state === 'ready' && inspected.image.bytes.equals(image))
    assert.deepInclude(inspected, grid)
    assert.isTrue(ranked.state === 'ready' && ranked.sheet.bytes.equals(sheetImage))
    assert.deepInclude(ranked, { candidates })
  })

  test('an image operation that failed says how, and carries no image', () => {
    for (const parse of [parsePreviewOutput, parseGridOutput, parseLogoMatchOutput]) {
      for (const state of ['malformed', 'limit_exceeded']) {
        const failed = { state, toolchain: MEDIA_TOOLCHAIN }
        assert.deepEqual<unknown>(parse(decoderReply(failed)), failed)
        assert.throws(() => parse(decoderReply(failed, image)), 'decoder_output_trailing_bytes')
      }
    }
  })

  test('an image that is no PNG, or not the size its header says, is refused', () => {
    const sheet = (bytes: Buffer, width = 1000) =>
      decoderReply({ ...READY, sheet: describedImage(bytes, width, 140), candidates }, bytes)

    assert.throws(() => parseLogoMatchOutput(sheet(fakeWebp(1000, 140))), 'invalid_decoder_view')
    assert.throws(() => parseLogoMatchOutput(sheet(sheetImage, 1001)), 'invalid_decoder_view')
    assert.throws(
      () =>
        parseLogoMatchOutput(
          decoderReply({ ...READY, sheet: described, candidates }, sheetImage, sheetImage),
        ),
      'invalid_decoder_view',
    )
  })
})
