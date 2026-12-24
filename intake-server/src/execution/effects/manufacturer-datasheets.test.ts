import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { evidence, id } from '#test/support/effects-run-plan.ts'
import {
  BOOK,
  datasheetPlan,
  datasheetPlanInput,
  ON,
  PAGES,
  placed,
  placedKeys,
  type DatasheetOn,
} from '#test/support/manufacturer-datasheets.ts'
import { decodeEffectsPlan } from './effects-plan.ts'
import type { ManufacturerDatasheet } from './manufacturer-datasheets.ts'
import { buildRealServerPlan } from './stage-effects-plan.ts'
import { uploadsOverServerLimit } from './stock-steps.ts'

const decode = (value: unknown) => {
  const bytes = Buffer.from(canonical(value))
  return decodeEffectsPlan(bytes, sha256(bytes))
}
const planWith = (on: DatasheetOn, manufacturerDatasheets: ManufacturerDatasheet[]) =>
  buildRealServerPlan({ ...datasheetPlanInput(on), manufacturerDatasheets }, 'owned-fake-effects/5')

describe('manufacturer-datasheets', () => {
  test('cut pages go on the manufacturer part with the whole book after them', () => {
    for (const on of ['new', 'added', 'held'] as const) {
      const { plan } = datasheetPlan(on)
      const [pages, book] = placedKeys(on)
      const steps = plan.effects.filter(({ kind }) => kind === 'manufacturer_datasheet')
      const target = ON[on].manufacturerPart
      const maker = 'operationKey' in target ? [target.operationKey] : []
      const named: Record<string, string> =
        'operationKey' in target
          ? { manufacturer_part_operation_key: target.operationKey }
          : { manufacturer_part: target.pk }
      assert.deepEqual(
        steps.map(({ operationKey, dependencies, input }) => ({
          operationKey,
          dependencies,
          input,
        })),
        [
          {
            operationKey: pages!,
            dependencies: maker,
            input: { ...named, comment: 'Datasheet', ...fileOf(PAGES) },
          },
          {
            operationKey: book!,
            dependencies: [...maker, pages!],
            input: { ...named, comment: 'Datasheet (full document)', ...fileOf(BOOK) },
          },
        ],
        on,
      )
      assert.deepEqual(decode(plan), plan)
    }
  })

  const fileOf = ({ versionId, blobDigest, byteSize }: typeof BOOK) => ({
    version_id: versionId,
    blob_sha256: blobDigest,
    byte_size: byteSize,
    media_type: 'application/pdf',
  })

  test('a whole PDF goes alone, and a plan with none holds an empty section', () => {
    const { plan } = datasheetPlan('held', BOOK)
    assert.deepEqual(plan.manufacturerDatasheets, placed('held', BOOK))
    const { plan: none } = planWith('held', [])
    assert.deepEqual(none.manufacturerDatasheets, [])
    const { manufacturerDatasheets: _none, ...without } = none
    assert.throws(() => decode(without))
  })

  const [pages, book] = placed('held') as [ManufacturerDatasheet, ManufacturerDatasheet]
  const photo = evidence(501, 'image/png')
  const refused: [string, DatasheetOn, ManufacturerDatasheet[]][] = [
    ['pages without their book', 'held', [pages]],
    ['a book without its pages', 'held', [book]],
    ['a book before its pages', 'held', [book, pages]],
    ['a whole PDF beside another', 'held', [{ ...pages, version: BOOK }, book]],
    ['two datasheets on one', 'held', [pages, book, { ...pages, version: BOOK }]],
    [
      'the book on another manufacturer part',
      'held',
      [pages, { ...book, manufacturerPart: { pk: '89' } }],
    ],
    ['a photo', 'held', [{ ...pages, version: photo }]],
    [
      'a file the plan has no evidence of',
      'held',
      [{ ...pages, version: evidence(509, 'application/pdf') }],
    ],
    [
      'a Part no stock line uses',
      'held',
      [
        { ...pages, part: '9' },
        { ...book, part: '9' },
      ],
    ],
    ['a manufacturer part no step adds', 'held', placed('added')],
    ['another Part’s added manufacturer part', 'added', placed('new')],
    [
      'a new Part’s step by a wrong key',
      'new',
      placed('new').map((item) => ({ ...item, manufacturerPart: { operationKey: id(9) } })),
    ],
  ]
  for (const [name, on, items] of refused) {
    test(`a plan is refused with ${name}`, () => {
      assert.throws(
        () => planWith(on, items),
        /invalid_manufacturer_datasheet|media_original_authority_missing/,
      )
    })
  }

  test('a plan is refused with pages beside a book they were not cut from', () => {
    const other = evidence(504, 'application/pdf')
    const input = { ...datasheetPlanInput('held'), evidence: [BOOK, PAGES, other] }
    assert.doesNotThrow(() => buildRealServerPlan(input, 'owned-fake-effects/5'))
    const wrong = { ...input, manufacturerDatasheets: placed('held', PAGES, other) }
    assert.throws(
      () => buildRealServerPlan(wrong, 'owned-fake-effects/5'),
      'invalid_manufacturer_datasheet',
    )
  })

  test('a Part an earlier run made gets no manufacturer part’s datasheet', () => {
    const prior = { runId: id(901), intentId: id(902), pk: '155' }
    const input = datasheetPlanInput('new', PAGES, prior)
    assert.doesNotThrow(() => buildRealServerPlan(input, 'owned-fake-effects/5'))
    assert.throws(
      () =>
        buildRealServerPlan(
          { ...input, manufacturerDatasheets: placed('new') },
          'owned-fake-effects/5',
        ),
      /invalid_manufacturer_datasheet/,
    )
  })

  test('a file too large for InvenTree is named once, though it goes on two records', () => {
    const large = { ...BOOK, byteSize: String(11 * 1024 * 1024) }
    const { plan } = datasheetPlan('new')
    const partAttachments = plan.partAttachments.map((item) =>
      item.version.versionId === BOOK.versionId ? { ...item, version: large } : item,
    )
    const manufacturerDatasheets = placed('new').map((item) =>
      item.document === 'full_document' ? { ...item, version: large } : item,
    )
    assert.lengthOf(uploadsOverServerLimit({ ...plan, partAttachments, manufacturerDatasheets }), 1)
    const only = { ...plan, partAttachments: [], manufacturerDatasheets }
    assert.lengthOf(uploadsOverServerLimit(only), 1)
  })
})
