import { assert, describe, test } from 'vitest'
import { exactProduct, exactQuotient, sameDecimal } from './exact-decimals.ts'

describe('exact-decimals', () => {
  test('divides only where the result ends within the places given', () => {
    assert.strictEqual(exactQuotient('100', '50', 5), '2')
    assert.strictEqual(exactQuotient('2.5', '10', 5), '0.25')
    assert.strictEqual(exactQuotient('1', '0.1', 5), '10')
    assert.strictEqual(exactQuotient('7', '1.0000000000', 5), '7')
    assert.strictEqual(exactQuotient('1', '100000', 5), '0.00001')
    assert.isNull(exactQuotient('1', '1000000', 5))
    assert.isNull(exactQuotient('100', '30', 5))
    assert.isNull(exactQuotient('1.123456', '1', 5))
    assert.isNull(exactQuotient('1', '0', 5))
  })

  test('multiplies only where the result fits the places given', () => {
    assert.strictEqual(exactProduct('0.02', '50', 6), '1')
    assert.strictEqual(exactProduct('0', '50', 6), '0')
    assert.strictEqual(exactProduct('0.000001', '10', 6), '0.00001')
    assert.isNull(exactProduct('0.000001', '0.5', 6))
    // Past what a double holds exactly.
    assert.strictEqual(exactProduct('9007199254740993', '1', 6), '9007199254740993')
  })

  test('compares amounts, not how they are written', () => {
    assert.isTrue(sameDecimal('1.50', '1.5'))
    assert.isTrue(sameDecimal('0.0', '0'))
    assert.isFalse(sameDecimal('1.5', '1.05'))
    assert.throws(() => sameDecimal('1e3', '1000'), 'decimal_invalid')
  })
})
