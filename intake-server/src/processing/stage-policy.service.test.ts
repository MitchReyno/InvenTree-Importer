import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sealed } from './model.ts'
import { sessionProfiles } from './sessions/session-policy.ts'
import { leadInputProfile, stageGuides, stagePacks } from './stage-policy.service.ts'

const BATCH = testId('a', 1)

/** A database whose batch has a lead sealed for `profile`, or none. */
function client(profile?: string) {
  const lead = profile === undefined ? undefined : sealed({ profile_id: profile })
  return fakePool([
    {
      match: 'processing_input',
      reply: ([batch]) =>
        lead && batch === BATCH
          ? [{ manifest_bytes: lead.bytes, manifest_digest: lead.digest }]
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

  test("a batch's profile is the one its lead was sealed for", async () => {
    for (const profile of Object.keys(sessionProfiles)) {
      assert.strictEqual(await leadInputProfile(client(profile), BATCH), profile)
    }
  })

  test('a batch with no lead, or one sealed for a profile that is not listed, has none', async () => {
    assert.isNull(await leadInputProfile(client(), BATCH))
    assert.isNull(await leadInputProfile(client('native-agent/3'), testId('a', 2)))
    for (const profile of ['native-agent/2', 'toString']) {
      assert.isNull(await leadInputProfile(client(profile), BATCH), profile)
    }
  })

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
})
