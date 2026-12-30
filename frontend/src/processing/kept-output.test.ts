import { expect, test } from 'vitest'
import { keptWords } from './kept-output'

test.each([
  [{ kept_under: '4' }, 'Kept for revision 4 of the lot’s identity. Nothing in it changed.'],
  [
    { kept_under: '4', patched_fields: ['cross_references', 'name'] },
    'Kept for revision 4 of the lot’s identity. Changed: cross references, name.',
  ],
  [{}, 'Kept for the lot’s identity at the time. Nothing in it changed.'],
])('%o reads as what it holds for and what changed', (kept, words) => {
  expect(keptWords(kept)).toBe(words)
})
