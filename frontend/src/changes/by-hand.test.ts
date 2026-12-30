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
    expect(byHandRecord('part', change, [], {})).toEqual({
      title: 'Part #144',
      path: 'web/part/144/',
    })
    expect(byHandRecord('part', value, [made, value], {})?.path).toBe('web/part/501/')
  })

  it('is the Part an earlier round made, which only the file names', () => {
    const upload = {
      ...bare,
      kind: 'part_attachment' as const,
      inputs: { artifact_key: testId('a', 1), destination_key: `created:${testId('b', 1)}:abc` },
    }
    const file = { artifact_key: testId('a', 1), part_id: '501' }
    const run = { part_attachments: [file] } as Parameters<typeof byHandRecord>[3]
    expect(byHandRecord('part', upload, [], run)?.path).toBe('web/part/501/')
    expect(byHandRecord('part', upload, [], {})).toBeNull()
  })

  it('is the item, the manufacturer part or the order', () => {
    const item = { ...bare, stock_item: '7101' }
    expect(byHandRecord('stock', item, [], {})?.path).toBe('web/stock/item/7101/')
    const held = { ...bare, inputs: { manufacturer_part: '88' } }
    const path = 'web/purchasing/manufacturer-part/88/'
    expect(byHandRecord('maker', held, [], {})?.path).toBe(path)
    const maker = { ...made, operation_key: testId('e', 9), remote_pks: ['88'] }
    const key = maker.operation_key
    const file = { ...bare, inputs: { manufacturer_part_operation_key: key } }
    expect(byHandRecord('maker', file, [maker], {})?.path).toBe(path)
    const order = { draft_id: testId('d', 1), pk: '12', number: 'PO-0012', last_read: null }
    expect(byHandRecord('order', bare, [], { round_order: order })?.path).toBe(
      'web/purchasing/purchase-order/12/',
    )
  })

  it('is none while its number isn’t known', () => {
    const lost = { ...made, certainty: 'unknown' as const }
    expect(byHandRecord('part', value, [lost, value], {})).toBeNull()
    expect(byHandRecord('stock', bare, [], {})).toBeNull()
    expect(byHandRecord('maker', bare, [], {})).toBeNull()
    expect(byHandRecord('order', bare, [], {})).toBeNull()
  })
})
