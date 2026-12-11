import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SessionInputDto } from '@invimport/contracts'
import { devConfig, processingConfig } from '#/config.ts'
import { webAccess } from '#/processing/session-policy.ts'
import { turnPolicy } from '#/agents/shared-vm/turn-policy.ts'
import { bridgeProtectedHosts } from '#/agents/shared-vm/protected-hosts.ts'
import { catalogRoute } from '#/agents/model-catalog/readers.ts'
import { configuredImageOperations } from '#/agents/tools/image-tools.ts'

const development = devConfig({
  INTAKE_DEV_API_KEY: 'owned-fake-key',
  INTAKE_CREDENTIAL_REF: 'owned-fake',
})

test('shared-vm-agent/4 is configurable only with the stage input switch, until switch-on', () => {
  const stage = processingConfig(development, {
    INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
    INTAKE_TEST_STAGE_INPUTS: 'local',
  })
  assert.equal(stage.profileId, 'shared-vm-agent/4')
  assert.equal(stage.stageInputs, 'local')
  // `/4` seals only `/7` inputs, so without the switch it could seal nothing.
  assert.throws(
    () => processingConfig(development, { INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4' }),
    /unsupported_processing_profile/,
  )
  // The switch still selects nothing for profiles that keep `/6`.
  assert.throws(
    () =>
      processingConfig(development, {
        INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/3',
        INTAKE_TEST_STAGE_INPUTS: 'local',
      }),
    /unsupported_processing_profile/,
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
  assert.equal(catalogRoute('shared-vm-agent/4', 'api_key'), undefined)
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
  assert.equal(configuredImageOperations({ INTAKE_MEDIA_DECODER_IMAGE: image }), undefined)
  assert.equal(
    configuredImageOperations({ INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock' }),
    undefined,
  )
  assert.equal(configuredImageOperations({}), undefined)
})
