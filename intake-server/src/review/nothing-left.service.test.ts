import { assert, describe, test } from 'vitest'
import { goesOnMade, nothingLeft, type StepLot, type UnmadeStep } from './nothing-left.service.ts'

const lot = (fields: Partial<StepLot> = {}): StepLot => ({
  retired: false,
  excluded: false,
  held: false,
  ...fields,
})
const [open, excluded, held] = [lot(), lot({ excluded: true }), lot({ held: true })]

const ends = (lots: StepLot[], fields: Partial<UnmadeStep> = {}) =>
  nothingLeft({ ruledOutBy: null, onMade: false, ...fields, lots })

describe('nothing-left.service', () => {
  test('a step ends once every lot it could be for is excluded', () => {
    assert.isTrue(ends([excluded, excluded]))
    for (const other of [open, held, lot({ retired: true })]) {
      assert.isFalse(ends([excluded, other]))
    }
    assert.isFalse(ends([]))
  })

  test('a step for a lot split or merged since asks, since others may want it', () => {
    const split = lot({ retired: true, excluded: true })
    assert.isFalse(ends([split]))
    assert.isFalse(ends([split], { ruledOutBy: 'kept_as_found' }))
  })

  test('a step on what its round made asks, though its lots are excluded', () => {
    assert.isFalse(ends([excluded], { onMade: true }))
  })

  test('a step that needs a record the operator kept ends, unless a lot can go again', () => {
    const kept = { ruledOutBy: 'kept_as_found' as const }
    assert.isTrue(ends([held, excluded], kept))
    assert.isTrue(ends([held], { ...kept, onMade: true }))
    assert.isFalse(ends([held, open], kept))
    assert.isFalse(ends([held], { ruledOutBy: 'not_made' }))
  })

  test('a step goes on what its round made: its Part or order, but not a record it only names', () => {
    const effects = [
      { operationKey: 'category', kind: 'create_category', dependencies: [] },
      { operationKey: 'part', kind: 'create_part', dependencies: ['category'] },
      { operationKey: 'file', kind: 'part_attachment', dependencies: ['part'] },
      { operationKey: 'other', kind: 'part_attachment', dependencies: [] },
      { operationKey: 'order', kind: 'create_order', dependencies: [] },
      { operationKey: 'line', kind: 'create_order_line', dependencies: ['order'] },
      { operationKey: 'complete', kind: 'complete_order', dependencies: ['lot'] },
    ]
    const plan = { effects } as unknown as Parameters<typeof goesOnMade>[0]
    const on = (certainty: 'confirmed' | 'none') => {
      const states = effects.map(({ operationKey, kind }) => ({ operationKey, kind, certainty }))
      return effects.filter((step) => goesOnMade(plan, states, step.operationKey))
    }
    assert.deepEqual(
      on('confirmed').map(({ operationKey }) => operationKey),
      ['file', 'complete'],
    )
    assert.isEmpty(on('none'))
  })
})
