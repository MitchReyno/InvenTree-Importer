import { assert, describe, test } from 'vitest'
import type { EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import { heldLine, heldOrder, lineKey } from '#test/support/order-round.ts'
import { isOutstanding, lineAmounts, earlierLineDifference, receivedLine } from './order-lines.ts'

const PART = { target: { pk: '5001' }, sku: 'SKU-9', pack: '1', packaging: null }

const operation = (quantity: string, amount?: string) =>
  ({
    quantity,
    details: amount ? { purchase_price: amount, purchase_price_currency: 'AUD' } : {},
  }) as EffectsStockOperation

describe('order-lines', () => {
  test('a line is in packs, at the price of one', () => {
    assert.deepEqual(lineAmounts(operation('100', '0.02'), '50'), {
      quantity: '2',
      packSize: '50',
      price: '1',
      currency: 'AUD',
    })
    assert.strictEqual(lineAmounts(operation('2.5'), '1')?.price, null)
  })

  test('an amount InvenTree would round has no line', () => {
    assert.isNull(lineAmounts(operation('100'), '30'))
    // Six decimals of a pack's price, times half a piece, need seven.
    assert.isNull(lineAmounts(operation('100', '0.000001'), '0.5'))
    assert.isNull(lineAmounts(operation('0.00001'), '100'))
  })

  test('a line is compared by its amounts, however InvenTree writes them', () => {
    const planned = { quantity: '2.5', packSize: '1', price: '0.25', currency: 'AUD' }
    const equal = { quantity: '2.50000', price: '0.250000', currency: 'AUD' }
    assert.isNull(earlierLineDifference(heldLine(2, equal), planned, PART))
    const changed = (fields: Parameters<typeof heldLine>[1]) =>
      earlierLineDifference(heldLine(2, { ...equal, ...fields }), planned, PART)
    assert.strictEqual(changed({ quantity: '3' }), 'quantity')
    assert.strictEqual(changed({ price: '0.26' }), 'price')
    assert.strictEqual(changed({ currency: 'USD' }), 'price')
    assert.strictEqual(changed({ price: null, currency: null }), 'price')
    assert.strictEqual(changed({ supplierPart: '5002' }), 'supplier part')
    // InvenTree empties it when the supplier part is deleted.
    assert.strictEqual(changed({ supplierPart: null }), 'supplier part')
  })

  test('a line with anything received is found by any of the lot’s keys, in any order', () => {
    const orders = [
      { order: heldOrder(), lines: [heldLine(1), heldLine(2)] },
      { order: heldOrder({ pk: '11' }), lines: [heldLine(3, { received: '0.5' })] },
    ]
    assert.isNull(receivedLine(orders, [lineKey(1), lineKey(2)]))
    assert.strictEqual(receivedLine(orders, [lineKey(1), lineKey(3)])?.order.pk, '11')
  })

  test('a line is outstanding until all of it was received', () => {
    assert.isTrue(isOutstanding(heldLine(1, { received: '2.4' })))
    assert.isFalse(isOutstanding(heldLine(1, { received: '2.50000' })))
    assert.isFalse(isOutstanding(heldLine(1, { received: '3' })))
  })
})
