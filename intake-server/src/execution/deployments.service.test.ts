import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import {
  insertDesignatedDeployment,
  insertStageDeployment,
  type DeploymentRow,
} from './deployments.service.ts'
import type { Designation } from './designation.service.ts'
import {
  DESIGNATED_EFFECTS_BUILD,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from './effects/effects-plan.ts'

/** A connection that keeps the deployment rows it is given, by column. */
function deployments() {
  const rows: Record<string, unknown>[] = []
  const { pool } = fakePool([
    {
      match: 'INSERT INTO executor_deployment',
      reply: (values, text) => {
        const columns = /\(([^)]+)\)/.exec(text)![1]!.split(',')
        rows.push(Object.fromEntries(columns.map((name, index) => [name.trim(), values[index]])))
        return []
      },
    },
  ])
  return { client: pool as unknown as PoolClient, rows }
}

describe('deployments.service', () => {
  test('a designated deployment is a new epoch of the designated build', async () => {
    const { client, rows } = deployments()
    const designation: Designation = {
      deploymentId: testId('b', 2),
      targetId: testId('b', 3),
      contextId: testId('b', 4),
      origin: 'https://inventree.invalid',
      capability: 'inventree-effects/1',
      kind: 'development',
      label: 'Workshop',
      writerUsername: 'intake',
      writerUserId: '3',
      apiVersion: 530,
    } as unknown as Designation

    await insertDesignatedDeployment(client, designation)
    await insertDesignatedDeployment(client, designation)

    assert.deepInclude(rows[0], {
      id: designation.deploymentId,
      target_id: designation.targetId,
      context_id: designation.contextId,
      origin: designation.origin,
      capability: designation.capability,
      continuity: 'designated-inventree-1',
      build: DESIGNATED_EFFECTS_BUILD,
    })
    assert.notStrictEqual(rows[0]!.epoch, rows[1]!.epoch)
  })

  test('a stage deployment writes to the same inventory with the stage build', async () => {
    const { client, rows } = deployments()
    const earlier: DeploymentRow = {
      id: testId('b', 2),
      epoch: testId('b', 5),
      target_id: testId('b', 3),
      context_id: testId('b', 4),
      origin: 'http://127.0.0.1:4310',
      continuity: 'owned-fake-instance',
      build: 'bench-media/1',
      capability: 'owned-fake-media/1',
    }
    const stage = { id: testId('b', 6), epoch: testId('b', 7), origin: 'http://127.0.0.1:4310' }

    await insertStageDeployment(client, earlier, stage)

    assert.deepEqual(rows, [
      { ...earlier, ...stage, build: STAGE_EFFECTS_BUILD, capability: STAGE_EFFECTS_CAPABILITY },
    ])
  })
})
