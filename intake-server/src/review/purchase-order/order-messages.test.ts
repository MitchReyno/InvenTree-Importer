import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { chosenPartGone, lineName, listed, message, unclearSupplierPart } from './order-messages.ts'

const LOT = testId('1', 1)

describe('order-messages', () => {
  test('a list names two and counts the rest', () => {
    assert.strictEqual(listed(['A']), '“A”')
    assert.strictEqual(listed(['A', 'B']), '“A” and “B”')
    assert.strictEqual(listed(['A', 'B', 'C', 'D']), '“A”, “B” and 2 more')
  })

  test('a line is named as InvenTree shows it, whatever became of its supplier part', () => {
    assert.strictEqual(lineName({ sku: 'M-144', quantity: '2.5' }), '2.5 × M-144')
    assert.include(lineName({ sku: null, quantity: '1' }), 'a deleted part number')
    assert.include(lineName({ sku: 'NO-SKU-1A2B3C4D', quantity: '1' }), '1A2B3C4D (Placeholder)')
  })

  test('a message is cut to what an issue holds', () => {
    assert.strictEqual(message('short'), 'short')
    assert.isAtMost([...message('é'.repeat(300))].length, 256)
  })

  test('an unclear lot says its own number, or that it has none', () => {
    const said = (numbers: string[]) =>
      unclearSupplierPart(LOT, numbers, ['M-1', 'M-2'], 'Mouser').message
    assert.include(
      said(['M-9']),
      'This lot’s part number is “M-9”, and its Part has “M-1” and “M-2”',
    )
    assert.include(said([]), 'This lot has no part number, and its Part has “M-1” and “M-2”')
  })

  test('a choice that is gone says which it was, and what to do', () => {
    const said = (chosen: { pk: string } | { number: string }) =>
      chosenPartGone(LOT, chosen, 'Mouser')
    assert.strictEqual(said({ pk: '1' }).code, 'order_supplier_part_unclear')
    assert.include(said({ pk: '1' }).message, 'is no longer on its Part in InvenTree. Choose again')
    assert.include(said({ number: 'M-1' }).message, 'Its Part has no “M-1” from “Mouser”')
    assert.include(
      said({ number: 'M-1' }).message,
      'with the lot that adds it, or after that one is added',
    )
  })
})
