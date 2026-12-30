/** A batch's Research jobs in the claim's queue: reading them, queueing one again, ageing its wait, giving its lot photos, claiming. */

import { randomUUID } from 'node:crypto'
import { assert } from 'vitest'
import { transaction } from '#/db/database.ts'
import {
  claimLotGroups,
  lotClaimRuns,
  type LotClaimPacing,
} from '#/processing/lot-claim.service.ts'
import { queueLotWork } from '#/processing/lot-work.service.ts'
import type { Fixture } from './lot-pipeline.ts'
import { seedPhoto } from './sessions.ts'

export function researchJobs(fixture: Fixture, batchId: string) {
  return stageJobs(fixture, batchId, 'research')
}

export async function stageJobs(fixture: Fixture, batchId: string, stage: 'research' | 'images') {
  const rows = await fixture.db.pool.query<{
    id: string
    subject_id: string
    stage: 'research' | 'images'
    state: string
    current_attempt_id: string | null
  }>(
    `SELECT id, subject_id, stage, state, current_attempt_id FROM processing_job
     WHERE batch_id=$1 AND stage=$2 ORDER BY id`,
    [batchId, stage],
  )
  return rows.rows
}

export type ResearchJob = Awaited<ReturnType<typeof researchJobs>>[number]

/** Queues a lot's Research (or Images) again, as Match or Start does. */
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
      { id: job.id, subject_id: job.subject_id, stage: job.stage },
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

/** Links `count` ready photos to the lot, each with a note of its own saying `text`; returns their IDs. */
export async function seedNotedPhotos(
  fixture: Fixture,
  batchId: string,
  lotId: string,
  { count, text }: { count: number; text: string },
) {
  const evidenceIds: string[] = []
  for (let index = 0; index < count; index += 1) {
    const photo = await seedPhoto(fixture, batchId, { width: 10, height: 10 })
    await fixture.db.pool.query(
      `INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id)
       VALUES($1,$2,$3,$4,true,1,$5)`,
      [randomUUID(), batchId, photo.evidence, lotId, fixture.identity.actor],
    )
    await fixture.db.pool.query(
      `INSERT INTO media_evidence_note(id,batch_id,evidence_id,revision,text,actor_id)
       VALUES($1,$2,$3,1,$4,$5)`,
      [randomUUID(), batchId, photo.evidence, text, fixture.identity.actor],
    )
    evidenceIds.push(photo.evidence)
  }
  return evidenceIds
}

/**
 * One claim pass, returning how many groups it sealed. The worker logs a pair that fails and goes
 * on, which looks the same as one that waits, so here the failure is thrown.
 */
export function claimPass(fixture: Fixture, pacing: LotClaimPacing) {
  const runs = lotClaimRuns()
  const failed = (_key: string, fields: { error?: unknown }) => {
    throw fields.error
  }
  return claimLotGroups(
    fixture.writer.pool,
    fixture.config,
    {
      settle: { ...runs.settle, failed },
      claim: { ...runs.claim, failed },
      restart: { ...runs.restart, failed },
    },
    pacing,
  )
}
