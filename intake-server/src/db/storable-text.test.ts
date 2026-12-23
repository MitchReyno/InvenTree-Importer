import { assert, describe, test } from 'vitest'
import { storableText } from './storable-text.ts'

describe('storable-text', () => {
  test('ordinary, empty and paired-surrogate text is storable', () => {
    for (const text of ['', 'NE555 timer', 'Ω µ 日本', '\t\n\u0001', '😀']) {
      assert.isTrue(storableText(text), JSON.stringify(text))
    }
  })

  test('NUL and an unpaired surrogate at any position are not', () => {
    for (const text of ['\u0000', 'a\u0000b', '\ud83d', 'a\udc00', '\ude00\ud83d', '😀\ud83d']) {
      assert.isFalse(storableText(text), JSON.stringify(text))
    }
  })
})
