import { Kind, Type } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import { unicodeText } from './unicode-text.ts'

describe('unicode-text', () => {
  test('counts characters, where a plain string counts UTF-16 units', () => {
    const text = unicodeText(1, 2)

    assert.isTrue(Value.Check(text, '😀😀'))
    assert.isFalse(Value.Check(Type.String({ maxLength: 2 }), '😀😀'))
    assert.isTrue(Value.Check(text, 'a'))
    assert.isFalse(Value.Check(text, '😀😀😀'))
    assert.isFalse(Value.Check(text, ''))
    assert.isTrue(Value.Check(unicodeText(0, 2), ''))
    assert.isFalse(Value.Check(unicodeText(0, 2), 12))
  })

  test('is published as an ordinary JSON Schema string', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(unicodeText(1, 2))), {
      type: 'string',
      minLength: 1,
      maxLength: 2,
    })
  })

  test('takes nothing when its limits make no sense', () => {
    const kind = unicodeText(1, 2)[Kind]
    const limits = (values: object) => Type.Unsafe<string>({ [Kind]: kind, ...values })

    assert.isTrue(Value.Check(limits({ minLength: 0, maxLength: 1 }), 'a'))
    for (const values of [
      {},
      { minLength: 0 },
      { maxLength: 1 },
      { minLength: 2, maxLength: 1 },
      { minLength: -1, maxLength: 1 },
      { minLength: 0.5, maxLength: 1 },
      { minLength: 0, maxLength: 1.5 },
      { minLength: '0', maxLength: 1 },
      { minLength: 0, maxLength: '1' },
    ]) {
      assert.isFalse(Value.Check(limits(values), 'a'), JSON.stringify(values))
    }
  })
})
