import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import type { PoolClient } from 'pg'
import { manualFixture } from '#test/support/manual.ts'
import { dispatchRow, startedDispatch } from '#test/support/manual-dispatch.ts'
import { release } from '#test/support/pg-locks.ts'
import { lockBatch, lockLiveScopedBatches, lockScopedBatch } from '#/capture/batch.repository.ts'
import { appendEvent } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import {
  claimDispatch,
  noteDispatchWait,
  selectLatestDispatchState,
  selectWaitingDispatch,
  settleDispatch,
} from './dispatches.repository.ts'

useSystemClock()

type BatchScope = Parameters<typeof lockScopedBatch>[1]
type HoldBatch = (client: PoolClient, scope: BatchScope, batchId: string) => Promise<unknown>

const BATCH_HOLDERS: [string, HoldBatch][] = [
  ['one batch', (client, scope, id) => lockBatch(client, scope, id)],
  ['a scoped batch', (client, scope, id) => lockScopedBatch(client, scope, id)],
  ['the live batches', (client, scope) => lockLiveScopedBatches(client, scope, 10)],
]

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

  // The second change to a run in one transaction makes PostgreSQL check its batch again, while the
  // first still holds the stream. Whoever holds the batch wants the stream next.
  describe.each(BATCH_HOLDERS)('while another transaction holds %s', (_name, hold) => {
    test('a run changed twice in one transaction does not wait for it', async () => {
      const fixture = await manualFixture()
      const holder = await fixture.api.pool.connect()
      try {
        const { runId } = await startedDispatch(fixture)
        const {
          rows: [run],
        } = await fixture.db.pool.query<{ id: string; batch_id: string; stream_id: string }>(
          `SELECT d.id, r.batch_id, r.stream_id FROM manual_dispatch d
           JOIN manual_run r ON r.id=d.run_id WHERE r.id=$1`,
          [runId],
        )
        assert(run)
        await holder.query('BEGIN')
        const held = await hold(holder, fixture.config, run.batch_id)
        expect(held).toMatchObject([{ id: run.batch_id }])
        // Still exclusive: not even a sharer gets in.
        await expect(
          fixture.db.pool.query('SELECT 1 FROM capture_batch WHERE id=$1 FOR SHARE NOWAIT', [
            run.batch_id,
          ]),
        ).rejects.toMatchObject({ code: '55P03' })

        await transaction(fixture.runner.pool, async (client) => {
          await client.query(`SET LOCAL lock_timeout='2s'`)
          await claimDispatch(client, run, 'running')
          await settleDispatch(client, run, 'finished', null)
        })

        await appendEvent(holder, run.stream_id, 'capture_changed', {})
        await holder.query('COMMIT')
        assert.deepEqual(await dispatchRow(fixture, runId), { state: 'finished', safe_code: null })
      } finally {
        await release(holder)
        await fixture.dispose()
      }
    })
  })
})
