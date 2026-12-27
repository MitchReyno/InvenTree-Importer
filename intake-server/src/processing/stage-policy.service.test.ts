import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sealed } from './model.ts'
import {
  batchInputProfile,
  batchInputVersion,
  configuredInputVersion,
  expectedToolProfile,
  leadInputVersion,
  STAGE_TOOL_PROFILE,
  stageOnlyProfile,
} from './stage-policy.service.ts'

const BATCH = testId('a', 1)

/** A database whose batch has a lead sealed for `version`, or none. */
function client(version?: string) {
  const lead = version ? sealed({ schema_version: version }) : undefined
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
  test('new batches use the stage pipeline on the VM stage profile and the local route', () => {
    for (const [config, version] of [
      [{ profileId: 'shared-vm-agent/4' }, 7],
      [{ profileId: 'synthetic-session/1' }, 7],
      [{ profileId: 'synthetic-session/1', syntheticRoute: 'local' }, 7],
      [{ profileId: 'synthetic-session/1', syntheticRoute: 'bridge' }, 6],
      [{ profileId: 'shared-vm-agent/1' }, 6],
      [{ profileId: 'native-agent/2' }, 6],
    ] as const) {
      assert.strictEqual(configuredInputVersion(config), `bench-intake-input/${version}`)
    }
    assert.isTrue(stageOnlyProfile('shared-vm-agent/4'))
    assert.isFalse(stageOnlyProfile('shared-vm-agent/1'))
  })

  test('the input version decides which tools a session may have', () => {
    assert.strictEqual(
      expectedToolProfile('shared-vm-agent/1', 'bench-intake-input/7'),
      STAGE_TOOL_PROFILE,
    )
    assert.strictEqual(
      expectedToolProfile('shared-vm-agent/1', 'bench-intake-input/6'),
      'native-session-tools/1',
    )
  })

  test("a batch follows its lead's version, whatever is configured now", async () => {
    const vm = { profileId: 'shared-vm-agent/4' } as const
    const native = { profileId: 'native-agent/2' } as const

    assert.isNull(await leadInputVersion(client(), BATCH))
    for (const version of ['bench-intake-input/6', 'bench-intake-input/7']) {
      for (const config of [vm, native]) {
        assert.strictEqual(await batchInputVersion(client(version), config, BATCH), version)
      }
    }
    assert.strictEqual(await batchInputVersion(client(), vm, BATCH), 'bench-intake-input/7')
    assert.strictEqual(await batchInputVersion(client(), native, BATCH), 'bench-intake-input/6')
  })

  test('the profile is the one a /7 session was sealed for, and none for any other batch', async () => {
    const profileOf = (input?: object) => {
      const retained = input && sealed(input)
      const { pool } = fakePool([
        {
          match: 'processing_input',
          reply: () =>
            retained ? [{ manifest_bytes: retained.bytes, manifest_digest: retained.digest }] : [],
        },
      ])
      return batchInputProfile(pool as unknown as PoolClient, BATCH)
    }
    const current = { schema_version: 'bench-intake-input/7', profile_id: 'native-agent/3' }

    assert.strictEqual(await profileOf(current), 'native-agent/3')
    assert.isNull(await profileOf())
    assert.isNull(await profileOf({ ...current, profile_id: 'toString' }))
    assert.isNull(await profileOf({ ...current, schema_version: 'bench-intake-input/6' }))
  })

  test('a lead whose bytes changed is refused', async () => {
    const { bytes } = sealed({ schema_version: 'bench-intake-input/7' })
    const { digest } = sealed({ schema_version: 'bench-intake-input/6' })
    const corrupt = fakePool([
      {
        match: 'processing_input',
        reply: () => [{ manifest_bytes: bytes, manifest_digest: digest }],
      },
    ]).pool as unknown as PoolClient

    await expect(leadInputVersion(corrupt, BATCH)).rejects.toThrow('retained_bytes_corrupt')
  })
})
