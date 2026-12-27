import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { TEST_IDS } from '@invimport/contracts/testing'
import { matchReader } from '#/inventory/match-reads.ts'
import type { MatchListOperation } from '#/inventory/transport.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { partHoldingsReader } from './holdings.ts'

useSystemClock()

const PART_DETAIL = { pk: 144, name: '10k resistor', IPN: '', image: null, active: true }

const PARAMETER = {
  pk: 5501,
  template: 11,
  model_type: 'part.part',
  model_id: 144,
  data: '5%',
  template_detail: { pk: 11, name: 'Tolerance' },
}
const MAKER_PART = {
  pk: 3001,
  part: 144,
  MPN: 'MPN-1',
  manufacturer: 71,
  manufacturer_detail: { pk: 71, name: 'Yageo' },
  part_detail: PART_DETAIL,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const page = (rows: unknown[], count = rows.length) => json({ count, results: rows })

type Lists = Partial<Record<MatchListOperation['kind'], () => Response>>

async function holdings(
  lists: Lists = {},
  part = json({ pk: 144, locked: true, purchaseable: true }),
) {
  const reader = matchReader({
    targetContextId: TEST_IDS.targetContext,
    read: async () => part,
    matchList: async ({ kind }) => lists[kind]?.() ?? page([]),
  })
  const result = await partHoldingsReader(reader)('144')
  validate('ExistingPartHoldings', result)
  return result
}

describe('partHoldingsReader', () => {
  test('gives what the Part holds, by name, and whether each list is whole', async () => {
    const found = await holdings({
      list_part_parameters: () => page([PARAMETER]),
      list_manufacturer_parts: () => page([MAKER_PART], 2),
    })
    assert.isTrue(found.locked)
    assert.isTrue(found.purchaseable)
    assert.deepEqual(found.parameters, {
      rows: [{ row_pk: '5501', template_pk: '11', name: 'Tolerance', data: '5%' }],
      complete: true,
    })
    assert.deepEqual(found.manufacturer_parts, {
      rows: [{ row_pk: '3001', company_pk: '71', company: 'Yageo', number: 'MPN-1' }],
      complete: false,
    })
    assert.deepEqual(found.supplier_parts, { rows: [], complete: true })
  })

  test('a Part that isn’t purchaseable says so, since InvenTree refuses its company parts', async () => {
    const refused = () => json({ part: ['Select a valid choice.'] }, 400)
    const found = await holdings(
      {
        list_part_parameters: () => page([PARAMETER]),
        list_manufacturer_parts: refused,
        list_supplier_parts: refused,
      },
      json({ pk: 144, locked: false, purchaseable: false }),
    )
    assert.isFalse(found.purchaseable)
    assert.isNull(found.manufacturer_parts)
    assert.isNull(found.supplier_parts)
    assert.isTrue(found.parameters?.complete, 'its parameters can still change')
  })

  test('a refused list is never shown as an empty one', async () => {
    const { parameters, supplier_parts: suppliers } = await holdings({
      list_part_parameters: () => page([{ ...PARAMETER, model_id: 145 }]),
      list_supplier_parts: () => json({ part: ['Select a valid choice.'] }, 400),
    })
    assert.isNull(parameters, 'another Part’s row')
    assert.isNull(suppliers)
  })

  test('a Part that is gone or can’t be read has no lists to show', async () => {
    for (const [status, code] of [
      ['not_found', 404],
      ['unavailable', 500],
    ] as const) {
      const lists = { list_part_parameters: () => assert.fail('nothing else is read') }
      const found = await holdings(lists, json({}, code))
      assert.include(found, { status, parameters: null, manufacturer_parts: null })
      assert.isNull(found.purchaseable, 'not known, so never shown as not purchaseable')
    }
  })
})
