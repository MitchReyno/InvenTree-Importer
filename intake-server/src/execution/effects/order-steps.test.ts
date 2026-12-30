import { assert, describe, test } from 'vitest'
import type { HeldLine, HeldOrder } from '#/inventory/order-reads.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { id } from '#test/support/effects-run-plan.ts'
import {
  MADE_ORDER,
  ORDER_DRAFT,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
import {
  hasEnded,
  isLineReceived,
  lineDifference,
  orderCreateKey,
  orderDifference,
  orderNeeds,
} from './order-steps.ts'
import { orderStepKey } from './purchase-order-plan.ts'

useSystemClock()

const [NEW_PART_LOT, HELD_PART_LOT] = [id(101), id(102)]
const ORDER = orderStepKey(ORDER_DRAFT, 'create_order')
const ISSUE = orderStepKey(ORDER_DRAFT, 'issue_order')
const lineOf = (lot: string) => orderStepKey(lot, 'create_order_line')
const needs = (order: Parameters<typeof orderOf>[0] | null, lot = HELD_PART_LOT) =>
  orderNeeds(orderPlan(order ? orderOf(order) : undefined).plan, { operationKey: lot })

describe('order-steps', () => {
  describe('what a lot’s stock needs of its order', () => {
    test('one received needs its order made, its line added and the order issued', () => {
      assert.deepEqual(needs({ lots: [orderLot(2)] }), [ORDER, lineOf(HELD_PART_LOT), ISSUE])
      const made = orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART })
      assert.deepEqual(needs({ lots: [made] }, NEW_PART_LOT), [
        ORDER,
        PLANNED_SUPPLIER_PART.operationKey,
        lineOf(NEW_PART_LOT),
        ISSUE,
      ])
    })

    test('one that only names the order never waits for it to be issued', () => {
      const named = orderLot(2, { supplierPart: null, line: null })
      assert.deepEqual(needs({ lots: [named] }), [ORDER])
      const lots = [orderLot(2)]
      assert.notInclude(needs({ lots, receiving: 'link' }), ISSUE)
    })

    test('an order and line an earlier round made are waited for no more', () => {
      const lots = [orderLot(2, { line: orderLot.line({ row: '44' }) })]
      const later = orderOf({ prior: MADE_ORDER, status: 'placed', lots })
      const { plan } = orderPlan(later)
      assert.isNull(orderCreateKey(plan))
      assert.deepEqual(orderNeeds(plan, { operationKey: HELD_PART_LOT }), [])
    })

    test('stock on no order needs none of it', () => {
      assert.deepEqual(needs({ lots: [orderLot(2)] }, NEW_PART_LOT), [])
      assert.deepEqual(needs(null), [])
    })
  })

  test('an order is ours only with the supplier, number and date asked for', () => {
    const held: HeldOrder = {
      pk: '61',
      reference: 'PO-0001',
      status: 'pending',
      supplier: '72',
      number: 'SO-1',
      date: '2026-12-01',
    }
    const asked = { supplier: '72', number: 'SO-1', date: '2026-12-01' }
    assert.isNull(orderDifference(held, asked))
    // An order asked for with no date takes the day it was made.
    assert.isNull(orderDifference(held, { ...asked, date: null }))
    for (const [changed, difference] of [
      [{ supplier: '20' }, 'supplier'],
      [{ supplier: null }, 'supplier'],
      [{ number: null }, 'order number'],
      [{ date: '2026-12-02' }, 'date'],
    ] as const) {
      assert.strictEqual(orderDifference({ ...held, ...changed }, asked), difference)
    }
    assert.strictEqual(
      orderDifference({ ...held, supplier: null }, { ...asked, supplier: null }),
      'supplier',
    )
  })

  test('a line is ours only with the supplier part, amount and price asked for', () => {
    const held: HeldLine = {
      pk: '84',
      sku: 'OR-1',
      reference: 'bench-line-1',
      supplierPart: '30',
      quantity: '10.0',
      received: '0.0',
      price: '0.250',
      currency: 'AUD',
    }
    const asked = { supplierPart: '30', quantity: '10', price: '0.25', currency: 'AUD' }
    assert.isNull(lineDifference(held, asked))
    for (const [changed, difference] of [
      [{ supplierPart: null }, 'supplier part'],
      [{ quantity: '11' }, 'quantity'],
      [{ price: '0.26' }, 'price'],
      [{ price: null }, 'price'],
      [{ currency: 'USD' }, 'price'],
    ] as const) {
      assert.strictEqual(lineDifference({ ...held, ...changed }, asked), difference)
    }
    // InvenTree gives a line without a price its own currency.
    const free = { ...asked, price: null, currency: null }
    assert.isNull(lineDifference({ ...held, price: null }, free))
    assert.strictEqual(lineDifference(held, free), 'price')
  })

  test('a line has been received once anything has, and an ended order takes nothing more', () => {
    assert.isFalse(isLineReceived({ received: '0.0' }))
    assert.isTrue(isLineReceived({ received: '0.00001' }))
    for (const status of ['cancelled', 'lost', 'returned'] as const) {
      assert.isTrue(hasEnded({ status }))
    }
    for (const status of ['pending', 'placed', 'on_hold', 'complete'] as const) {
      assert.isFalse(hasEnded({ status }))
    }
  })
})
