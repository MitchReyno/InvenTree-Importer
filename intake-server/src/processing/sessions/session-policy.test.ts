import { assert, describe, test } from 'vitest'
import {
  hostStageInput,
  isSessionProfile,
  selectableProfile,
  sessionProfiles,
  vmAgentProfile,
  webAccess,
  hostAgentProfile,
} from '#/processing/sessions/session-policy.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import type { SessionInputDto } from '@invimport/contracts'
import { stageOnlyProfile } from '#/processing/stage-policy.service.ts'
import { turnPolicy } from '#/agents/shared-vm/turns/turn-policy.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { catalogRoute } from '#/agents/model-catalog/readers.ts'

useSystemClock()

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
    assert.isTrue(isSessionProfile('native-agent/2'))
    for (const name of ['shared-vm-agent/9', 'toString', '__proto__', '']) {
      assert.isFalse(isSessionProfile(name), name)
    }
  })

  test('a retired profile still names stored sessions, but nothing can start on it', () => {
    for (const profile of ['native-agent/2', 'shared-vm-agent/1']) {
      assert.isTrue(isSessionProfile(profile), profile)
      assert.isFalse(selectableProfile(profile), profile)
    }
    for (const profile of ['synthetic-session/1', 'native-agent/3', 'shared-vm-agent/4']) {
      assert.isTrue(selectableProfile(profile), profile)
    }
    assert.isFalse(selectableProfile('toString'))
  })

  for (const [profile_id, schema_version, host] of [
    ['native-agent/3', 'bench-intake-input/7', true],
    ['native-agent/2', 'bench-intake-input/6', false],
    ['shared-vm-agent/4', 'bench-intake-input/7', false],
    ['synthetic-session/1', 'bench-intake-input/7', false],
  ] as const) {
    test(`${profile_id} on ${schema_version} is ${host ? '' : 'not '}a host stage session`, () => {
      assert.strictEqual(hostStageInput({ profile_id, schema_version }), host)
    })
  }

  describe('what each stage profile may do', () => {
    test('only shared-vm-agent/4 has web access: readiness, the egress policy and protected hosts', () => {
      assert.strictEqual(webAccess('shared-vm-agent/4'), 'available')
      assert.strictEqual(webAccess('shared-vm-agent/1'), 'unavailable')
      assert.strictEqual(webAccess('native-agent/3'), 'unavailable')
      assert.strictEqual(webAccess('synthetic-session/1'), 'unavailable')

      const hosts = ['inventory.example.com']
      const sealed = (publicPages: boolean) =>
        ({
          profile_id: 'shared-vm-agent/4',
          agent: { provider: 'claude', authentication: 'subscription' },
          web: { public_pages: publicPages, prefer_datasheets: true },
        }) as SessionInputDto
      assert.strictEqual(turnPolicy(sealed(true), hosts).public_pages, true)
      assert.strictEqual(turnPolicy(sealed(false), hosts).public_pages, false)

      const env = { INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com' }
      assert.deepEqual(bridgeProtectedHosts(env, 'shared-vm-agent/4'), ['inventory.example.com'])
      // A `/4` bridge refuses to start without the origins it must protect.
      assert.throws(() => bridgeProtectedHosts({}, 'shared-vm-agent/4'))
    })

    test('the host profiles, and only they, run provider sessions on the host', () => {
      for (const profile of Object.keys(sessionProfiles)) {
        const host = profile.startsWith('native-agent/')
        assert.strictEqual(hostAgentProfile(profile), host, profile)
        assert.strictEqual(catalogRoute(profile) === 'host', host, profile)
        assert.strictEqual(
          stageOnlyProfile(profile),
          ['native-agent/3', 'shared-vm-agent/4'].includes(profile),
          profile,
        )
      }
      assert.strictEqual(hostAgentProfile(undefined), false)
    })
  })
})
