import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  jsonStringBytes,
  storedPrefixEnd,
  storedSuffixStart,
  storedTextBytes,
} from '@invimport/contracts'
import { describe } from 'node:test'

describe('raw-output-serialize', () => {
  /** A seeded generator, so a failure names the input that caused it. */
  function seeded(seed: number) {
    let state = seed
    return () => {
      state = (state * 1103515245 + 12345) & 0x7fffffff
      return state
    }
  }

  /** Characters JSON escapes in each of its ways, and ones it writes as UTF-8. */
  const PICKS = [
    '"',
    '\\',
    '\n',
    '\t',
    '\b',
    '\f',
    '\r',
    '\u0001',
    '\u001f',
    'a',
    'é',
    '€',
    '😀',
    '\ud800',
    '\udc00',
    ' ',
  ]

  test('the escaped size is counted exactly as JSON.stringify writes it, without building it', () => {
    const next = seeded(533)
    for (let round = 0; round < 500; round += 1) {
      let text = ''
      const length = next() % 40
      for (let index = 0; index < length; index += 1) {
        text += PICKS[next() % PICKS.length]
      }
      assert.equal(
        jsonStringBytes(text),
        Buffer.byteLength(JSON.stringify(text), 'utf8'),
        `round ${round}: ${JSON.stringify(text)}`,
      )
    }
  })

  test('a stored-size cut keeps the longest start or end that fits, never half a pair', () => {
    const next = seeded(719)
    const stored = (text: string) => Buffer.byteLength(JSON.stringify(text), 'utf8') - 2
    for (let round = 0; round < 500; round += 1) {
      let text = ''
      const length = next() % 40
      for (let index = 0; index < length; index += 1) {
        text += PICKS[next() % PICKS.length]
      }
      const budget = next() % 60
      const label = `round ${round}: ${JSON.stringify(text)} in ${budget}`
      assert.equal(storedTextBytes(text), stored(text), label)
      const end = storedPrefixEnd(text, budget)
      const start = storedSuffixStart(text, budget)
      assert.ok(stored(text.slice(0, end)) <= budget, label)
      assert.ok(stored(text.slice(start)) <= budget, label)
      // The next character, whole, would not fit.
      const pairAt = (index: number) =>
        index >= 0 && /[\ud800-\udbff][\udc00-\udfff]/.test(text.slice(index, index + 2))
      if (end < text.length) {
        assert.ok(stored(text.slice(0, end + (pairAt(end) ? 2 : 1))) > budget, label)
      }
      if (start > 0) {
        assert.ok(stored(text.slice(start - (pairAt(start - 2) ? 2 : 1))) > budget, label)
      }
      assert.ok(!pairAt(end - 1) && !pairAt(start - 1), label)
    }
  })
})
