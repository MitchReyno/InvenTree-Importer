import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { logicalEffectKey, planRecord } from './effects-keys.ts'

const SUBJECT = testId('a', 1)

describe('effects-keys', () => {
  test('a key is one stable UUID for a subject, kind and discriminator', () => {
    // Worked out by hand from the hash: a key that moved would make an applied effect look new.
    assert.strictEqual(
      logicalEffectKey(SUBJECT, 'create_part'),
      'bee77216-04fa-4ff3-8f29-1c1c8a494c70',
    )
    const keys = [
      logicalEffectKey(SUBJECT, 'create_part'),
      logicalEffectKey(testId('a', 2), 'create_part'),
      logicalEffectKey(SUBJECT, 'part_image'),
      logicalEffectKey(SUBJECT, 'create_part', '1'),
    ]
    assert.strictEqual(new Set(keys).size, keys.length)
  })

  test('a plan object must have exactly the keys named', () => {
    const value = { b: 1, a: 2 }

    assert.strictEqual(planRecord(value, ['a', 'b']), value)
    for (const other of [{ a: 1 }, { a: 1, b: 2, c: 3 }, ['a', 'b'], null, 'ab']) {
      assert.throws(() => planRecord(other, ['a', 'b']), 'invalid_effects_plan')
    }
  })
})
