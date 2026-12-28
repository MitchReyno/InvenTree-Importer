import { assert, describe, onTestFinished, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import {
  endRequest,
  requestFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { manualFixture } from '#test/support/manual.ts'
import { startedDispatch } from '#test/support/manual-dispatch.ts'
import { appliedRound } from '#test/support/record-files-pass.ts'
import { claimDispatch, settleDispatch } from './dispatches.repository.ts'
import { selectNextRecordFileRound } from './record-file-rounds.repository.ts'

useSystemClock()

describe('record-file-rounds.repository', () => {
  test('the round approved first comes first, while its files are due by its latest dispatch', async () => {
    const fixture = await manualFixture({ fifth: true })
    onTestFinished(() => fixture.dispose())
    const { pool } = fixture.runner
    const next = async (runId: string | null = null, deploymentId?: string) => {
      const config = { ...fixture.runnerConfig, ...(deploymentId ? { deploymentId } : {}) }
      return (await selectNextRecordFileRound(pool, config, runId)).rows[0]
    }

    const started = await startedDispatch(fixture)
    assert.isUndefined(await next(), 'its dispatch has not ended')
    const { runId } = await appliedRound(fixture)
    assert.deepInclude(await next(), { run_id: runId, round_number: '1', request_id: null })

    const { rows } = await fixture.db.pool.query('SELECT id FROM manual_dispatch WHERE run_id=$1', [
      started.runId,
    ])
    await transaction(pool, async (client) => {
      await claimDispatch(client, rows[0], 'running')
      await settleDispatch(client, rows[0], 'interrupted', 'original_run_inspection_required')
    })
    assert.strictEqual((await next())!.run_id, started.runId)
    assert.strictEqual((await next(runId))!.run_id, runId)
    assert.isUndefined(await next(null, runId), 'another deployment’s')

    const sequence = BigInt((await next())!.dispatch_sequence)
    const id = await transaction(pool, (client) =>
      requestFiles(client, started.runId, null, sequence - 1n),
    )
    await transaction(pool, (client) => takeUpRequest(client, id, sequence))
    assert.deepInclude(await next(), { request_id: id, request_state: 'sending' })
    await transaction(pool, (client) => endRequest(client, id, 'done'))
    assert.strictEqual((await next())!.run_id, runId)
  })
})
