import { expect, test } from 'vitest'
import { askedBeforeIdentity, closureWords } from './question-closure'

const at = '2026-12-30T00:00:00.000Z'

test.each([
  ['answered_by_change', null, 'Closed by the agent because a change answered it.'],
  [
    'invalid',
    'It is an NPN part.',
    'Closed by the agent because it no longer applies: It is an NPN part.',
  ],
  ['redundant', null, 'Closed by the agent because it is no longer needed.'],
] as const)('%s with note %o', (reason, note, words) => {
  expect(closureWords({ reason, note, closed_at: at })).toBe(words)
})

test.each([
  ['3', '4', true],
  ['9', '10', true],
  ['4', '4', false],
  [undefined, '4', false],
  ['3', undefined, false],
])('asked under %s with the lot now at %s: %s', (asked, now, before) => {
  expect(askedBeforeIdentity({ identity_revision: asked }, now)).toBe(before)
})
