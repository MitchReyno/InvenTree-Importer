import type { ResearchV1Dto, SourceKindDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { unsupportedSourceKind } from './source-kinds.ts'

const page = { kind: 'web_page', url: 'https://example.com/lm337' }
const file = { kind: 'media_version', evidence_id: 'e', version_id: 'v', sha256: 'a' }
const note = { kind: 'note', note_id: 'n', text_sha256: 'b' }

const research = (values: object) =>
  ({ schema_version: 'research/1', sources: [page, file, note], ...values }) as ResearchV1Dto

const named = (source_kind: SourceKindDto | undefined, sources: object[]) =>
  unsupportedSourceKind(research({ name: { text: 'LM337T', source_kind, sources } }))

describe('unsupportedSourceKind', () => {
  test('a label, slip or handwriting can’t be only a web page', () => {
    for (const kind of ['label', 'packing_slip', 'handwriting'] as const) {
      assert.strictEqual(named(kind, [page])?.path, '/proposal/name/source_kind', kind)
      assert.isUndefined(named(kind, [file]), kind)
      assert.isUndefined(named(kind, [note]), kind)
      assert.isUndefined(named(kind, [page, note]), kind)
    }
  })

  test('a page or datasheet can’t be only a note', () => {
    for (const kind of ['distributor_page', 'manufacturer_page', 'datasheet'] as const) {
      assert.strictEqual(named(kind, [note])?.path, '/proposal/name/source_kind', kind)
      assert.isUndefined(named(kind, [page]), kind)
      assert.isUndefined(named(kind, [file]), kind)
    }
  })

  test('a value that gives no kind has nothing to check', () => {
    assert.isUndefined(named(undefined, [note]))
  })

  test('a choice and an alternative are each checked by their own sources', () => {
    const company = { choice: 'existing', source_kind: 'manufacturer_page', sources: [note] }
    assert.strictEqual(
      unsupportedSourceKind(
        research({
          manufacturer: { mpn: 'LM337T', company, source_kind: 'label', sources: [file] },
        }),
      )?.path,
      '/proposal/manufacturer/company/source_kind',
    )
    const alternatives = [
      { value: '12 MHz', source_kind: 'distributor_page', sources: [page] },
      { value: '10 MHz', source_kind: 'label', sources: [page] },
    ]
    assert.strictEqual(
      unsupportedSourceKind(
        research({
          parameters: [
            { value: '16 MHz', source_kind: 'datasheet', sources: [page], alternatives },
          ],
        }),
      )?.path,
      '/proposal/parameters/0/alternatives/1/source_kind',
    )
  })
})
