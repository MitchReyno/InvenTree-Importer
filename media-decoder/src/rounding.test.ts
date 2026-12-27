import { assert, describe, test } from 'vitest'
import { roundHalfEven } from './rounding.ts'

describe('rounding', () => {
  test('a half goes to the even neighbour, and anything else to the nearest', () => {
    assert.deepEqual([0.5, 1.5, 2.5, 3.5, -0.5, -1.5].map(roundHalfEven), [0, 2, 2, 4, 0, -2])
    assert.deepEqual([2.49, 2.51, 3, -2.51].map(roundHalfEven), [2, 3, 3, -3])
  })
})
