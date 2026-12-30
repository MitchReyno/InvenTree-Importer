import { assert, beforeEach, describe, test } from 'vitest'
import { manualClock, useClock } from '#test/support/clocks.ts'
import { id, supportedState } from '#test/support/effects-run-plan.ts'
import { isCheckable, orderRecovery, type OrderFacts } from './order-recovery.ts'

let time: ReturnType<typeof manualClock>
beforeEach((t) => {
  time = manualClock(0)
  useClock(t, time.clock)
})

const facts = (fields: Partial<OrderFacts> = {}): OrderFacts => ({
  sentAt: time.clock.wallNow(),
  resent: false,
  refused: false,
  unchangedBy: null,
  ...fields,
})
const unknown = (kind: string, fields: Partial<OrderFacts> = {}) =>
  supportedState({ kind, certainty: 'unknown', orderFacts: facts(fields) })
const offered = (state: ReturnType<typeof unknown>) => orderRecovery(state, [state])

const SENT_ONCE = { unchangedBy: 'check' }
const SENT_TWICE = { unchangedBy: 'check', resent: true }

describe('order-recovery', () => {
  test('a receive is looked for, sent once more, then ended after its wait', () => {
    assert.strictEqual(offered(unknown('create_stock')), 'verify_effect')
    assert.strictEqual(offered(unknown('create_stock', SENT_ONCE)), 'resend_receive')
    const again = unknown('create_stock', SENT_TWICE)
    time.advance(5 * 60_000 - 1)
    assert.strictEqual(offered(again), 'verify_effect')
    time.advance(1)
    assert.strictEqual(offered(again), 'settle_not_received')
  })

  test('an issue or completion is looked for, sent once more, then left', () => {
    for (const kind of ['issue_order', 'complete_order']) {
      assert.strictEqual(offered(unknown(kind)), 'verify_effect')
      assert.strictEqual(offered(unknown(kind, SENT_ONCE)), 'resend_order_action')
      assert.strictEqual(offered(unknown(kind, SENT_TWICE)), 'leave_order_as_is')
    }
  })

  test('nothing is sent again while something else is unknown', () => {
    const state = unknown('create_stock', SENT_ONCE)
    const other = supportedState({ operationKey: id(701), certainty: 'unknown' })
    assert.strictEqual(orderRecovery(state, [state, other]), 'verify_effect')
  })

  test('one that settled, named its item or is no step of an order has none', () => {
    const receive = unknown('create_stock', SENT_ONCE)
    for (const state of [
      { ...receive, certainty: 'confirmed' as const },
      { ...receive, conflict: 'order_line_received' as const },
      { ...receive, remotePks: ['7101'] },
      { ...receive, orderFacts: null },
      unknown('create_order_line', SENT_ONCE),
    ]) {
      assert.isNull(offered(state))
    }
  })

  test('a lost order, line or receive can be checked by the key it carries', () => {
    for (const kind of ['create_order', 'create_order_line', 'create_stock']) {
      assert.isTrue(isCheckable(unknown(kind)), kind)
    }
    const stock = { ...unknown('create_stock'), orderFacts: null }
    assert.isFalse(isCheckable(stock))
    assert.isTrue(isCheckable({ ...stock, remotePks: ['7101'] }))
    assert.isFalse(isCheckable({ ...unknown('create_order'), certainty: 'none' }))
  })
})
