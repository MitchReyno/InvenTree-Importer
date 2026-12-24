/** Batches formed into lot groups, and the lots' queue entries, with no child process. */

import { formedBatch, type Fixture } from './lot-pipeline.ts'
import { transaction } from '#/db/database.ts'
import { queueLotWork } from '#/processing/lot-work.service.ts'

const THREE_LOTS = '16 MHz crystal; LED 0603 red ×500; 1N4148 diode reel'

/** The lot jobs of a stage with the attempt holding each, and its group's lineage. */
export async function stageJobs(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
  const rows = await fixture.db.pool.query<{
    job_id: string
    lot_id: string
    state: string
    attempt_id: string | null
    lineage_id: string | null
    membership: string | null
  }>(
    `SELECT j.id AS job_id, j.subject_id AS lot_id, j.state, j.current_attempt_id AS attempt_id,
     g.lineage_id, m.state AS membership
   FROM processing_job j
   LEFT JOIN processing_lot_group g ON g.attempt_id=j.current_attempt_id
   LEFT JOIN processing_attempt_lot m ON m.attempt_id=j.current_attempt_id AND m.job_id=j.id
   WHERE j.batch_id=$1 AND j.stage=$2 ORDER BY j.unclaimed_since NULLS LAST, j.id`,
    [batchId, stage],
  )
  return rows.rows
}

export async function groupBatch(
  t: Parameters<typeof formedBatch>[0],
  lotsPerSession: { research: number; images: number },
) {
  return formedBatch(t, { stageInputs: true, note: THREE_LOTS, lotsPerSession })
}

/** Requeues a lot stage as a release does, through the production path. */
export async function requeueLot(fixture: Fixture, batchId: string, jobId: string) {
  await transaction(fixture.writer.pool, async (client) => {
    const job = await client.query<{
      id: string
      subject_id: string
      stage: 'research' | 'images'
    }>('SELECT id, subject_id, stage FROM processing_job WHERE id=$1 FOR UPDATE', [jobId])
    await queueLotWork(client, fixture.config, batchId, job.rows[0], { requeue: true })
  })
}
