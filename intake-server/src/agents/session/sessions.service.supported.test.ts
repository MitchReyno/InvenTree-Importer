import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { sessionsSupported } from '#/agents/session/sessions.service.ts'
import { mediaProfileId } from '#/processing/model.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'

useSystemClock()

describe('agent-sessions-supported', () => {
  test('the session list says whether the configured profile runs agent sessions', () => {
    assert.strictEqual(sessionsSupported({ profileId: mediaProfileId } as never), false)
    assert.strictEqual(sessionsSupported({} as never), isSessionProfile(mediaProfileId))
    assert.strictEqual(sessionsSupported({ profileId: 'synthetic-session/1' } as never), true)
    assert.strictEqual(sessionsSupported({ profileId: 'native-agent/2' } as never), true)
    assert.strictEqual(sessionsSupported({ profileId: 'shared-vm-agent/1' } as never), true)
  })
})
