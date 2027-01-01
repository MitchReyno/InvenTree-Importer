import { assert, describe, test } from 'vitest'
import { continued, sessionAttempt } from './session.ts'

describe('session', () => {
  test('an attempt is running unless a test says otherwise', () => {
    assert.deepInclude(sessionAttempt(), { number: 1, state: 'running', session_state: 'running' })
    assert.strictEqual(sessionAttempt({ number: 2 }).number, 2)
    assert.throws(() => sessionAttempt({ number: 0 }), /^SessionHistoryAttempt refuses .*\/number/)
  })

  test('its continuation is the one its own state gets', () => {
    const failed = sessionAttempt({ state: 'failed', session_state: 'failed' })

    assert.strictEqual(
      continued(sessionAttempt(), { current: true }).continuation?.action,
      'running',
    )
    assert.strictEqual(continued(failed, { current: true }).continuation?.action, 'fresh')
    assert.strictEqual(continued(failed, { current: false }).continuation?.action, 'replaced')
  })

  test('a view is checked before it is looked up', () => {
    assert.throws(
      () => continued(sessionAttempt(), { current: true, puased: true } as { current: boolean }),
      /^ContinuationView refuses/,
    )
    assert.throws(
      () => continued({ ...sessionAttempt(), number: 0 }, { current: true }),
      /^SessionHistoryAttempt refuses/,
    )
  })
})
