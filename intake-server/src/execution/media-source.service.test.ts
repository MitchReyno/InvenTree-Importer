import { assert, describe, test } from 'vitest'
import { DEPLOYMENT, deploymentClient, deploymentRow } from '#test/support/deployment-row.ts'
import { mediaDeployment } from './media-source.service.ts'

const row = { ...deploymentRow, build: 'bench-media/1', capability: 'owned-fake-media/1' }
const found = (change: Partial<typeof deploymentRow> = {}, input = DEPLOYMENT) =>
  mediaDeployment(deploymentClient({ ...row, ...change }), input)

describe('media-source.service', () => {
  test('a qualified deployment is described with its target revision', async () => {
    assert.deepEqual(await found(), {
      deploymentId: row.id,
      epoch: row.epoch,
      targetId: row.target_id,
      contextId: row.context_id,
      continuity: row.continuity,
      build: 'bench-media/1',
      capability: 'owned-fake-media/1',
      targetRevision: '3',
    })
  })

  test('another server, a context moved on or a deployment of another kind is not one', async () => {
    assert.isNull(await found({}, { ...DEPLOYMENT, deploymentId: DEPLOYMENT.targetId }))
    for (const change of [
      { origin: 'http://127.0.0.1:4321' },
      { current_context_id: DEPLOYMENT.targetId },
      { profile: 'designated-inventree' },
      { build: 'bench-stock/1' },
      { capability: 'owned-fake-stock/1' },
    ]) {
      assert.isNull(await found(change), JSON.stringify(change))
    }
  })
})
