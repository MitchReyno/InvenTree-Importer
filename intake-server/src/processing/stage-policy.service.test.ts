import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sealed } from '#/processing/model.ts'
import { sessionProfiles } from '#/processing/sessions/session-policy.ts'
import {
  batchInputProfile,
  leadInputProfile,
  stageGuides,
  stagePacks,
} from '#/processing/stage-policy.service.ts'
import { devConfig, processingConfig } from '#/config.ts'

const BATCH = testId('a', 1)

/** A database whose batch has an input sealed for `profile`, or none. */
function client(profile?: string) {
  const input = profile === undefined ? undefined : sealed({ profile_id: profile })
  return fakePool([
    {
      match: 'processing_input',
      reply: ([batch]) =>
        input && batch === BATCH
          ? [{ manifest_bytes: input.bytes, manifest_digest: input.digest }]
          : [],
    },
  ]).pool as unknown as PoolClient
}
describe('stage-policy.service', () => {
  test('every session profile has a pack and a guide for each stage', () => {
    for (const digests of [stagePacks, stageGuides]) {
      assert.sameMembers(Object.keys(digests), Object.keys(sessionProfiles))
      for (const stages of Object.values(digests)) {
        assert.sameMembers(Object.keys(stages), ['examine', 'research', 'images'])
        for (const digest of Object.values(stages)) {
          assert.match(digest, /^[0-9a-f]{64}$/)
        }
      }
    }
  })

  for (const profileOf of [leadInputProfile, batchInputProfile]) {
    test(`${profileOf.name} is the profile the input was sealed for, and none without one`, async () => {
      for (const profile of Object.keys(sessionProfiles)) {
        assert.strictEqual(await profileOf(client(profile), BATCH), profile)
      }
      assert.isNull(await profileOf(client(), BATCH))
      assert.isNull(await profileOf(client('native-agent/3'), testId('a', 2)))
      for (const profile of ['native-agent/2', 'toString']) {
        assert.isNull(await profileOf(client(profile), BATCH), profile)
      }
    })
  }

  test('a lead whose bytes changed is refused', async () => {
    const { bytes } = sealed({ profile_id: 'native-agent/3' })
    const { digest } = sealed({ profile_id: 'shared-vm-agent/4' })
    const corrupt = fakePool([
      {
        match: 'processing_input',
        reply: () => [{ manifest_bytes: bytes, manifest_digest: digest }],
      },
    ]).pool as unknown as PoolClient

    await expect(leadInputProfile(corrupt, BATCH)).rejects.toThrow('retained_bytes_corrupt')
  })

  describe('the profiles a process can start on', () => {
    const development = devConfig({
      INTAKE_DEV_API_KEY: 'owned-fake-key',
      INTAKE_CREDENTIAL_REF: 'owned-fake',
    })

    test('the scripted session is the default, and each session profile can be chosen', () => {
      assert.strictEqual(processingConfig(development, {}).profileId, 'synthetic-session/1')
      for (const profile of Object.keys(sessionProfiles)) {
        const chosen = processingConfig(development, { INTAKE_PROCESSING_PROFILE: profile })
        assert.strictEqual(chosen.profileId, profile)
      }
      for (const profile of ['native-agent/2', 'shared-vm-agent/1']) {
        assert.throws(
          () => processingConfig(development, { INTAKE_PROCESSING_PROFILE: profile }),
          /^unsupported_processing_profile$/,
        )
      }
      for (const route of ['bridge', 'unknown']) {
        assert.throws(
          () => processingConfig(development, { INTAKE_SYNTHETIC_ROUTE: route }),
          /^unsupported_synthetic_route$/,
        )
      }
    })
  })
})
