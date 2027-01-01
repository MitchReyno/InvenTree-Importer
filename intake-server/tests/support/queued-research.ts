/** A batch's Research jobs in the claim's queue: reading them, queueing one again, ageing its wait, giving its lot photos, claiming. */

import { createHash, randomUUID } from 'node:crypto'
import { assert } from 'vitest'
import { appendEvent } from '#/db/authority.ts'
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
 * A photo as its upload leaves it, not decoded and linked to nothing. `decoded` settles it as the
 * media worker does (`src/media/worker.service.ts`), event included.
 */
export async function seedUndecodedPhoto(fixture: Fixture, batchId: string) {
  const { pool } = fixture.db
  const ids = { evidence: randomUUID(), version: randomUUID(), decode: randomUUID() }
  const digest = createHash('sha256').update(ids.version).digest()
  const { actor } = fixture.identity
  await pool.query('INSERT INTO media_blob(digest,byte_size) VALUES($1,64)', [digest])
  await pool.query(
    "INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES($1,$2,'Photo',$3)",
    [ids.evidence, batchId, actor],
  )
  await pool.query(
    `INSERT INTO media_version(id,batch_id,evidence_id,kind,blob_digest,media_type,actor_id)
     VALUES($1,$2,$3,'original',$4,'image/png',$5)`,
    [ids.version, batchId, ids.evidence, digest, actor],
  )
  await pool.query(
    "INSERT INTO media_decode_command(id,batch_id,version_id,build) VALUES($1,$2,$3,'observation-fixture/1')",
    [ids.decode, batchId, ids.version],
  )
  const decoded = () =>
    transaction(pool, async (client) => {
      await client.query(
        `INSERT INTO media_decode_result(command_id,state,decoder_build)
         VALUES($1,'ready','observation-fixture/1')`,
        [ids.decode],
      )
      await client.query(
        `INSERT INTO media_preview(id,batch_id,version_id,command_id,page,width,height,blob_digest)
         VALUES($1,$2,$3,$4,1,10,10,$5)`,
        [randomUUID(), batchId, ids.version, ids.decode, digest],
      )
      const { rows } = await client.query<{ stream_id: string }>(
        'SELECT stream_id FROM capture_batch WHERE id=$1',
        [batchId],
      )
      await appendEvent(client, rows[0].stream_id, 'media_prepared', {
        batch_id: batchId,
        version_id: ids.version,
        state: 'ready',
      })
    })
  return { evidence: ids.evidence, decoded }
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
      looks: runs.looks,
      settle: { ...runs.settle, failed },
      claim: { ...runs.claim, failed },
      restart: { ...runs.restart, failed },
    },
    pacing,
  )
}
