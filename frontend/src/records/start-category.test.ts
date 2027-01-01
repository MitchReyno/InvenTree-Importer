import { describe, expect, it } from 'vitest'
import type { BatchRecordDto } from '@invimport/contracts'
import { proposedStart, startCategory } from './start-category'

const observed = { observation_id: 'category-1', model: 'category', pk: '81' }

const part = (spec: object, more: object = {}) =>
  ({
    key: 'part:lot-1',
    type: 'part',
    part_ids: [],
    lot_ids: ['lot-1'],
    confirm_all: { kind: 'start_part', spec: { name: 'Red LED', ...spec } },
    ...more,
  }) as unknown as BatchRecordDto

const lot = (id: string) =>
  ({ type: 'stock_item', part_ids: [], lot_ids: [id] }) as unknown as BatchRecordDto

describe('proposedStart', () => {
  it('gives the name and catalogue category Confirm all would start the Part with', () => {
    expect(proposedStart(part({ category: observed }))).toEqual({
      name: 'Red LED',
      categoryId: 'category-1',
    })
  })

  it('leaves out a category still to be created, and a Part with nothing to confirm', () => {
    const drafted = { draft_id: 'draft-1', kind: 'category' }
    expect(proposedStart(part({ category: drafted }))).toEqual({ name: 'Red LED' })
    expect(proposedStart(part({}, { confirm_all: undefined }))).toBeUndefined()
  })
})

describe('startCategory', () => {
  it('takes the category from the record of the lot’s own Part', () => {
    const records = [part({ category: observed })]
    expect(startCategory(records, lot('lot-1'))).toBe('category-1')
    expect(startCategory(records, lot('lot-2'))).toBeUndefined()
  })
})
