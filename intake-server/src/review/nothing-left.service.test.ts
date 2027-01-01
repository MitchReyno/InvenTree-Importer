import { assert, describe, test } from 'vitest'
import { goesOnMade, nothingLeft, type StepLot, type UnmadeStep } from './nothing-left.service.ts'

const ends = (lots: StepLot[] | null, fields: Partial<UnmadeStep> = {}) =>
  nothingLeft({ ruledOutBy: null, onMade: false, ...fields, lots })

describe('nothing-left.service', () => {
  test('a step ends once every lot that wants it is settled, or none does', () => {
    assert.isTrue(ends(['settled', 'settled']))
    assert.isTrue(ends([]))
    assert.isTrue(ends([], { onMade: true }))
    assert.isFalse(ends(['settled', 'open']))
    assert.isFalse(ends(['settled', 'held']))
  })

  test('a step asks while nothing says who wants it', () => {
    assert.isFalse(ends(null))
    assert.isFalse(ends(null, { ruledOutBy: 'kept_as_found' }))
  })

  test('a step on what its round made asks, though its lots are settled', () => {
    assert.isFalse(ends(['settled'], { onMade: true }))
  })

  test('a step that needs a record the operator kept ends, unless a lot can go again', () => {
    const kept = { ruledOutBy: 'kept_as_found' as const }
    assert.isTrue(ends(['held', 'settled'], kept))
    assert.isTrue(ends(['held'], { ...kept, onMade: true }))
    assert.isFalse(ends(['held', 'open'], kept))
    assert.isFalse(ends(['held'], { ruledOutBy: 'not_made' }))
  })

  test('a step goes on what its round made: its Part or order, but not a record it only names', () => {
    const effects = [
      { operationKey: 'category', kind: 'create_category', dependencies: [] },
      { operationKey: 'part', kind: 'create_part', dependencies: ['category'] },
      { operationKey: 'file', kind: 'part_attachment', dependencies: ['part'] },
      { operationKey: 'other', kind: 'part_attachment', dependencies: [] },
      { operationKey: 'order', kind: 'create_order', dependencies: [] },
      { operationKey: 'line', kind: 'create_order_line', dependencies: ['order'] },
      { operationKey: 'note', kind: 'order_note', dependencies: ['order'] },
      { operationKey: 'issue', kind: 'issue_order', dependencies: ['line'] },
      { operationKey: 'complete', kind: 'complete_order', dependencies: ['lot'] },
    ]
    const plan = { effects } as unknown as Parameters<typeof goesOnMade>[0]
    const on = (certainty: 'confirmed' | 'none', left = false) => {
      const states = effects.map(({ operationKey, kind }) => ({
        operationKey,
        kind,
        certainty,
        conflict: left && kind === 'issue_order' ? ('order_left_as_is' as const) : null,
      }))
      return effects
        .map(({ operationKey }) => operationKey)
        .filter((key) => goesOnMade(plan, states, key))
    }
    assert.deepEqual(on('confirmed'), ['file', 'note', 'issue', 'complete'])
    assert.isEmpty(on('none'))
    // No more is to be done to an order the operator left as it was.
    assert.deepEqual(on('confirmed', true), ['file', 'note'])
  })
})
