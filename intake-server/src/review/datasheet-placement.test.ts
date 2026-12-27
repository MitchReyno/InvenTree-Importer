import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { originalVersion, pagesFrom } from '#test/support/media-inputs.ts'
import {
  manufacturerDatasheetScope,
  newPartMakers,
  type PlacedMaker,
} from './datasheet-placement.ts'
import type { ManualMaterial } from './model.ts'

const LOTS = [testId('a', 1), testId('a', 2)]
const PARTS = [testId('a', 11), testId('a', 12)]
const book = originalVersion(1, 'application/pdf')
const other = originalVersion(2, 'application/pdf')
const pages = pagesFrom(book, 3)

const whole = (version: MediaInputVersion) => ({ version, document: version })
const held = (index: number, fields: Partial<PlacedMaker> = {}): PlacedMaker => ({
  lotId: LOTS[index]!,
  partSubjectId: PARTS[index]!,
  part: '144',
  manufacturerPart: { pk: '88' },
  datasheet: 'absent',
  ...fields,
})

/** What two lots' manufacturer parts get, given the PDF each lot chose. */
function scope(
  makers: PlacedMaker[],
  chosen: ({ version: MediaInputVersion; document: MediaInputVersion } | undefined)[],
  madeBefore?: Parameters<typeof manufacturerDatasheetScope>[2],
) {
  const placed = manufacturerDatasheetScope(
    makers,
    (subject) => chosen[PARTS.indexOf(subject)],
    madeBefore,
  )
  return {
    ...placed,
    files: placed.manufacturerDatasheets.map((item) => [item.document, item.version.versionId]),
    codes: placed.issues.map(({ code, lot_id: lot }) => [code, lot]),
  }
}

describe('datasheet-placement', () => {
  test('a whole PDF goes alone, and cut pages with the book they came from', () => {
    const alone = scope([held(0)], [whole(book)])
    assert.deepEqual(alone.files, [['datasheet', book.versionId]])
    assert.deepEqual(alone.versions, [book])

    const cut = scope([held(0)], [{ version: pages, document: book }])
    assert.deepEqual(cut.files, [
      ['datasheet', pages.versionId],
      ['full_document', book.versionId],
    ])
    assert.deepEqual(cut.versions, [pages, book])
    assert.strictEqual(
      cut.manufacturerDatasheets[0]!.version.originalVersionId,
      book.versionId,
      'the pages name their book',
    )
  })

  test('pages of a book over what InvenTree takes go alone, with the book still as evidence', () => {
    const large = { ...book, byteSize: String(10 * 1024 * 1024 + 1) }
    const cut = scope([held(0)], [{ version: pages, document: large }])
    assert.deepEqual(cut.files, [['datasheet', pages.versionId]])
    assert.deepEqual(cut.versions, [pages, large])
    assert.isEmpty(cut.codes)
    // Chosen itself it is planned, and preparation refuses it by its size.
    assert.deepEqual(scope([held(0)], [whole(large)]).files, [['datasheet', large.versionId]])
  })

  test('a lot with no PDF gets none, whatever its manufacturer part has', () => {
    for (const datasheet of ['absent', 'present', 'unknown'] as const) {
      const none = scope([held(0, { datasheet })], [])
      assert.isEmpty([...none.files, ...none.codes])
    }
  })

  test('one that has a datasheet is left alone, and one not read blocks its lot', () => {
    const present = scope([held(0, { datasheet: 'present' })], [whole(book)])
    assert.isEmpty([...present.files, ...present.versions, ...present.codes])
    const unread = scope([held(0, { datasheet: 'unknown' })], [whole(book)])
    assert.isEmpty(unread.files)
    assert.deepEqual(unread.codes, [['datasheet_unknown', LOTS[0]]])
  })

  test('one an earlier round of a lot gave this datasheet gets it no more, read or not', () => {
    const madeBefore = (lotId: string) => ({
      makerDatasheet: (manufacturerPart: string, digest: string) =>
        lotId === LOTS[0] && manufacturerPart === '88' && digest === book.digest,
    })
    for (const datasheet of ['absent', 'unknown'] as const) {
      const both = [held(0, { datasheet }), held(1, { datasheet })]
      const given = scope(both, [whole(book), whole(book)], madeBefore)
      assert.isEmpty([...given.files, ...given.versions, ...given.codes])
    }
    assert.lengthOf(scope([held(0)], [whole(other)], madeBefore).files, 1)
    const another = { manufacturerPart: { pk: '89' } }
    assert.lengthOf(scope([held(0, another)], [whole(book)], madeBefore).files, 1)
  })

  test('two lots of one manufacturer part give it one datasheet, and must agree on it', () => {
    const both = [held(0), held(1)]
    assert.lengthOf(scope(both, [whole(book), whole(book)]).files, 1)
    assert.lengthOf(scope(both, [undefined, whole(book)]).files, 1)
    const differing = scope(both, [whole(book), whole(other)])
    assert.isEmpty(differing.files)
    assert.deepEqual(differing.codes, [
      ['datasheet_choice_required', LOTS[0]],
      ['datasheet_choice_required', LOTS[1]],
    ])
    const apart = [held(0), held(1, { manufacturerPart: { pk: '89' } })]
    assert.lengthOf(scope(apart, [whole(book), whole(other)]).files, 2)
  })

  test('a new Part’s manufacturer part is the one made with it, unless an earlier run made it', () => {
    const createKey = logicalEffectKey(PARTS[0]!, 'create_part')
    const material = {
      effects: [
        { lot_id: LOTS[0], part_operation_key: createKey },
        { lot_id: LOTS[1], part_id: '144' },
      ],
    } as unknown as ManualMaterial
    const binding = {
      subjectId: PARTS[0],
      prior: null,
      spec: { manufacturer: { mpn: 'MPN-1' } },
    } as unknown as PartBinding
    assert.deepEqual(newPartMakers(material, [binding]), [
      {
        lotId: LOTS[0]!,
        partSubjectId: PARTS[0]!,
        part: null,
        manufacturerPart: { operationKey: logicalEffectKey(PARTS[0]!, 'manufacturer') },
        datasheet: 'absent',
      },
    ])
    const prior = { runId: testId('f', 1), intentId: testId('f', 2), pk: '155' }
    assert.isEmpty(newPartMakers(material, [{ ...binding, prior }]))
    const nameless = { ...binding, spec: { ...binding.spec, manufacturer: null } }
    assert.isEmpty(newPartMakers(material, [nameless]))
  })
})
