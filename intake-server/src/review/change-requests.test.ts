import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { DRAFTS, draftBindings } from '#test/support/catalogue-plan.ts'
import { changeReads } from './change-requests.ts'
import { NOTHING_MADE } from './earlier-rounds.service.ts'
import type { LotPartChanges } from './existing-part-choices.ts'

const LOT = testId('a', 1)
const standings = [{ lotId: LOT, targetPartPk: '144' }]
const fill = { part_pk: '144', template_pk: '13', value: '5 V' }
const changes = (companies: LotPartChanges['companies'] = []): LotPartChanges => ({
  part_pk: '144',
  parameters: [{ template_pk: '12', value: '4.7 kΩ', expected: { row_pk: '55', data: '10 kΩ' } }],
  companies,
})

const maker = {
  role: 'manufacturer',
  company: { draft_id: DRAFTS.acme.draftId },
  name: 'Acme',
  number: 'MPN-1',
} as const

function reads(
  changed?: LotPartChanges,
  fills = [fill],
  priors = {},
  datasheetLots?: ReadonlySet<string>,
) {
  const material = {
    partChanges: new Map(changed ? [[LOT, changed]] : []),
    partFills: new Map([[LOT, fills]]),
  }
  const catalogue = [...draftBindings({ priors }).values()]
  const scope = {
    drafts: catalogue,
    madeBefore: () => NOTHING_MADE,
    changesExistingParts: true,
    ...(datasheetLots ? { datasheetLots } : {}),
  }
  return changeReads(material, standings, scope).get(LOT)
}

describe('change-requests', () => {
  test('a lot with nothing confirmed for its Part reads nothing', () => {
    assert.isUndefined(reads(undefined, []))
    // Confirmed for a Part the lot was matched to before.
    assert.isUndefined(reads(undefined, [{ ...fill, part_pk: '9' }]))
  })

  test('changes name the row they replace, and fills of the same Part none', () => {
    assert.deepEqual(reads(changes())?.parameters, [
      { template: '12', value: '4.7 kΩ', expected: { row: '55', data: '10 kΩ' } },
      { template: '13', value: '5 V', expected: null },
    ])
  })

  test('a fill an earlier round made is read again, and is all an older deployment reads', () => {
    const material = {
      partChanges: new Map([[LOT, changes([maker])]]),
      partFills: new Map([[LOT, [fill, { ...fill, template_pk: '14' }]]]),
    }
    const made = { runId: testId('b', 1), round: '1', confirmedSince: false }
    const read = (changesExistingParts: boolean, round: typeof made | undefined = made) =>
      changeReads(material, standings, {
        drafts: [],
        madeBefore: () => ({
          parameter: (part, template, value) =>
            part === '144' && template === '13' && value === '5 V' ? round : undefined,
        }),
        changesExistingParts,
      }).get(LOT)
    const again = { template: '13', value: '5 V', expected: null, made: true }
    const [, ...fills] = read(true)!.parameters
    assert.deepEqual(fills, [again, { template: '14', value: '5 V', expected: null }])
    assert.deepEqual(read(false), { part: '144', parameters: [again], companies: [] })
  })

  test('a drafted maker is read only once an earlier run made it, whatever its name is now', () => {
    const changed = changes([
      maker,
      { role: 'supplier', company: { pk: '72' }, name: 'Mouser', number: 'SKU-1' },
    ])
    const prior = { runId: testId('b', 1), intentId: testId('b', 2), pk: '71' }
    const pks = (priors = {}) =>
      reads(changed, [], priors)?.companies.map(({ pk, name }) => [pk, name])

    assert.deepEqual(pks(), [
      [null, null],
      ['72', 'Mouser'],
    ])
    assert.deepEqual(pks({ acme: prior })![0], ['71', null])
  })

  test('only a lot with a datasheet to place asks for its manufacturer part’s', () => {
    const named = [
      { role: 'manufacturer', company: { pk: '71' }, name: 'Acme', number: 'MPN-1' },
      { role: 'supplier', company: { pk: '72' }, name: 'Mouser', number: 'SKU-1' },
    ] as const
    const asked = (lots?: ReadonlySet<string>) =>
      reads(changes([...named]), [], {}, lots)!.companies.map(({ datasheet }) => datasheet)
    assert.deepEqual(asked(new Set([LOT])), [true, undefined])
    assert.deepEqual(asked(), [undefined, undefined])
  })
})
