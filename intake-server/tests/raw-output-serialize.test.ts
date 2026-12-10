import { test } from 'node:test'
import assert from 'node:assert/strict'
import { jsonStringBytes } from '#/agents/raw-output-storage.ts'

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
