import { assert, test } from 'vitest'
import {
  continuationAdvice,
  continuationWaitWords,
  type SessionContinuationDto,
} from './session-continuation.ts'
import { sessionAttempt } from './testing/index.ts'

const settling: SessionContinuationDto = {
  action: 'queued',
  needs: [],
  waits_for: ['notices_settling'],
}

test('a session may wait for the notices of the operator’s changes to settle', () => {
  sessionAttempt({ continuation: settling })
  // The control: a wait the contract doesn't name is refused.
  assert.throws(() =>
    sessionAttempt({ continuation: { ...settling, waits_for: ['notices'] } as never }),
  )
})

test('its words say the session continues once the notices settle', () => {
  assert.strictEqual(
    continuationWaitWords(['notices_settling']),
    "the notices of the operator's recent changes settle",
  )
  assert.strictEqual(
    continuationAdvice(settling),
    "The queued session continues once the notices of the operator's recent changes settle.",
  )
})
