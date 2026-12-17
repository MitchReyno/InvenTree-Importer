import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import type { SessionInputDto } from '@invimport/contracts'
import { devConfig, processingConfig } from '#/config.ts'
import { configuredInputVersion } from '#/processing/stage-policy.service.ts'
import { webAccess } from '#/processing/sessions/session-policy.ts'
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

  test('the default local session and the VM stage profile seal /7, while the synthetic bridge seals /6', () => {
    const local = processingConfig(development, {})
    assert.strictEqual(local.profileId, 'synthetic-session/1')
    assert.strictEqual(configuredInputVersion(local), 'bench-intake-input/7')
    const bridge = processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: 'bridge' })
    assert.strictEqual(configuredInputVersion(bridge), 'bench-intake-input/6')
    const vm = processingConfig(development, { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' })
    assert.strictEqual(configuredInputVersion(vm), 'bench-intake-input/7')
    assert.throws(
      () => processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: 'unknown' }),
      /unsupported_synthetic_route/,
    )
  })

  test('shared-vm-agent/4 has the web access /3 has: readiness, the egress policy and protected hosts', () => {
    assert.strictEqual(webAccess('shared-vm-agent/4'), 'available')
    assert.strictEqual(webAccess('shared-vm-agent/3'), 'available')
    assert.strictEqual(webAccess('shared-vm-agent/1'), 'unavailable')
    assert.strictEqual(webAccess('synthetic-session/1'), 'unavailable')

    const hosts = ['inventory.example.com']
    const sealed = (publicPages: boolean) =>
      ({
        profile_id: 'shared-vm-agent/4',
        web: { public_pages: publicPages, prefer_datasheets: true },
      }) as SessionInputDto
    assert.strictEqual(turnPolicy(sealed(true), hosts).public_pages, true)
    assert.strictEqual(turnPolicy(sealed(false), hosts).public_pages, false)

    const env = { INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com' }
    assert.deepEqual(bridgeProtectedHosts(env, 'shared-vm-agent/4'), ['inventory.example.com'])
    // A `/4` bridge, like `/3`, refuses to start without the origins it must protect.
    assert.throws(() => bridgeProtectedHosts({}, 'shared-vm-agent/4'))
  })

  test('shared-vm-agent/4 reads subscription model lists in the guest, as /3 does', () => {
    assert.strictEqual(catalogRoute('shared-vm-agent/4', 'subscription'), 'guest')
    assert.strictEqual(catalogRoute('shared-vm-agent/4', 'api_key'), 'guest')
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
