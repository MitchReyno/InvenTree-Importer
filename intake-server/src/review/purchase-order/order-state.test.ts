import { assert, describe, test } from 'vitest'
import { held, heldLine, heldOrder, orderInput, requestedLot } from '#test/support/order-round.ts'
import { hasEnded } from '#/execution/effects/order-steps.ts'
import { orderIssues, orderStatus, receivedIssues } from './order-state.ts'

const { request, reading } = orderInput()
const ask = request.ask!

describe('order-state', () => {
  test('only an order that can take nothing more has ended', () => {
    const ended = (
      ['pending', 'placed', 'on_hold', 'complete', 'cancelled', 'lost'] as const
    ).filter((status) => hasEnded({ status }))
    assert.deepEqual(ended, ['cancelled', 'lost'])
  })

  test('a new order is planned as new, and any other as InvenTree has it', () => {
    assert.strictEqual(orderStatus(reading), 'new')
    const placed = { ...reading, current: held([], { status: 'placed' }) }
    assert.strictEqual(orderStatus(placed), 'placed')
  })

  test('the date of an order found by its tag matters only when one was asked for', () => {
    const found = { ...reading, current: held([], { date: '2026-01-02' }, true) }
    assert.deepEqual(
      orderIssues(ask, found).map(({ code }) => code),
      ['order_differs'],
    )
    const undated = { ...ask, spec: { ...ask.spec, date: null } }
    assert.isEmpty(orderIssues(undated, found))
  })

  test('a refusal names the order it is about', () => {
    const current = held([], { status: 'cancelled' })
    const [issue] = orderIssues(ask, { ...reading, current })
    assert.deepEqual(issue!.existing_order, { pk: '12', label: 'PO-0012' })
  })

  test('a received line is found on any of the batch’s orders, for the lots asked about', () => {
    const line = heldLine(1, { received: '1' })
    const others = [{ order: heldOrder({ pk: '9', reference: 'PO-0009' }), lines: [line] }]
    const issues = receivedIssues([requestedLot(1), requestedLot(2)], { ...reading, others })
    assert.deepEqual(
      issues.map(({ code, lot_id: lot, existing_order: order }) => [code, lot, order?.pk]),
      [['order_line_received', requestedLot(1).lotId, '9']],
    )
  })
})
