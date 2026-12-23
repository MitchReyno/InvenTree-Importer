import { assert, describe, test } from 'vitest'
import { DEPLOYMENT, deploymentClient, deploymentRow } from '#test/support/deployment-row.ts'
import { effectsDeployment } from './effects-source.service.ts'

const row = {
  ...deploymentRow,
  profile: 'designated-inventree',
  build: 'bench-effects/4',
  capability: 'inventree-effects/1',
}
const found = (change: Partial<typeof deploymentRow> = {}, input = DEPLOYMENT) =>
  effectsDeployment(deploymentClient({ ...row, ...change }), input)

describe('effects-source.service', () => {
  test('a qualified deployment is described with its target revision', async () => {
    assert.deepEqual(await found(), {
      deploymentId: row.id,
      epoch: row.epoch,
      targetId: row.target_id,
      contextId: row.context_id,
      continuity: row.continuity,
      build: 'bench-effects/4',
      capability: 'inventree-effects/1',
      targetRevision: '3',
    })
  })

  test('another server, a context moved on or a deployment of another kind is not one', async () => {
    assert.isNull(await found({}, { ...DEPLOYMENT, deploymentId: DEPLOYMENT.targetId }))
    for (const change of [
      { origin: 'http://127.0.0.1:4321' },
      { current_context_id: DEPLOYMENT.targetId },
      { profile: 'owned-disposable' },
      { build: 'bench-effects/3' },
      { capability: 'owned-fake-effects/4' },
      { capability: 'owned-fake-stock/1' },
    ]) {
      assert.isNull(await found(change), JSON.stringify(change))
    }
  })

  test('the fake holds the same build under its own capability', async () => {
    const fake = { profile: 'owned-disposable', capability: 'owned-fake-effects/4' }

    assert.strictEqual((await found(fake))?.capability, 'owned-fake-effects/4')
  })
})
