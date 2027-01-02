import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { processingActivity, processingSummary } from '#/processing/read.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { ownedProcessingFixture } from '#test/support/processing.ts'
import { leadSession } from '#test/support/sessions.ts'

useSystemClock()

describe('attempt-state repository', () => {
  test('a job says so when another handler version queued its first turn, until it has run one', async (t) => {
    const fixture = await ownedProcessingFixture(t)
    const queue = async (handlerVersion?: string) => {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture, { state: 'queued', handlerVersion })
      return { attempt: lead.attempt, batch: capture.batch.id }
    }
    const blocker = async ({ batch }: { batch: string }) => {
      const read = await fixture.http(`/batches/${batch}/processing`)
      const [job] = (read.value as ProcessingSnapshotDto).jobs
      assert.strictEqual(job.state, 'queued')
      // The batch list and the activity read each work it out again.
      const [summary, activity] = await transaction(fixture.api.pool, async (client) => {
        const { snapshot } = await captureInTransaction(client, fixture.config, batch)
        return [
          await processingSummary(client, fixture.config, snapshot),
          await processingActivity(client, fixture.config),
        ] as const
      })
      const active = activity.jobs.find((each) => each.job_id === job.id)
      assert.ok(active)
      assert.deepEqual(
        [summary.jobs[0].blocked_code, active.blocked_code],
        [job.blocked_code, job.blocked_code],
      )
      return job.blocked_code ?? null
    }
    const old = await queue('processing/4')
    const current = await queue()

    assert.strictEqual(await blocker(old), 'worker_version_conflict')
    assert.isNull(await blocker(current))

    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      old.attempt,
    ])
    assert.isNull(await blocker(old))
  })
})
