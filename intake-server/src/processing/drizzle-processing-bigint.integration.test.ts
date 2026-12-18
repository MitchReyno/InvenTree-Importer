import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('drizzle-processing-bigint', () => {
  const ABOVE_SAFE_INTEGER = '9007199254740993'
  const NEXT_ATTEMPT = '9007199254740994'
  const PRIOR_SEQUENCE = '9007199254740992'

  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function read(fixture: Fixture, batchId: string): Promise<ProcessingSnapshotDto> {
    const response = await fixture.http(`/batches/${batchId}/processing`)
    assert.strictEqual(response.status, 200)
    return response.value
  }

  test('a session start keeps the capture revision and attempt number above the safe integer range', async () => {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      await fixture.db.pool.query('UPDATE capture_batch SET revision=$2 WHERE id=$1', [
        capture.batch.id,
        ABOVE_SAFE_INTEGER,
      ])
      const start = () =>
        fixture.http(`/batches/${capture.batch.id}/processing`, {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: ABOVE_SAFE_INTEGER,
          subject_ids: [capture.packetA.id],
          stages: ['research'],
        })
      const started = await start()
      assert.strictEqual(started.status, 202, JSON.stringify(started.value))
      const first = (await read(fixture, capture.batch.id)).jobs[0]
      assert.strictEqual(first.attempt_number, '1')
      const sealed = await fixture.db.pool.query<{ revision: string }>(
        `SELECT i.capture_revision::text AS revision FROM processing_input i
         JOIN processing_attempt a ON a.input_id=i.id WHERE a.id=$1`,
        [first.attempt_id],
      )
      assert.deepEqual(sealed.rows, [{ revision: ABOVE_SAFE_INTEGER }])

      await fixture.db.pool.query('UPDATE processing_attempt SET number=$2 WHERE id=$1', [
        first.attempt_id,
        ABOVE_SAFE_INTEGER,
      ])
      const restarted = await start()
      assert.strictEqual(restarted.status, 202, JSON.stringify(restarted.value))
      const current = (await read(fixture, capture.batch.id)).jobs[0]
      assert.notStrictEqual(current.attempt_id, first.attempt_id)
      assert.strictEqual(current.attempt_number, NEXT_ATTEMPT)
    } finally {
      await fixture.dispose()
    }
  })

  test('a session turn keeps its message sequence above the safe integer range', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const lot = await batch.lot('led 0603 red')
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')
    assert.ok(research)
    await fixture.db.pool.query('UPDATE processing_attempt SET last_sequence=$2 WHERE id=$1', [
      research.attempt_id,
      PRIOR_SEQUENCE,
    ])

    const turn = await runSessionTurn(batch.deps, research.attempt_id, new AbortController().signal)

    assert.ok(['finished', 'waiting_input'].includes(turn), turn)
    const stored = await fixture.db.pool.query<{ first: string; last: string; held: string }>(
      `SELECT min(m.sequence)::text AS first, max(m.sequence)::text AS last, a.last_sequence::text AS held
       FROM processing_message m JOIN processing_attempt a ON a.id=m.attempt_id
       WHERE m.attempt_id=$1 GROUP BY a.last_sequence`,
      [research.attempt_id],
    )
    assert.strictEqual(stored.rows[0].first, ABOVE_SAFE_INTEGER)
    assert.strictEqual(stored.rows[0].held, stored.rows[0].last)
    assert.ok(BigInt(stored.rows[0].last) > BigInt(ABOVE_SAFE_INTEGER))
    const job = (await read(fixture, batch.batchId)).jobs.find(
      (item) => item.id === research.job_id,
    )
    assert.ok(job)
    assert.ok(job.proposals.length > 0, 'the read still lists what the turn published')
  })
})
