import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { evidence, id } from '#test/support/effects-run-plan.ts'
import {
  BOOK,
  datasheetPlan,
  datasheetPlanInput,
  LARGE_BOOK,
  ON,
  PAGES,
  placed,
  placedKeys,
  type DatasheetOn,
} from '#test/support/manufacturer-datasheets.ts'
import { decodeEffectsPlan } from './effects-plan.ts'
import { wholeDocument, type ManufacturerDatasheet } from './manufacturer-datasheets.ts'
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

  test('a whole PDF too large for InvenTree is named once, though it goes on two records', () => {
    const { plan } = datasheetPlan('new', LARGE_BOOK, null, LARGE_BOOK)
    assert.lengthOf(plan.partAttachments, 1)
    assert.lengthOf(uploadsOverServerLimit(plan), 1)
    assert.lengthOf(uploadsOverServerLimit({ ...plan, partAttachments: [] }), 1)
  })

  test('pages are too large by their own size, whatever became of their book', () => {
    const pages = { ...PAGES, byteSize: LARGE_BOOK.byteSize }
    const [item] = placed('held', pages, LARGE_BOOK)
    const { plan } = datasheetPlan('held')
    const files = uploadsOverServerLimit({ ...plan, manufacturerDatasheets: [item!] })
    assert.deepEqual(files, [{ version: pages, lotId: null }])
  })

  test('a book goes beside its pages up to what InvenTree takes, and no further', () => {
    const atLimit = { ...BOOK, byteSize: String(10 * 1024 * 1024) }
    assert.strictEqual(wholeDocument(PAGES, [PAGES, atLimit]), 'beside')
    assert.strictEqual(wholeDocument(PAGES, [PAGES, LARGE_BOOK]), 'too_large')
    assert.strictEqual(wholeDocument(LARGE_BOOK, [LARGE_BOOK]), 'none')
    assert.throws(() => wholeDocument(PAGES, [PAGES]), 'media_original_authority_missing')
  })

  test('a plan holds pages alone exactly when their book is too large', () => {
    for (const on of ['new', 'added', 'held'] as const) {
      const { plan } = datasheetPlan(on, PAGES, null, LARGE_BOOK)
      assert.deepEqual(
        plan.effects
          .filter(({ kind }) => ['manufacturer_datasheet', 'part_attachment'].includes(kind))
          .map(({ input }) => [input.comment, input.version_id]),
        (on === 'new' ? [1, 2] : [1]).map(() => ['Datasheet', PAGES.versionId]),
        on,
      )
      assert.deepEqual(decode(plan), plan)
      assert.isEmpty(uploadsOverServerLimit(plan))
    }
    const input = datasheetPlanInput('held', PAGES, null, LARGE_BOOK)
    const both = placed('held').map((item) =>
      item.document === 'full_document' ? { ...item, version: LARGE_BOOK } : item,
    )
    assert.throws(
      () => buildRealServerPlan({ ...input, manufacturerDatasheets: both }, 'owned-fake-effects/5'),
      'invalid_manufacturer_datasheet',
    )
  })

  test('a new Part’s pages come without their book only when it is too large', () => {
    for (const [book, alone] of [
      [BOOK, false],
      [LARGE_BOOK, true],
    ] as const) {
      const input = datasheetPlanInput('new', PAGES, null, book)
      const whole = { ...datasheetPlanInput('new').partAttachments[1]!, version: book }
      const files = [input.partAttachments[0]!, ...(alone ? [whole] : [])]
      assert.throws(
        () => buildRealServerPlan({ ...input, partAttachments: files }, 'owned-fake-effects/5'),
        'part_attachment_comment_changed',
      )
    }
  })
})
