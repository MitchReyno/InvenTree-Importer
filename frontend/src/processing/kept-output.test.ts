import { expect, test } from 'vitest'
import { keptWords } from './kept-output'

test.each([
  [
    { kept_under: '4' },
    'after the lot’s identity changed (identity revision 4). Nothing in it changed.',
  ],
  [
    { kept_under: '4', patched_fields: ['cross_references', 'name'] },
    'after the lot’s identity changed (identity revision 4). Changed: cross references, name.',
  ],
  [{}, 'after the lot’s identity changed. Nothing in it changed.'],
])('%o reads as what changed and why', (kept, words) => {
  expect(keptWords(kept)).toBe(words)
})
