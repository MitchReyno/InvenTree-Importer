import { assert, describe, test } from 'vitest'
import { mayReplace, sameSaved } from './replaced-value.ts'

describe('a value saved over another', () => {
  test('compares what the values hold, whatever the order of their fields', () => {
    assert.isTrue(sameSaved({ a: '1', b: [null] }, { b: [null], a: '1' }))
    assert.isFalse(sameSaved(['a', 'b'], ['b', 'a']))
  })

  test('takes the same thing written differently for another value, never for no change', () => {
    const pairs = [
      ['Bag', 'Bag '],
      ['1', '1.0'],
      ['', null],
    ]
    for (const [saved, written] of pairs) {
      assert.isFalse(sameSaved(saved, written))
      assert.isFalse(mayReplace(saved, { base: 'Old', value: written }))
    }
  })

  test('may be saved over what it replaces or already is, and nothing else', () => {
    const edit = { base: 'Old', value: 'Mine' }
    assert.deepEqual(
      ['Old', 'Mine', 'Theirs'].map((saved) => mayReplace(saved, edit)),
      [true, true, false],
    )
  })

  test('uses the caller’s own comparison', () => {
    const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase()
    assert.isTrue(mayReplace('OLD', { base: 'old', value: 'mine' }, same))
  })
})
