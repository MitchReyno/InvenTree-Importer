import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import { effectsDeployment } from '#/execution/effects/effects-source.service.ts'

useSystemClock()

describe('reading an effects deployment', () => {
  test('deployment joins retain an exact target revision above the safe integer range', async () => {
    const fixture = await manualFixture()
    try {
      const revision = '9007199254740993'
      await fixture.db.pool.query('UPDATE target SET revision=$2 WHERE id=$1', [
        fixture.identity.target,
        revision,
      ])
      const client = await fixture.db.pool.connect()
      try {
        const deployment = await effectsDeployment(client, {
          deploymentId: fixture.runnerConfig.deploymentId,
          targetId: fixture.identity.target,
          contextId: fixture.identity.context,
          origin: fixture.fake.origin,
        })
        assert.strictEqual(deployment?.targetRevision, revision)
      } finally {
        client.release()
      }
    } finally {
      await fixture.dispose()
    }
  })
})
