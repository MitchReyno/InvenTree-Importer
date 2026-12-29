import { isPlaceholderSku } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { orderInput, requestedLot, type OrderRound } from '#test/support/order-round.ts'
import { HELD_SUPPLIER_PART, PLANNED_SUPPLIER_PART } from '#test/support/order-plan.ts'
import { supplierPartOf } from './lot-supplier-part.ts'

/** What lot n of the round was bought as. */
function boughtAs(n: number, round: OrderRound = {}) {
  const input = orderInput(round)
  const lot = input.request.lots.find(({ lotId }) => lotId === requestedLot(n).lotId)!
  const outcome = supplierPartOf(lot, input.request.ask!, input)
  return 'issue' in outcome ? outcome.issue.code : outcome.part
}

const none = { existingPart: { supplierParts: [] }, newPart: { supplier: null } }

describe('lot-supplier-part', () => {
  test('a new Part’s is the one this plan makes, and another’s is InvenTree’s', () => {
    assert.deepInclude(boughtAs(1), { target: PLANNED_SUPPLIER_PART })
    assert.deepInclude(boughtAs(2), { target: { pk: HELD_SUPPLIER_PART }, sku: 'SKU-9' })
  })

  test('a made-up one is the same however often it is planned, and one to a Part', () => {
    const round = { ...none, ask: { missingSku: 'placeholder' as const } }
    const [created, existing] = [boughtAs(1, round), boughtAs(2, round)]
    assert(created !== null && typeof created === 'object')
    assert(existing !== null && typeof existing === 'object')
    assert.isTrue(isPlaceholderSku(created.sku))
    assert.notStrictEqual(created.sku, existing.sku)
    assert.deepEqual(boughtAs(2, round), existing)
    assert.property(created.placeholder, 'new')
    assert.property(existing.placeholder, 'existing')
  })

  test('with no number the lot is asked about, or gets no line', () => {
    assert.strictEqual(boughtAs(2, { ...none, ask: { missingSku: 'ask' } }), 'order_sku_required')
    assert.isNull(boughtAs(2, none))
  })
})
