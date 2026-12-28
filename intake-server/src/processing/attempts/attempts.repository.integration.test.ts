import { assert, describe, test } from 'vitest'
import { transaction } from '#/db/database.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { requeueLot } from '#test/support/stage-sessions.ts'
import { selectBatchInput } from './attempts.repository.ts'

useSystemClock()

describe('attempts.repository', () => {
  test('a batch’s input is its lead’s, or a lot’s when it has no lead, and none before any session', async (t) => {
    const { fixture, batchId } = await formedBatch(t, { stageInputs: true })
    const inputOf = async (id: string) => {
      const { rows } = await transaction(fixture.api.pool, (client) => selectBatchInput(client, id))
      return rows.map((row) => {
        const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
        return [input.batch_id, input.stage, input.subject_id]
      })
    }
    const sessions = await fixture.db.pool.query<{ stage: string }>(
      'SELECT DISTINCT stage FROM processing_job WHERE batch_id=$1 AND current_attempt_id IS NOT NULL',
      [batchId],
    )
    assert.isAbove(sessions.rows.length, 1, 'its lots have sessions as well')
    assert.deepEqual(await inputOf(batchId), [[batchId, 'examine', null]])

    const { batch, packetA } = await fixture.seedCapture()
    assert.isEmpty(await inputOf(batch.id))
    const unmatched = {
      outcome: null,
      mode: { stage: 'research' as const, mode: 'full' as const },
    }
    await requeueLot(fixture, batch.id, packetA.id, 'research', unmatched, [])
    assert.deepEqual(await inputOf(batch.id), [[batch.id, 'research', packetA.id]])
  })
})
