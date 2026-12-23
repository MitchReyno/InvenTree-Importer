/** A batch's Research jobs in the claim's queue: reading them, queueing one again, ageing its wait. */

import { assert } from 'vitest'
import { transaction } from '#/db/database.ts'
import { queueLotWork } from '#/processing/lot-work.service.ts'
import type { Fixture } from './lot-pipeline.ts'

export async function researchJobs(fixture: Fixture, batchId: string) {
  const rows = await fixture.db.pool.query<{
    id: string
    subject_id: string
    state: string
    current_attempt_id: string | null
  }>(
    `SELECT id, subject_id, state, current_attempt_id FROM processing_job
     WHERE batch_id=$1 AND stage='research' ORDER BY id`,
    [batchId],
  )
  return rows.rows
}

export type ResearchJob = Awaited<ReturnType<typeof researchJobs>>[number]

/** Queues a lot's Research again, as Match or Start does. */
export async function requeue(
  fixture: Fixture,
  batchId: string,
  job: ResearchJob,
  stepText?: string,
) {
  await transaction(fixture.api.pool, (client) =>
    queueLotWork(
      client,
      fixture.config,
      batchId,
      { id: job.id, subject_id: job.subject_id, stage: 'research' },
      { requeue: true, ...(stepText === undefined ? {} : { step: { kept: stepText } }) },
    ),
  )
}

/** Moves the time a job joined the queue into the past. */
export async function waitedFor(fixture: Fixture, job: ResearchJob, ms: number) {
  const moved = await fixture.db.pool.query(
    `UPDATE processing_job SET unclaimed_since = now() - $2::double precision * interval '1 millisecond'
     WHERE id=$1 AND state='unclaimed'`,
    [job.id, ms],
  )
  assert.strictEqual(moved.rowCount, 1)
}
