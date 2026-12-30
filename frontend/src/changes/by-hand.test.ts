import { testId } from '@invimport/contracts/testing'
import { describe, expect, it } from 'vitest'
import {
  catalogueRun,
  PARAMETER_KEY,
  PART_KEY,
} from '#/components/changes/fixtures/catalogue-round'
import { byHandRecord } from './by-hand'

const effects = catalogueRun({}).supported_effects!
const value = effects.find((item) => item.operation_key === PARAMETER_KEY)!
const part = effects.find((item) => item.operation_key === PART_KEY)!
const made = { ...part, certainty: 'confirmed' as const, remote_pks: ['501'] }
const bare = { ...value, dependencies: [], inputs: {} }

describe('the record a step is done on by hand', () => {
  it('is the Part an existing-Part change names, or the one a round made', () => {
    const change = { ...bare, inputs: { part: '144' } }
    expect(byHandRecord('part', change, [], undefined)).toEqual({
      title: 'Part #144',
      path: 'web/part/144/',
    })
    expect(byHandRecord('part', value, [made, value], undefined)?.path).toBe('web/part/501/')
  })

  it('is the item, the manufacturer part or the order', () => {
    const item = { ...bare, stock_item: '7101' }
    expect(byHandRecord('stock', item, [], undefined)?.path).toBe('web/stock/item/7101/')
    const held = { ...bare, inputs: { manufacturer_part: '88' } }
    const path = 'web/purchasing/manufacturer-part/88/'
    expect(byHandRecord('maker', held, [], undefined)?.path).toBe(path)
    const maker = { ...made, operation_key: testId('e', 9), remote_pks: ['88'] }
    const key = maker.operation_key
    const file = { ...bare, inputs: { manufacturer_part_operation_key: key } }
    expect(byHandRecord('maker', file, [maker], undefined)?.path).toBe(path)
    const order = { draft_id: testId('d', 1), pk: '12', number: 'PO-0012', last_read: null }
    expect(byHandRecord('order', bare, [], order)?.path).toBe('web/purchasing/purchase-order/12/')
  })

  it('is none while its number isn’t known', () => {
    const lost = { ...made, certainty: 'unknown' as const }
    expect(byHandRecord('part', value, [lost, value], undefined)).toBeNull()
    expect(byHandRecord('stock', bare, [], undefined)).toBeNull()
    expect(byHandRecord('maker', bare, [], undefined)).toBeNull()
    expect(byHandRecord('order', bare, [], undefined)).toBeNull()
  })
})
