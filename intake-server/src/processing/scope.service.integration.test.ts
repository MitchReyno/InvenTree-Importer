import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, expect, test, describe } from 'vitest'
import type { ProcessingReceiptDto } from '@invimport/contracts'
import type { Pool, PoolClient } from 'pg'
import { until } from '@invimport/test-kit/io'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { processingFixture } from '#test/support/processing.ts'
import { backendPid, release } from '#test/support/pg-locks.ts'
import { receiptAttempts } from '#test/support/stage-sessions.ts'
import { cancelProcessing, startProcessing } from './jobs/jobs.service.ts'
import { lockLane } from './scope.service.ts'
import { replaceSession } from './sessions/session-replacement.service.ts'

useSystemClock()

describe('the actor lane lock', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  async function blockedBy(pool: Pool, holder: number) {
    const result = await pool.query<{ waiting: number }>(
      'SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE $1::integer=ANY(pg_blocking_pids(pid))',
      [holder],
    )
    return result.rows[0].waiting
  }

  /** Holds the lane as the API role, sees `command` wait for it, then lets it finish. */
  async function waitsForLane<T>(fixture: Fixture, holder: PoolClient, command: () => Promise<T>) {
    await holder.query('BEGIN')
    await lockLane(holder, fixture.identity.actor)
    const pid = await backendPid(holder)
    let settled = false
    const running = command().finally(() => {
      settled = true
    })
    void running.catch(() => undefined)
    try {
      await until(
        'the command waits for the lane',
        () => blockedBy(fixture.db.pool, pid),
        (waiting) => waiting === 1,
      )
      assert.isFalse(settled)
    } finally {
      await holder.query('ROLLBACK')
    }
    return running
  }

  async function job(fixture: Fixture, id: string) {
    const rows = await fixture.db.pool.query<{ revision: string; attempt: string; state: string }>(
      'SELECT revision::text, current_attempt_id AS attempt, state FROM processing_job WHERE id=$1',
      [id],
    )
    return rows.rows[0]
  }

  async function captureRevision(fixture: Fixture, batchId: string) {
    const read = await fixture.http(`/batches/${batchId}`)
    return (read.value as { revision: string }).revision
  }

  test("Start, Cancel and Start fresh each wait for the actor's lane under the API role", async (t) => {
    const { fixture, batchId, lot } = await formedBatch(t)
    const { id: lotId } = await lot('led 0603 red')
    const holder = await fixture.api.pool.connect()
    try {
      const revision = { expected_capture_revision: await captureRevision(fixture, batchId) }
      const { api, config } = fixture
      // The first command to lock the lane creates its row.
      await lockLane(holder, fixture.identity.actor)

      const started = await waitsForLane(fixture, holder, () =>
        startProcessing(api.pool, config, batchId, randomUUID(), {
          schema_version: 'bench-intake-processing/1',
          ...revision,
          subject_ids: [lotId],
          stages: ['research'],
        }),
      )
      const [jobId] = (started as ProcessingReceiptDto).job_ids
      await receiptAttempts(fixture, started)
      const queued = await job(fixture, jobId)
      assert.strictEqual(queued.state, 'queued')

      await waitsForLane(fixture, holder, () =>
        cancelProcessing(api.pool, config, batchId, jobId, randomUUID(), {
          expected_revision: queued.revision,
          attempt_id: queued.attempt,
        }),
      )
      const cancelled = await job(fixture, jobId)
      assert.strictEqual(cancelled.state, 'cancelled')
      // The session worker settles a cancelled attempt's session so (`settle` in
      // `agents/session/session-runner.service.ts`); no worker runs here.
      await fixture.db.pool.query(
        "UPDATE agent_session SET session_state='cancelled' WHERE attempt_id=$1",
        [cancelled.attempt],
      )

      const replaced = await waitsForLane(fixture, holder, () =>
        replaceSession(api.pool, config, batchId, jobId, randomUUID(), {
          ...revision,
          expected_revision: cancelled.revision,
          attempt_id: cancelled.attempt,
        }),
      )
      await receiptAttempts(fixture, replaced)
      const fresh = await job(fixture, jobId)
      assert.strictEqual(fresh.state, 'queued')
      assert.notStrictEqual(fresh.attempt, cancelled.attempt)
    } finally {
      await release(holder)
    }
  })

  test("another actor's lane holds up nothing", async (t) => {
    const { fixture, batchId, lot } = await formedBatch(t)
    const { id: lotId } = await lot('led 0603 red')
    const holder = await fixture.api.pool.connect()
    try {
      const other = randomUUID()
      await fixture.db.pool.query('INSERT INTO operator VALUES ($1,$2,$3)', [
        other,
        'development',
        `fixture-${other}`,
      ])
      // The other lane is committed first, so a lock on every lane would find it held.
      await lockLane(holder, other)
      await holder.query('BEGIN')
      await lockLane(holder, other)

      const started = await startProcessing(
        fixture.api.pool,
        fixture.config,
        batchId,
        randomUUID(),
        {
          schema_version: 'bench-intake-processing/1',
          expected_capture_revision: await captureRevision(fixture, batchId),
          subject_ids: [lotId],
          stages: ['research'],
        },
      )

      assert.lengthOf((started as ProcessingReceiptDto).job_ids, 1)
    } finally {
      await release(holder)
    }
  })

  test('the grant that lets the API role lock a lane lets no role change it', async () => {
    const fixture = await processingFixture({ autoStart: false })
    const client = await fixture.api.pool.connect()
    try {
      await lockLane(client, fixture.identity.actor)
      for (const pool of [fixture.api.pool, fixture.db.pool]) {
        await expect(
          pool.query('UPDATE processing_lane SET actor_id=actor_id'),
        ).rejects.toMatchObject({ code: '23000', message: 'immutable_authority' })
      }
    } finally {
      await release(client)
      await fixture.dispose()
    }
  })
})
