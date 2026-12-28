import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import { dispatchRow, startedDispatch } from '#test/support/manual-dispatch.ts'
import { transaction } from '#/db/database.ts'
import {
  claimDispatch,
  noteDispatchWait,
  selectLatestDispatchState,
  selectWaitingDispatch,
  settleDispatch,
} from './dispatches.repository.ts'

useSystemClock()

describe('dispatches.repository', () => {
  test('a wait reason is written only to a queued dispatch and only when it changes; the claim clears it', async () => {
    const fixture = await manualFixture()
    try {
      const { runId } = await startedDispatch(fixture)
      const row = {
        id: (await fixture.db.pool.query('SELECT id FROM manual_dispatch WHERE run_id=$1', [runId]))
          .rows[0].id as string,
      }
      const noted = (reason: string) =>
        transaction(
          fixture.runner.pool,
          async (client) => (await noteDispatchWait(client, row, reason)).rowCount,
        )
      const latest = () =>
        transaction(fixture.runner.pool, async (client) =>
          (await selectLatestDispatchState(client, runId)).map(({ state, safeCode }) => ({
            state,
            safeCode,
          })),
        )

      const waiting = async (deploymentId = fixture.runnerConfig.deploymentId) =>
        (
          await selectWaitingDispatch(fixture.runner.pool, {
            ...fixture.runnerConfig,
            deploymentId,
          })
        ).length
      assert.strictEqual(await waiting(), 1)
      assert.strictEqual(await waiting(runId), 0, 'another deployment’s')

      assert.strictEqual(await noted('writer_identity_changed'), 1)
      assert.strictEqual(await noted('writer_identity_changed'), 0)
      assert.strictEqual(await noted('writer_identity_unreadable'), 1)
      assert.deepEqual(await latest(), [
        { state: 'queued', safeCode: 'writer_identity_unreadable' },
      ])

      await transaction(fixture.runner.pool, (client) => claimDispatch(client, row, 'running'))
      assert.deepEqual(await dispatchRow(fixture, runId), { state: 'running', safe_code: null })
      assert.strictEqual(await waiting(), 0)
      // A claimed dispatch is past waiting.
      assert.strictEqual(await noted('writer_identity_changed'), 0)

      await transaction(fixture.runner.pool, (client) =>
        settleDispatch(client, row, 'interrupted', 'original_run_inspection_required'),
      )
      assert.strictEqual(await noted('writer_identity_changed'), 0)
      assert.deepEqual(await latest(), [
        { state: 'interrupted', safeCode: 'original_run_inspection_required' },
      ])
    } finally {
      await fixture.dispose()
    }
  })
})
