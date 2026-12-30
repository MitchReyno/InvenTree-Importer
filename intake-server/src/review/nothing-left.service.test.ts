import { assert, describe, test } from 'vitest'
import { nothingLeft, type StepLot, type UnmadeStep } from './nothing-left.service.ts'

const lot = (fields: Partial<StepLot> = {}): StepLot => ({
  retired: false,
  excluded: false,
  held: false,
  ...fields,
})
const [open, excluded, held] = [lot(), lot({ excluded: true }), lot({ held: true })]

const ends = (lots: StepLot[], fields: Partial<UnmadeStep> = {}) =>
  nothingLeft({ ruledOutBy: null, onlyByHand: false, ...fields, lots })

describe('nothing-left.service', () => {
  test('a step ends once every lot it could be for is excluded', () => {
    assert.isTrue(ends([excluded, excluded]))
    for (const other of [open, held, lot({ retired: true })]) {
      assert.isFalse(ends([excluded, other]))
    }
    assert.isFalse(ends([]))
  })

  test('a step on what its round made asks, though its lots are excluded', () => {
    assert.isFalse(ends([excluded], { onlyByHand: true }))
  })

  test('a step that needs a record the operator kept ends, unless a lot can go again', () => {
    const kept = { ruledOutBy: 'kept_as_found' as const }
    assert.isTrue(ends([held, excluded], kept))
    assert.isTrue(ends([held], { ...kept, onlyByHand: true }))
    assert.isFalse(ends([held, open], kept))
    assert.isFalse(ends([held], { ruledOutBy: 'not_made' }))
  })
})
