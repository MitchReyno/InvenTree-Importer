import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import {
  FIFTH_EFFECTS_BUILD,
  OWNED_FIFTH_EFFECTS_CAPABILITY,
} from '#/execution/effects/effects-plan.ts'
import { ExternalGate } from '#/execution/ownership.service.ts'
import { FAKE_WRITER_TOKEN } from './fake-tokens.ts'
import { activateOwnedDeployment, insertOwnedDeployment, ownedProfile } from './owned-deployment.ts'

describe('owned-deployment', () => {
  const target = {
    targetId: testId('b', 1),
    contextId: testId('b', 2),
    origin: 'http://127.0.0.1:4351',
    build: FIFTH_EFFECTS_BUILD,
    capability: OWNED_FIFTH_EFFECTS_CAPABILITY,
  } as const

  async function inserted() {
    const { pool, queries } = fakePool([
      { match: 'INSERT INTO executor_deployment', reply: () => [] },
    ])
    const deployment = await insertOwnedDeployment(pool as unknown as PoolClient, target)
    return { deployment, row: queries[0]!.values }
  }

  test('the gate lets through exactly the deployment that was saved', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'owned-deployment-')))
    try {
      const { deployment, row } = await inserted()
      const gateRoot = join(root, 'gate')
      await activateOwnedDeployment(gateRoot, deployment)

      assert.deepEqual(await new ExternalGate(gateRoot).activation(), {
        enabled: true,
        ...target,
        deploymentId: row[0] as string,
        epoch: row[1] as string,
        continuity: 'manual-owned-fake-1',
      })
      // A second activation would let a runner write against witnesses it does not have.
      await expect(activateOwnedDeployment(gateRoot, deployment)).rejects.toThrow(/EEXIST/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('its runner writes to that deployment’s own server with the writer token', async () => {
    const { deployment } = await inserted()

    assert.deepInclude(ownedProfile(deployment), {
      kind: 'owned-disposable',
      targetId: target.targetId,
      contextId: target.contextId,
      origin: target.origin,
      credential: FAKE_WRITER_TOKEN,
      effectsCapability: target.capability,
    })
  })
})
