import { assert, describe, test } from 'vitest'
import { validCompanyPartNumber } from './company-part-number.ts'

describe('company-part-number', () => {
  test('a number is taken only as InvenTree would keep it, up to its limit', () => {
    assert.isTrue(validCompanyPartNumber('DQ27C256-15'))
    assert.isTrue(validCompanyPartNumber('Ω'.repeat(100)))
    for (const value of ['Ω'.repeat(101), '', ' A', 'A ', '<b>A</b>', null, 5]) {
      assert.isFalse(validCompanyPartNumber(value), String(value))
    }
  })
})
