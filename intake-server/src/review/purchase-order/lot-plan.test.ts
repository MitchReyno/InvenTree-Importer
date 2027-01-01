import { assert, describe, test } from 'vitest'
import {
  held,
  heldLine,
  orderInput,
  requestedLot,
  type OrderRound,
} from '#test/support/order-round.ts'
import { planLot } from './lot-plan.ts'

/** Lot 2, on the Part InvenTree has, as the round plans it. */
function planned(round: OrderRound = {}) {
  const lot = requestedLot(2)
  const input = orderInput({ lots: [lot], ...round })
  const outcome = planLot(lot, input.operations[0]!, input.request.ask!, input)
  return 'planned' in outcome
    ? { ...outcome.planned, warned: outcome.warnings.map(({ code }) => code) }
    : outcome.issues.map(({ code }) => code)
}

describe('lot-plan', () => {
  test('a lot takes the line InvenTree has for it, or a new one with the same amounts', () => {
    const amounts = { quantity: '2.5', packSize: '1', price: null, currency: null }
    assert.deepInclude(planned(), { line: { row: null, ...amounts } })
    const current = held([heldLine(2)])
    assert.deepInclude(planned({ reading: { current } }), { line: { row: '82', ...amounts } })
  })

  test('everything InvenTree would refuse of a received lot is said at once', () => {
    const stopped = planned({ operation: { location: null }, existingPart: { virtual: true } })
    assert.deepEqual(stopped, ['receive_needs_location', 'receive_virtual_part'])
    assert.isNotArray(planned({ operation: { location: null }, ask: { receiving: 'link' } }))
  })

  test('the supplier part’s packaging is planned only for a lot with none of its own', () => {
    const supplierParts = [{ pk: '5001', sku: 'SKU-9', pack: '1', packaging: 'Reel' }]
    assert.deepInclude(planned({ existingPart: { supplierParts } }), {
      packaging: 'Reel',
      warned: ['order_uses_part_packaging'],
    })
    const operation = { details: { packaging: 'Bag' } }
    assert.deepInclude(planned({ existingPart: { supplierParts }, operation }), {
      packaging: null,
      warned: [],
    })
  })
})
