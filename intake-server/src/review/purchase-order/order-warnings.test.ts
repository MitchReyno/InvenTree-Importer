import { assert, describe, test } from 'vitest'
import { held, heldLine, orderInput, otherLot } from '#test/support/order-round.ts'
import { linesLeft, orderWarnings } from './order-warnings.ts'

const codes = (warnings: { code: string }[]) => warnings.map(({ code }) => code)

describe('order-warnings', () => {
  test('lines nothing here receives are left, with the lot that won’t come back for one', () => {
    const lines = [heldLine(3), heldLine(4), heldLine(5, { received: '2.5' })]
    const input = orderInput({
      reading: { current: held(lines) },
      otherLots: [otherLot(3, 'gone'), otherLot(4)],
    })
    assert.deepEqual(
      linesLeft(input, []).map(({ line, strandedLot }) => [line.pk, strandedLot?.label]),
      [
        ['83', 'Lot 3'],
        ['84', undefined],
      ],
    )
  })

  test('a complete order has none left, since nothing more is received on it', () => {
    const current = held([heldLine(3)], { status: 'complete' })
    assert.isEmpty(linesLeft(orderInput({ reading: { current } }), []))
  })

  test('a number and date are warned of only while they can still be set', () => {
    const spec = { supplier: { pk: '72' }, number: null, date: null }
    const none = { left: [], closesItself: false }
    const first = orderInput({ ask: { spec } })
    assert.deepEqual(codes(orderWarnings(first.request.ask!, first, none)), [
      'order_no_number',
      'order_dated_today',
    ])
    const later = orderInput({ ask: { spec }, reading: { current: held() } })
    assert.isEmpty(orderWarnings(later.request.ask!, later, none))
  })

  test('an order that will close by itself names the lots that miss it', () => {
    const input = orderInput({
      reading: { current: held() },
      otherLots: [otherLot(3), otherLot(4, 'added')],
    })
    const [warning] = orderWarnings(input.request.ask!, input, { left: [], closesItself: true })
    assert.include(warning!.message, '“Lot 3” can’t have lines on it')
  })
})
