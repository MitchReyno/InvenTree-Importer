import { assert, describe, test } from 'vitest'
import { safeGuestOutput } from './guest-credential-output.ts'

const KEY = 'sk-synthetic-0123456789abcdef'

describe('guest-credential-output', () => {
  test('ordinary output is safe, and a value with no JSON is not', () => {
    assert.isTrue(safeGuestOutput({ id: 'gpt-6', names: ['a', 'b'], count: 2 }, KEY))
    assert.isTrue(safeGuestOutput({ path: 'C:\\temp\\new' }, KEY))
    assert.isFalse(safeGuestOutput(undefined, KEY))
  })

  test('the key is found whole, inside text and as a property name', () => {
    for (const value of [KEY, { deep: [{ text: `Bearer ${KEY}.` }] }, { [KEY]: 1 }]) {
      assert.isFalse(safeGuestOutput(value, KEY))
    }
  })

  test('the key is found under nested quoting', () => {
    // Every fourth character is escaped, so no readable piece of the key is left.
    const escaped = KEY.replace(
      /(.{3})(.)/g,
      (_, plain, next) => `${plain}\\u${next.charCodeAt(0).toString(16).padStart(4, '0')}`,
    )

    assert.isFalse(safeGuestOutput({ text: escaped }, KEY))
    assert.isFalse(safeGuestOutput({ text: JSON.stringify({ text: escaped }) }, KEY))
  })

  test('the key is found when it is split across values', () => {
    // Pieces too short to be recognised one at a time.
    const pieces = KEY.match(/.{1,4}/g)!
    const rows = pieces.map((name, id) => ({ id: `model-${id}`, name }))

    assert.isFalse(safeGuestOutput(pieces, KEY))
    assert.isFalse(safeGuestOutput(rows, KEY))
    // With another value between each two, only joining the matching ones shows it.
    assert.isFalse(
      safeGuestOutput(
        pieces.flatMap((piece) => [piece, 'other']),
        KEY,
      ),
    )
    assert.isTrue(safeGuestOutput([pieces[0], 'other'], KEY))
  })
})
