import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { contributionBarcode, id, pk } from './plan.ts'

describe('plan', () => {
  test('a contribution’s barcode names its source and itself', () => {
    const [source, contribution] = [testId('b', 1), testId('f', 1)]

    assert.strictEqual(contributionBarcode(source, contribution), `bi1:${source}:${contribution}`)
    assert.throws(() => contributionBarcode('29', contribution), 'invalid_executor_id')
    assert.throws(() => contributionBarcode(source, ''), 'invalid_executor_id')
  })

  test('an ID is a UUID, and a PK a positive whole number InvenTree can hold', () => {
    id(testId('a', 1))
    for (const value of ['29', '', null, testId('a', 1).toUpperCase()]) {
      assert.throws(() => id(value), 'invalid_executor_id', undefined, String(value))
    }
    pk('1')
    pk('9223372036854775807')
    for (const value of ['0', '-1', '01', '1.0', '9223372036854775808', 29, null]) {
      assert.throws(() => pk(value), 'invalid_stock_pk', undefined, String(value))
    }
  })
})
