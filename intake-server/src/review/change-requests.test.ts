import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { DRAFTS, draftBindings } from '#test/support/catalogue-plan.ts'
import { changeReads } from './change-requests.ts'
import type { LotPartChanges } from './existing-part-choices.ts'

const LOT = testId('a', 1)
const standings = [{ lotId: LOT, targetPartPk: '144' }]
const fill = { part_pk: '144', template_pk: '13', value: '5 V' }
const changes = (companies: LotPartChanges['companies'] = []): LotPartChanges => ({
  part_pk: '144',
  parameters: [{ template_pk: '12', value: '4.7 kΩ', expected: { row_pk: '55', data: '10 kΩ' } }],
  companies,
})

function reads(changed?: LotPartChanges, fills = [fill], priors = {}) {
  const material = {
    partChanges: new Map(changed ? [[LOT, changed]] : []),
    partFills: new Map([[LOT, fills]]),
  }
  return changeReads(material, standings, [...draftBindings({ priors }).values()]).get(LOT)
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

  test('a fill an earlier round made is read again, since the Part may hold it', () => {
    const material = { partChanges: new Map(), partFills: new Map([[LOT, [fill]]]) }
    const made = { runId: testId('b', 1), round: '1', confirmedSince: false }
    const read = changeReads(material, standings, [], () => ({
      parameter: (part, template, value) =>
        part === '144' && template === '13' && value === '5 V' ? made : undefined,
    }))
    assert.deepEqual(read.get(LOT)?.parameters, [
      { template: '13', value: '5 V', expected: null, made: true },
    ])
  })

  test('a drafted maker is read only once an earlier run made it, whatever its name is now', () => {
    const company = { draft_id: DRAFTS.acme.draftId }
    const changed = changes([
      { role: 'manufacturer', company, name: 'Acme', number: 'MPN-1' },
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
})
