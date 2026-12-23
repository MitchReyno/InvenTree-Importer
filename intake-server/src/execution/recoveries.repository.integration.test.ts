import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { manualFixture } from '#test/support/manual.ts'
import { recoveryDispatch, requestCancel, selectRecovery } from '#test/support/manual-dispatch.ts'
import { transaction } from '#/db/database.ts'
import { selectRecoverySelectionVersions } from './recoveries.repository.ts'
import { settleRevokedDispatches } from '#/review/runner/runner.service.ts'

useSystemClock()

describe('recoveries.repository', () => {
  test('reads the cancellation version each named selection of the run was made at', async () => {
    const fixture = await manualFixture()
    try {
      const first = await recoveryDispatch(fixture)
      await requestCancel(fixture, first.runId)
      // A run offers a new selection only once its revoked one is settled.
      await settleRevokedDispatches(fixture.runner.pool, fixture.runnerConfig)
      const second = await selectRecovery(fixture, first.runId, first.lotId)
      const ids = (dispatch: { payload: unknown }) =>
        (dispatch.payload as { recoveryIds: string[] }).recoveryIds
      const versions = (runId: string, recoveryIds: string[]) =>
        transaction(fixture.runner.pool, (client) =>
          selectRecoverySelectionVersions(client, runId, recoveryIds),
        )

      assert.deepEqual(await versions(first.runId, ids(first)), [
        { id: ids(first)[0], version: '1' },
      ])
      const both = await versions(first.runId, [...ids(first), ...ids(second)])
      assert.deepEqual(both.map((row) => row.version).sort(), ['1', '2'])
      // Only the run's own named selections: another run's, or an unknown id, reads nothing.
      assert.deepEqual(await versions(randomUUID(), ids(first)), [])
      assert.deepEqual(await versions(first.runId, [randomUUID()]), [])
    } finally {
      await fixture.dispose()
    }
  })
})
