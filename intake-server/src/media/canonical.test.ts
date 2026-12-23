import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { canonicalMedia } from './canonical.ts'

describe('canonical', () => {
  test('keys are sorted at every depth, arrays keep their order, and integers are plain', () => {
    assert.strictEqual(
      canonicalMedia({ b: [{ y: -2, x: 1 }, 'é'], a: null, c: true }),
      '{"a":null,"b":[{"x":1,"y":-2},"é"],"c":true}',
    )
  })

  test('a value with no number has the same bytes as any other record', () => {
    const value = { b: ['1', null], a: { d: false, c: 'x' } }

    assert.strictEqual(canonicalMedia(value), canonical(value))
  })

  test('a number that is not a safe integer, or a value JSON would drop, is refused', () => {
    for (const value of [1.5, 2 ** 53, Number.NaN, { a: undefined }, new Date(0), 1n]) {
      assert.throws(() => canonicalMedia(value))
    }
  })
})
