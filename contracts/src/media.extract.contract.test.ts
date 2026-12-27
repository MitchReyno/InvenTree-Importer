import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import {
  assertPdfExtractOutputHeader,
  assertPdfExtractRecipe,
  documentPage,
  extractedPages,
  isUsableVersion,
  MediaEdit,
  pageRangeText,
  PDF_EXTRACT_TOOLCHAIN,
  pdfExtractRangeRefusal,
  PdfExtractRecipe,
  type MediaVersionDto,
} from './media.ts'

const recipe = {
  version: 'pdf-page-extract/1' as const,
  source_version_id: '10000000-0000-4000-8000-000000000001',
  source_digest: 'a'.repeat(64),
  first_page: 140,
  last_page: 142,
}

describe('media: page extracts', () => {
  test('a recipe names one run of a document’s pages, and is what an edit asks for', () => {
    assertPdfExtractRecipe(recipe)
    const edit = {
      expected_revision: '1',
      change: { kind: 'derive', evidence_id: recipe.source_version_id, recipe },
    }
    assert.isTrue(Value.Check(MediaEdit, edit))

    for (const change of [
      { first_page: 0 },
      { last_page: 5001 },
      { last_page: 1.5 },
      { page: 1 },
    ]) {
      assert.throws(
        () => assertPdfExtractRecipe({ ...recipe, ...change }),
        'invalid_extract_recipe',
      )
    }
  })

  test('cut pages keep the numbers they have in the document they came from', () => {
    assert.strictEqual(extractedPages({ recipe }), 'pages 140–142')
    assert.strictEqual(pageRangeText({ first_page: 7, last_page: 7 }), 'page 7')
    assert.deepEqual(
      [1, 2, 3].map((page) => documentPage({ recipe }, page)),
      [140, 141, 142],
    )
    assert.isNull(extractedPages({ recipe: null }))
    assert.strictEqual(documentPage({ recipe: null }, 2), 2)
  })

  test('a range is refused backwards or over 30 pages', () => {
    const range = (first_page: number, last_page: number) =>
      pdfExtractRangeRefusal({ first_page, last_page })

    assert.deepEqual(
      [range(2, 2), range(1, 30), range(2, 1), range(1, 31)],
      [null, null, 'page_range_invalid', 'page_range_too_long'],
    )
    assert.isTrue(Value.Check(PdfExtractRecipe, { ...recipe, first_page: 1, last_page: 31 }))
  })

  test('the decoder says it is ready with a PDF, or refused with a reason', () => {
    const refused = { state: 'refused', toolchain: PDF_EXTRACT_TOOLCHAIN, reason: 'pdf_encrypted' }
    assertPdfExtractOutputHeader(refused)

    for (const other of [
      { ...refused, reason: 'other' },
      { ...refused, toolchain: 'qpdf/1' },
      { ...refused, state: 'ready' },
    ]) {
      assert.throws(() => assertPdfExtractOutputHeader(other), 'invalid_decoder_output')
    }
  })

  test('a decoded version is usable, and so is a PDF original only too long to preview', () => {
    const usable = (
      state: MediaVersionDto['state'],
      media_type: MediaVersionDto['media_type'] = 'application/pdf',
      kind: MediaVersionDto['kind'] = 'original',
    ) => isUsableVersion({ state, media_type, kind })

    assert.isTrue(usable('ready', 'image/png', 'derived'))
    assert.isTrue(usable('limit_exceeded'))
    assert.isFalse(usable('limit_exceeded', 'image/png'))
    assert.isFalse(usable('limit_exceeded', 'application/pdf', 'derived'))
    for (const state of [
      'queued',
      'encrypted',
      'malformed',
      'unsupported',
      'interrupted',
    ] as const) {
      assert.isFalse(usable(state), state)
    }
  })
})
