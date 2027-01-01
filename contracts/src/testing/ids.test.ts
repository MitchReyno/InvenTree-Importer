import { assert, describe, test } from 'vitest'
import { TEST_IDS, testId } from './ids.ts'

describe('ids', () => {
  test('a family’s IDs sort as their numbers do', () => {
    const ids = [0, 9, 10, 255, 2 ** 48 - 1].map((n) => testId('e', n))

    assert.deepEqual([...ids].sort(), ids)
    assert.strictEqual(ids[2], 'e0000000-0000-4000-8000-00000000000a')
  })

  test('a family is one hexadecimal digit, and a number whole and within twelve', () => {
    for (const [family, n] of [
      ['g', 1],
      ['ee', 1],
      ['', 1],
      ['e', -1],
      ['e', 1.5],
      ['e', 2 ** 48],
    ] as const) {
      assert.throws(() => testId(family, n), 'test_id_invalid', `${family} ${n}`)
    }
  })

  test('the named IDs are all different', () => {
    const ids = Object.values(TEST_IDS)

    assert.lengthOf(new Set(ids), ids.length)
  })
})
