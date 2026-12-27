import { describe, expect, it } from 'vitest'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { mediaId, photoVersion } from '#/test/media-evidence'
import {
  canCutPages,
  derivationText,
  documentSizeText,
  parsePageRange,
  unfinishedDerivations,
  versionKindText,
  versionStateText,
} from './page-extract'

const extract = {
  version: 'pdf-page-extract/1',
  source_version_id: mediaId(2),
  source_digest: 'a'.repeat(64),
  first_page: 3,
  last_page: 5,
} as const

const derivation = (extra: Partial<MediaSnapshotDto['derivations'][number]>) => ({
  id: mediaId(9),
  evidence_id: mediaId(1),
  recipe: extract,
  state: 'queued' as const,
  version_id: null,
  ...extra,
})

describe('page extracts', () => {
  it('cuts only a PDF original the decoder could open, however long', () => {
    const can = (extra: Parameters<typeof photoVersion>[2]) =>
      canCutPages(photoVersion(2, 1, { pages: [], ...extra }))

    const pdf = { media_type: 'application/pdf' } as const

    expect(can({ ...pdf, state: 'limit_exceeded' })).toBe(true)
    expect(can({ ...pdf, state: 'ready' })).toBe(true)
    expect(can({ ...pdf, state: 'encrypted' })).toBe(false)
    expect(can({ ...pdf, state: 'queued' })).toBe(false)
    expect(can({ ...pdf, state: 'ready', kind: 'derived' })).toBe(false)
    expect(can({})).toBe(false)
  })

  it('names the pages of an extract, and of nothing else', () => {
    const kinds = [
      photoVersion(2, 1),
      photoVersion(2, 1, { kind: 'derived', recipe: extract }),
      photoVersion(2, 1, { kind: 'derived' }),
    ]
    expect(kinds.map(versionKindText)).toEqual(['Original', 'Pages 3–5', 'Documentary crop'])
  })

  it('says a usable file is only too long to preview, and any other state in its own words', () => {
    const pdf = { media_type: 'application/pdf' } as const

    const text = (extra: Parameters<typeof photoVersion>[2]) =>
      versionStateText(photoVersion(2, 1, extra))

    expect(text({ ...pdf, state: 'limit_exceeded' })).toBe('too long or too large to preview')
    expect(text({ state: 'limit_exceeded', pages: [] })).toBe('limit exceeded')
    expect(text({ ...pdf, state: 'encrypted' })).toBe('encrypted')
    expect(text(pdf)).toBe('ready')
  })

  it.each([
    ['3', '5', 0, { first_page: 3, last_page: 5 }],
    [' 7 ', '', 0, { first_page: 7, last_page: 7 }],
    ['4999', '5000', 0, { first_page: 4999, last_page: 5000 }],
    ['1', '30', 30, { first_page: 1, last_page: 30 }],
    ['1', '31', 0, 'Choose at most 30 pages.'],
    ['4999', '5001', 0, 'Enter page numbers up to 5000. Pages of a longer document can’t be cut.'],
    ['5', '3', 0, 'The last page can’t come before the first.'],
    ['2', '13', 12, 'This document has 12 pages.'],
    ['0', '3', 0, 'Enter whole page numbers, starting from 1.'],
    ['1.5', '3', 0, 'Enter whole page numbers, starting from 1.'],
    ['3, 5', '6', 0, 'Enter whole page numbers, starting from 1.'],
    ['', '', 0, 'Enter whole page numbers, starting from 1.'],
  ])('reads “%s” to “%s” of %i pages', (first, last, length, expected) => {
    expect(parsePageRange(first, last, length)).toEqual(expected)
  })

  it('says when a file is too large for InvenTree, and what is left to do', () => {
    const pdf = { media_type: 'application/pdf', byte_size: String(10 * 1024 * 1024 + 1) } as const

    const text = (extra: Parameters<typeof photoVersion>[2]) =>
      documentSizeText(photoVersion(2, 1, { ...pdf, ...extra }))

    expect(text({})).toMatch(/^The whole file is over 10 MiB.*Cut out the pages/)
    expect(text({ state: 'limit_exceeded' })).toMatch(/^The whole file is over 10 MiB/)
    expect(text({ state: 'limit_exceeded', byte_size: String(10 * 1024 * 1024) })).toMatch(
      /^It can still be attached whole, or cut below\.$/,
    )
    expect(text({ kind: 'derived', recipe: extract })).toMatch(/^These pages are over.*Cut fewer/)
    expect(text({ byte_size: '1024' })).toBeNull()
    expect(text({ state: 'encrypted' })).toBeNull()
    expect(text({ media_type: 'image/jpeg' })).toBeNull()
  })

  it('leaves out a failure once any pages of its file are asked for again, and keeps only the newest', () => {
    const tries = (...states: ('queued' | 'ready' | 'interrupted' | 'malformed')[]) =>
      states.map((state, index) => derivation({ id: mediaId(20 + index), state }))

    const left = (items: ReturnType<typeof tries>) =>
      unfinishedDerivations(items).map(({ id }) => id)

    expect(left(tries('interrupted', 'ready'))).toEqual([])
    expect(left(tries('interrupted', 'queued'))).toEqual([mediaId(21)])
    expect(left(tries('interrupted', 'malformed'))).toEqual([mediaId(21)])
    expect(left(tries('ready', 'interrupted'))).toEqual([mediaId(21)])
    const later = { id: mediaId(30), state: 'ready' } as const
    const [refused] = tries('malformed')
    const otherPages = derivation({ ...later, recipe: { ...extract, last_page: 4 } })
    expect(left([refused, otherPages])).toEqual([])
    expect(left([otherPages, refused])).toEqual([refused.id])
    expect(left([refused, derivation({ ...later, evidence_id: mediaId(3) })])).toEqual([refused.id])
  })

  it('keeps a failed crop until the same crop is asked for again', () => {
    const crop = (id: number, state: 'interrupted' | 'ready', x = 0) =>
      derivation({
        id: mediaId(id),
        state,
        recipe: {
          version: 'bench-intake-view/1',
          source_version_id: mediaId(2),
          source_digest: 'a'.repeat(64),
          page: 1,
          orientation: 'top_left',
          crop: { x, y: 0, width: 10, height: 10 },
          rotation: 0,
        } as unknown as MediaSnapshotDto['derivations'][number]['recipe'],
      })

    const failed = crop(20, 'interrupted')
    expect(unfinishedDerivations([failed, crop(21, 'ready', 5)])).toEqual([failed])
    expect(unfinishedDerivations([failed, derivation({ state: 'ready' })])).toEqual([failed])
    expect(unfinishedDerivations([failed, crop(21, 'ready')])).toEqual([])
  })

  it('says how a crop or an extract is going, and what to do about a refusal', () => {
    expect(derivationText(derivation({}))).toBe('Cutting pages 3–5…')
    expect(derivationText(derivation({ state: 'interrupted' }))).toBe(
      'Couldn’t cut pages 3–5. Try again.',
    )
    expect(
      derivationText(derivation({ state: 'encrypted', extract_failure: 'pdf_encrypted' })),
    ).toBe('Couldn’t cut pages 3–5: the PDF is protected. Save an unprotected copy and add that.')
    const crop = {
      version: 'documentary-region/1',
      source_version_id: mediaId(2),
      source_digest: 'a'.repeat(64),
    } as unknown as MediaSnapshotDto['derivations'][number]['recipe']
    expect(derivationText(derivation({ recipe: crop, state: 'limit_exceeded' }))).toBe(
      'Crop preparation: limit exceeded',
    )
  })
})
