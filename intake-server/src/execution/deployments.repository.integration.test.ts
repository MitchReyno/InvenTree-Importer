import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import {
  insertDeployment,
  insertDeploymentDesignation,
  selectDeploymentWithTarget,
  selectDesignatedDeployment,
  selectDesignation,
  selectTargetDeployment,
} from './deployments.repository.ts'
import { DESIGNATED_FIFTH_EFFECTS_CAPABILITY, FIFTH_EFFECTS_BUILD } from './effects/effects-plan.ts'

useSystemClock()

describe('deployments.repository', () => {
  test('a deployment and its designation are read back as they were saved', async () => {
    const db = await isolatedDatabase()
    try {
      const identity = await seedAuthority(db.pool, { profile: 'designated-inventree' })
      const deployment = {
        deploymentId: randomUUID(),
        epoch: randomUUID(),
        targetId: identity.target,
        contextId: identity.context,
        origin: 'https://inventory.example',
        continuity: 'designated-inventree-1',
        build: FIFTH_EFFECTS_BUILD,
        capability: DESIGNATED_FIFTH_EFFECTS_CAPABILITY,
      }
      const { epoch: _epoch, continuity: _continuity, build: _build, ...binding } = deployment
      const designation = {
        ...binding,
        kind: 'external',
        label: 'Workshop',
        writerUsername: 'intake-writer',
        writerUserId: '3',
        apiVersion: 570,
      }

      const [read] = await transaction(db.pool, async (client) => {
        await insertDeployment(client, deployment)
        await insertDeploymentDesignation(client, designation)
        return selectDeploymentWithTarget(client, deployment)
      })

      assert.deepInclude(read, {
        id: deployment.deploymentId,
        epoch: deployment.epoch,
        target_id: identity.target,
        context_id: identity.context,
        origin: deployment.origin,
        continuity: deployment.continuity,
        build: deployment.build,
        capability: deployment.capability,
        profile: 'designated-inventree',
      })
      assert.deepEqual(await selectDesignation(db.pool, deployment.deploymentId), [designation])
      assert.deepEqual((await selectDesignatedDeployment(db.pool, identity.target)).rows, [
        { deployment_id: deployment.deploymentId },
      ])
      assert.deepEqual(
        await selectTargetDeployment(db.pool, deployment.deploymentId, randomUUID()),
        [],
      )
    } finally {
      await db.dispose()
    }
  })
})
