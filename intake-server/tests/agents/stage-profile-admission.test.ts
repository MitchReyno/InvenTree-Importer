import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { SessionInputDto } from '@invimport/contracts'
import { devConfig, processingConfig } from '#/config.ts'
import { configuredInputVersion, stageOnlyProfile } from '#/processing/stage-policy.service.ts'
import {
  hostAgentProfile,
  sessionProfiles,
  webAccess,
} from '#/processing/sessions/session-policy.ts'
import { turnPolicy } from '#/agents/shared-vm/turns/turn-policy.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { catalogRoute } from '#/agents/model-catalog/readers.ts'
import { configuredImageOperations } from '#/agents/tools/image-tools.service.ts'

useSystemClock()

describe('stage-profile-admission', () => {
  const development = devConfig({
    INTAKE_DEV_API_KEY: 'owned-fake-key',
    INTAKE_CREDENTIAL_REF: 'owned-fake',
  })

  test('the default local session and the stage profiles seal /7, while the test-only bridge and retired profiles seal /6', () => {
    const local = processingConfig(development, {})
    assert.strictEqual(local.profileId, 'synthetic-session/1')
    assert.strictEqual(configuredInputVersion(local), 'bench-intake-input/7')
    // Only a test's config object names the bridge or a retired profile; no process starts on one.
    const bridge = { ...local, syntheticRoute: 'bridge' as const }
    assert.strictEqual(configuredInputVersion(bridge), 'bench-intake-input/6')
    const vm = processingConfig(development, { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' })
    assert.strictEqual(configuredInputVersion(vm), 'bench-intake-input/7')
    const host = processingConfig(development, { INTAKE_PROCESSING_PROFILE: 'native-agent/3' })
    assert.strictEqual(configuredInputVersion(host), 'bench-intake-input/7')
    for (const profileId of ['native-agent/2', 'shared-vm-agent/1'] as const) {
      assert.strictEqual(configuredInputVersion({ ...local, profileId }), 'bench-intake-input/6')
    }
    for (const route of ['bridge', 'unknown']) {
      assert.throws(
        () => processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: route }),
        /^unsupported_synthetic_route$/,
      )
    }
  })

  test('only shared-vm-agent/4 has web access: readiness, the egress policy and protected hosts', () => {
    assert.strictEqual(webAccess('shared-vm-agent/4'), 'available')
    assert.strictEqual(webAccess('shared-vm-agent/3'), 'unavailable')
    assert.strictEqual(webAccess('shared-vm-agent/2'), 'unavailable')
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

  test('shared-vm-agent/4 reads model lists in the guest', () => {
    assert.strictEqual(catalogRoute('shared-vm-agent/4'), 'guest')
  })

  test('a scripted profile reads no model list, so both providers keep the built-in ones', () => {
    assert.strictEqual(catalogRoute('synthetic-session/1'), undefined)
  })

  test('a session worker never launches decoders itself for its image tools', () => {
    const image = 'sha256:' + 'a'.repeat(64)
    // Deployment: the dispatcher's socket. Locally: the host's shared owner, which the media
    // worker's decodes also use. Either way through an owner of the host's decoder slots.
    assert.ok(
      configuredImageOperations({
        INTAKE_MEDIA_DECODER_IMAGE: image,
        INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock',
      }),
    )
    assert.ok(
      configuredImageOperations({
        INTAKE_MEDIA_DECODER_IMAGE: image,
        INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'shared',
      }),
    )
    // Without the pinned image, or with neither a socket nor the local owner selected, they are refused.
    assert.strictEqual(configuredImageOperations({ INTAKE_MEDIA_DECODER_IMAGE: image }), undefined)
    assert.strictEqual(
      configuredImageOperations({ INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock' }),
      undefined,
    )
    assert.strictEqual(configuredImageOperations({}), undefined)
  })
})
