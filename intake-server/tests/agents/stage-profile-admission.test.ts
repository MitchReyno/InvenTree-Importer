import { systemClock } from '#/time/clock.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionInputDto } from '@invimport/contracts'
import { devConfig, processingConfig } from '#/config.ts'
import { configuredInputVersion } from '#/processing/stage-policy.service.ts'
import { webAccess } from '#/processing/session-policy.ts'
import { turnPolicy } from '#/agents/shared-vm/turn-policy.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { catalogRoute } from '#/agents/model-catalog/readers.ts'
import { configuredImageOperations } from '#/agents/tools/image-tools.ts'
import { describe } from 'node:test'

describe('stage-profile-admission', () => {
  const development = devConfig({
    INTAKE_DEV_API_KEY: 'owned-fake-key',
    INTAKE_CREDENTIAL_REF: 'owned-fake',
  })

  test('the default local session and the VM stage profile seal /7, while the synthetic bridge seals /6', () => {
    const local = processingConfig(development, {})
    assert.equal(local.profileId, 'synthetic-session/1')
    assert.equal(configuredInputVersion(local), 'bench-intake-input/7')
    const bridge = processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: 'bridge' })
    assert.equal(configuredInputVersion(bridge), 'bench-intake-input/6')
    const vm = processingConfig(development, { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' })
    assert.equal(configuredInputVersion(vm), 'bench-intake-input/7')
    assert.throws(
      () => processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: 'unknown' }),
      /unsupported_synthetic_route/,
    )
  })

  test('shared-vm-agent/4 has the web access /3 has: readiness, the egress policy and protected hosts', () => {
    assert.equal(webAccess('shared-vm-agent/4'), 'available')
    assert.equal(webAccess('shared-vm-agent/3'), 'available')
    assert.equal(webAccess('shared-vm-agent/1'), 'unavailable')
    assert.equal(webAccess('synthetic-session/1'), 'unavailable')

    const hosts = ['inventory.example.com']
    const sealed = (publicPages: boolean) =>
      ({
        profile_id: 'shared-vm-agent/4',
        web: { public_pages: publicPages, prefer_datasheets: true },
      }) as SessionInputDto
    assert.equal(turnPolicy(sealed(true), hosts).public_pages, true)
    assert.equal(turnPolicy(sealed(false), hosts).public_pages, false)

    const env = { INTAKE_AGENT_PROTECTED_ORIGINS: 'https://inventory.example.com' }
    assert.deepEqual(bridgeProtectedHosts(env, 'shared-vm-agent/4'), ['inventory.example.com'])
    // A `/4` bridge, like `/3`, refuses to start without the origins it must protect.
    assert.throws(() => bridgeProtectedHosts({}, 'shared-vm-agent/4'))
  })

  test('shared-vm-agent/4 reads subscription model lists in the guest, as /3 does', () => {
    assert.equal(catalogRoute('shared-vm-agent/4', 'subscription'), 'guest')
    assert.equal(catalogRoute('shared-vm-agent/4', 'api_key'), 'guest')
  })

  test('a session worker never launches decoders itself for its image tools', () => {
    const image = 'sha256:' + 'a'.repeat(64)
    // Deployment: the dispatcher's socket. Locally: the host's shared owner, which the media
    // worker's decodes also use. Either way through an owner of the host's decoder slots.
    assert.ok(
      configuredImageOperations(
        {
          INTAKE_MEDIA_DECODER_IMAGE: image,
          INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock',
        },
        systemClock,
      ),
    )
    assert.ok(
      configuredImageOperations(
        {
          INTAKE_MEDIA_DECODER_IMAGE: image,
          INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'shared',
        },
        systemClock,
      ),
    )
    // Without the pinned image, or with neither a socket nor the local owner selected, they are refused.
    assert.equal(
      configuredImageOperations({ INTAKE_MEDIA_DECODER_IMAGE: image }, systemClock),
      undefined,
    )
    assert.equal(
      configuredImageOperations(
        { INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock' },
        systemClock,
      ),
      undefined,
    )
    assert.equal(configuredImageOperations({}, systemClock), undefined)
  })
})
