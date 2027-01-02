import { assert, test, describe } from 'vitest'
import { SETTLEMENT_FENCE_RETRY_MS } from '#/agents/session/session-runner.service.ts'
import { SUPERVISOR_FENCE_WAIT_MS } from '#/agents/supervisor-fence.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'

useSystemClock()

describe('supervisor-fence', () => {
  test('a refused settlement outlasts a replacement that waits its whole barrier and then refuses', () => {
    // The replacement's refusal on a `host` slot is immediate once its barrier ends.
    assert.ok(SUPERVISOR_FENCE_WAIT_MS < SETTLEMENT_FENCE_RETRY_MS)
  })
})
