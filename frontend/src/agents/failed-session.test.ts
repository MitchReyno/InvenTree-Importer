import { expect, test } from 'vitest'
import { attemptHeader } from '#/test/session-history'
import { attemptFailed } from './failed-session'

test.each([
  ['running', false],
  ['waiting_input', false],
  ['cancelled', false],
  ['failed', true],
  ['interrupted', true],
  ['resume_unavailable', true],
  ['waiting_for_login', true],
] as const)('a session that is %s has a failure to show: %s', (session_state, expected) => {
  expect(attemptFailed(attemptHeader({ session_state }))).toBe(expected)
})
