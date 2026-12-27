import { assert, describe, test } from 'vitest'
import { transitionHint } from './session-transition.service.ts'

describe('session-transition', () => {
  for (const [requested, settled, hint] of [
    ['running', 'running', 'processing_changed'],
    ['queued', 'queued', 'processing_changed'],
    // Its attempt was already cancelled or replaced, so only the session moved.
    ['finished', 'cancelled', 'session_changed'],
    // The cancellation itself moves the attempt.
    ['cancelled', 'cancelled', 'processing_changed'],
  ] as const) {
    test(`a session asked for ${requested} that became ${settled} publishes ${hint}`, () => {
      assert.strictEqual(transitionHint(requested, settled), hint)
    })
  }
})
