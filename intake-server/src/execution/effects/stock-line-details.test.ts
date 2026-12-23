import { assert, describe, test } from 'vitest'
import { checkStockLineDetails, storedStockText } from './stock-line-details.ts'

const FULL = {
  batch: '9402',
  packaging: 'Reel, factory-sealed',
  status: '50',
  notes: 'Quantity is approximate.\n\n### This stock\n\n- Bent lead',
  purchase_price: '0.25',
  purchase_price_currency: 'AUD',
}

const refused = (details: unknown, tags: unknown = []) =>
  assert.throws(() => checkStockLineDetails(details, tags), /unsupported/, JSON.stringify(details))

describe('stock-line-details', () => {
  test('accepts every detail, none, and up to 32 tags', () => {
    checkStockLineDetails(FULL, ['NOS', 'nsn:5961-00-123-4567'])
    checkStockLineDetails({}, [])
    checkStockLineDetails(
      { purchase_price: '0', purchase_price_currency: 'USD' },
      Array.from({ length: 32 }, (_, index) => `tag ${index}`),
    )
  })

  test('accepts text at its limit and refuses one character more', () => {
    checkStockLineDetails({ batch: '😀'.repeat(100), packaging: 'x'.repeat(50) }, [])
    checkStockLineDetails({ notes: 'x'.repeat(8192 + 26) }, [])
    refused({ batch: 'x'.repeat(101) })
    refused({ packaging: 'x'.repeat(51) })
    refused({ notes: 'x'.repeat(8192 + 27) })
  })

  test('refuses text InvenTree would store differently', () => {
    for (const batch of ['', ' 9402', '94\n02', '94\t02', '94\u200e02', null, 9402]) {
      refused({ batch })
    }
    refused({ notes: 'one\ttwo' })
    refused({ notes: 'one\r\ntwo' })
  })

  test('refuses a status that is no condition, and one held as a number', () => {
    for (const status of ['60', '0', '', 10, null]) {
      refused({ status })
    }
  })

  test('refuses a price without its currency, a currency alone and one InvenTree would round', () => {
    refused({ purchase_price: '1' })
    refused({ purchase_price_currency: 'AUD' })
    for (const amount of ['1.50', '1.0000001', '01', '-1', '1e3', '12345678901234', 1, null]) {
      refused({ purchase_price: amount, purchase_price_currency: 'AUD' })
    }
    for (const currency of ['aud', 'AUDX', null]) {
      refused({ purchase_price: '1', purchase_price_currency: currency })
    }
  })

  test('refuses unknown fields, wrong shapes and tags that repeat or pass the limit', () => {
    for (const details of [{ colour: 'red' }, null, [], 'text']) {
      assert.throws(() => checkStockLineDetails(details, []))
    }
    refused({}, null)
    refused({}, [1])
    refused({}, ['NOS', 'nos'])
    refused({}, ['a\nb'])
    refused(
      {},
      Array.from({ length: 33 }, (_, index) => `tag ${index}`),
    )
  })

  test('cleans text as InvenTree does, keeping line breaks only in notes', () => {
    assert.strictEqual(storedStockText('  94\n0\u20022\u200e '), '940\u20022')
    assert.strictEqual(storedStockText('a\tb'), 'a b')
    assert.strictEqual(storedStockText(' one\r\n\ttwo\u0000 \n', true), 'one\n    two')
  })
})
