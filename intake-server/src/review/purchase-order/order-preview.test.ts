import { validate } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { held, heldLine, heldOrder, orderInput, requestedLot } from '#test/support/order-round.ts'
import { orderPreview, type RoundPlan } from './order-preview.ts'

const NOTHING: RoundPlan = {
  lots: [],
  warnings: [],
  left: [],
  finishes: { offered: false, chosen: false },
  closesItself: false,
}

function preview(input: ReturnType<typeof orderInput>, round: Partial<RoundPlan> = {}) {
  const shown = orderPreview(input.request.ask!, input, { ...NOTHING, ...round })
  validate('ManualOrderPlan', shown)
  return shown
}

describe('order-preview', () => {
  test('a lot from another supplier is shown off the order, which still names InvenTree’s', () => {
    const lots = [requestedLot(2, { onOrder: false })]
    const shown = preview(orderInput({ lots, reading: { current: held() } }))
    assert.deepEqual(shown.lots, [{ lot_id: lots[0]!.lotId, added: 'off_order', line: null }])
    assert.deepEqual(shown.existing, { pk: '12', label: 'PO-0012' })
    assert.deepEqual(
      shown.warnings.map(({ code }) => code),
      ['order_other_supplier'],
    )
    // With no lot on the order it isn't read as this round's, only as one the batch made.
    const others = [
      { order: heldOrder(), lines: [] },
      { order: heldOrder({ pk: '9' }), lines: [] },
    ]
    const input = orderInput({ lots, reading: { others }, ask: { prior: null } })
    input.request.made = [{ draftId: input.request.ask!.draftId, pk: '9' }]
    assert.strictEqual(preview(input).existing!.pk, '9')
  })

  test('more lines than the page lists are cut, each named as InvenTree shows it', () => {
    const left = Array.from({ length: 101 }, (_, n) => ({
      line: heldLine(1, { pk: String(n + 1), reference: '' }),
      strandedLot: null,
    }))
    const { outstanding } = preview(orderInput(), { left }).finishes
    assert.lengthOf(outstanding, 100)
    assert.strictEqual(outstanding[0], '2.5 × SKU-9')
  })
})
