import { assert, describe, test } from 'vitest'
import {
  isSessionProfile,
  sessionProfiles,
  vmAgentProfile,
  webAccess,
  hostAgentProfile,
} from '#/processing/sessions/session-policy.ts'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { turnPolicy } from '#/agents/shared-vm/turns/turn-policy.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { catalogRoute } from '#/agents/model-catalog/readers.ts'

describe('session-policy', () => {
  test('only the VM profile runs in a guest and reaches the web', () => {
    const profiles = Object.keys(sessionProfiles)

    assert.deepEqual(profiles.filter(vmAgentProfile), ['shared-vm-agent/4'])
    assert.deepEqual(
      [...profiles, undefined].filter((profile) => webAccess(profile) === 'available'),
      ['shared-vm-agent/4'],
    )
  })

  test('a profile is one of those listed, not a name every object has', () => {
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      assert.isTrue(isSessionProfile(profile), profile)
    }
    for (const name of ['native-agent/2', 'shared-vm-agent/1', 'toString', '__proto__', '']) {
      assert.isFalse(isSessionProfile(name), name)
    }
  })

  describe('what each stage profile may do', () => {
    test('only shared-vm-agent/4 has web access: readiness, the egress policy and protected hosts', () => {
      assert.strictEqual(webAccess('shared-vm-agent/4'), 'available')
      assert.strictEqual(webAccess('native-agent/3'), 'unavailable')
      assert.strictEqual(webAccess('synthetic-session/1'), 'unavailable')

      const hosts = ['inventory.example.com']
      const sealed = (publicPages: boolean) =>
        ({
          profile_id: 'shared-vm-agent/4',
          agent: { provider: 'claude', authentication: 'subscription' },
          web: { public_pages: publicPages, prefer_datasheets: true },
        }) as ProcessingInputV7Dto
      assert.strictEqual(turnPolicy(sealed(true), hosts).public_pages, true)
      assert.strictEqual(turnPolicy(sealed(false), hosts).public_pages, false)

      const env = { INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com' }
      assert.deepEqual(bridgeProtectedHosts(env, 'shared-vm-agent/4'), ['inventory.example.com'])
      // A `/4` bridge refuses to start without the origins it must protect.
      assert.throws(() => bridgeProtectedHosts({}, 'shared-vm-agent/4'))
    })

    test('the host profile, and only it, runs provider sessions on the host', () => {
      for (const profile of Object.keys(sessionProfiles)) {
        const host = profile === 'native-agent/3'
        assert.strictEqual(hostAgentProfile(profile), host, profile)
        assert.strictEqual(catalogRoute(profile) === 'host', host, profile)
      }
      assert.isFalse(hostAgentProfile('native-agent/2'))
      assert.isFalse(hostAgentProfile(undefined))
    })
  })
})
