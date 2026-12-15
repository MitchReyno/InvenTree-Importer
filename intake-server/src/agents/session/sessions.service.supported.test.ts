import { useSystemClock } from '#test/support/clocks.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionsSupported } from '#/agents/session/sessions.service.ts'
import { mediaProfileId } from '#/processing/model.ts'
import { isSessionProfile } from '#/processing/sessions/session-policy.ts'
import { describe } from 'node:test'

useSystemClock()

describe('agent-sessions-supported', () => {
  test('the session list says whether the configured profile runs agent sessions', () => {
    assert.equal(sessionsSupported({ profileId: mediaProfileId } as never), false)
    assert.equal(sessionsSupported({} as never), isSessionProfile(mediaProfileId))
    assert.equal(sessionsSupported({ profileId: 'synthetic-session/1' } as never), true)
    assert.equal(sessionsSupported({ profileId: 'native-agent/2' } as never), true)
    assert.equal(sessionsSupported({ profileId: 'shared-vm-agent/1' } as never), true)
  })
})
