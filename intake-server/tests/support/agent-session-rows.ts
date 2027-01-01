import { randomUUID } from 'node:crypto'
import type {
  AgentSessionQueryDto,
  ProcessingStateDto,
  SessionStateDto,
} from '@invimport/contracts'

import { transaction } from '#/db/database.ts'
import { leadSession, lotSession } from './sessions.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'
import type { Fixture } from './lot-pipeline.ts'

export type Capture = Awaited<ReturnType<Fixture['seedCapture']>>

/** One attempt of a chain: the attempt states it passes through, and its session's last state. */
export type Step = { path: ProcessingStateDto[]; session: SessionStateDto }

export const failedStep: Step = { path: ['running', 'failed'], session: 'failed' }

/**
 * A job and its attempts, oldest first; the last is the job's current attempt. With no lot it is
 * the batch's Examine lead, which waits for no Match outcome.
 */
export async function sessionChain(
  f: Fixture,
  capture: Capture,
  lot: { id: string } | null,
  steps: Step[],
  stage: 'research' | 'images' = 'research',
) {
  const first = lot
    ? await lotSession(f, capture, lot, { state: 'queued', stage })
    : await leadSession(f, capture, { state: 'queued' })
  const attempts = [first.attempt]
  for (let number = 2; number <= steps.length; number++) {
    const attemptId = randomUUID()
    const commandId = randomUUID()
    await f.db.pool.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       SELECT $1,actor_id,target_id,target_context_id,kind,handler_version,$2,queue_name,payload_bytes,payload_digest
         FROM command WHERE id=$3`,
      [commandId, `processing:${attemptId}`, first.command],
    )
    await f.db.pool.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       SELECT $1,batch_id,job_id,$2,input_id,profile_id,$3,channel_digest,'queued'
         FROM processing_attempt WHERE id=$4`,
      [attemptId, number, commandId, first.attempt],
    )
    await f.db.pool.query(
      "INSERT INTO agent_session(attempt_id,session_state,session_lineage_id) VALUES($1,'queued',$2)",
      [attemptId, first.job],
    )
    attempts.push(attemptId)
  }
  for (const [index, step] of steps.entries()) {
    for (const state of step.path) {
      await f.db.pool.query('UPDATE processing_attempt SET state=$2 WHERE id=$1', [
        attempts[index],
        state,
      ])
    }
    await f.db.pool.query('UPDATE agent_session SET session_state=$2 WHERE attempt_id=$1', [
      attempts[index],
      step.session,
    ])
  }
  const current = attempts.at(-1)!
  await f.db.pool.query(
    'UPDATE processing_job SET current_attempt_id=$2,state=(SELECT state FROM processing_attempt WHERE id=$2) WHERE id=$1',
    [first.job, current],
  )
  return { job: first.job, attempts, current }
}

/**
 * Finished sessions on new lots of the batch, two steps a lot; the newest is queued last.
 * Seeds one real template lot and session, then clones the remaining rows in one bulk SQL
 * transaction so paging tests don't pay hundreds of sequential round trips. Cloned attempts
 * share the first lot's `input_id` and are for paging and count fillers only.
 */
export async function finishedSessions(f: Fixture, capture: Capture, count: number) {
  if (count <= 0) {
    return []
  }
  await capture.edit({
    kind: 'add_lot',
    label: 'Filler 0',
    note: 'Finished earlier.',
    part_subject_id: null,
  })
  const firstLot = capture.batch.lots.find((candidate) => candidate.label === 'Filler 0')!
  const first = await sessionChain(
    f,
    capture,
    firstLot,
    [{ path: ['running', 'ready'], session: 'finished' }],
    'research',
  )
  const sessions = [first]
  if (count === 1) {
    return sessions
  }

  const extraLotsNeeded = Math.ceil(count / 2) - 1
  const lotIds = [firstLot.id, ...Array.from({ length: extraLotsNeeded }, () => randomUUID())]
  const lotKeys = Array.from({ length: extraLotsNeeded }, () => randomUUID())
  const lotLabels = Array.from({ length: extraLotsNeeded }, (_, index) => `Filler ${index + 1}`)
  const jobIds: string[] = []
  const attemptIds: string[] = []
  const commandIds: string[] = []
  const subjectIds: string[] = []
  const stages: ('research' | 'images')[] = []
  const offsets: number[] = []
  for (let index = 1; index < count; index++) {
    const jobId = randomUUID()
    const attemptId = randomUUID()
    jobIds.push(jobId)
    attemptIds.push(attemptId)
    commandIds.push(randomUUID())
    subjectIds.push(lotIds[Math.floor(index / 2)])
    stages.push(index % 2 === 0 ? 'research' : 'images')
    offsets.push(index)
    sessions.push({ job: jobId, attempts: [attemptId], current: attemptId })
  }

  await transaction(f.db.pool, async (client) => {
    if (extraLotsNeeded > 0) {
      const extraLotIds = lotIds.slice(1)
      await client.query(
        `INSERT INTO capture_subject(batch_id,id,kind,label,revision)
         SELECT s.batch_id, t.id, s.kind, t.label, s.revision
           FROM capture_subject s
           CROSS JOIN unnest($2::uuid[], $3::text[]) AS t(id, label)
          WHERE s.id = $1`,
        [firstLot.id, extraLotIds, lotLabels],
      )
      await client.query(
        `INSERT INTO capture_lot(batch_id,id,kind,source_id,contribution_key,part_subject_id,origin,operator_edited,reexamine,observation_set_version,changed_revision)
         SELECT l.batch_id, t.id, l.kind, l.source_id, t.contribution_key, NULL, l.origin, l.operator_edited, l.reexamine, l.observation_set_version, l.changed_revision
           FROM capture_lot l
           CROSS JOIN unnest($2::uuid[], $3::uuid[]) AS t(id, contribution_key)
          WHERE l.id = $1`,
        [firstLot.id, extraLotIds, lotKeys],
      )
    }
    const templateCommand = (
      await client.query<{ command_id: string }>(
        'SELECT command_id FROM processing_attempt WHERE id=$1',
        [first.current],
      )
    ).rows[0].command_id
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       SELECT t.command_id, c.actor_id, c.target_id, c.target_context_id, c.kind, c.handler_version, 'processing:' || t.attempt_id, c.queue_name, c.payload_bytes, c.payload_digest
         FROM command c
         CROSS JOIN unnest($2::uuid[], $3::uuid[]) AS t(command_id, attempt_id)
        WHERE c.id = $1`,
      [templateCommand, commandIds, attemptIds],
    )
    await client.query(
      `INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state)
       SELECT t.job_id, j.batch_id, t.subject_id, t.stage, t.attempt_id, 'queued'
         FROM processing_job j
         CROSS JOIN unnest($2::uuid[], $3::uuid[], $4::text[], $5::uuid[]) AS t(job_id, subject_id, stage, attempt_id)
        WHERE j.id = $1`,
      [first.job, jobIds, subjectIds, stages, attemptIds],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       SELECT t.attempt_id, a.batch_id, t.job_id, 1, a.input_id, a.profile_id, t.command_id, a.channel_digest, 'queued'
         FROM processing_attempt a
         CROSS JOIN unnest($2::uuid[], $3::uuid[], $4::uuid[]) AS t(attempt_id, job_id, command_id)
        WHERE a.id = $1`,
      [first.current, attemptIds, jobIds, commandIds],
    )
    await client.query(
      `INSERT INTO agent_session(attempt_id,session_state,session_lineage_id,queued_at)
       SELECT t.attempt_id, 'finished', t.job_id, s.queued_at + (t.offset_ms * interval '1 millisecond')
         FROM agent_session s
         CROSS JOIN unnest($2::uuid[], $3::uuid[], $4::int[]) AS t(attempt_id, job_id, offset_ms)
        WHERE s.attempt_id = $1`,
      [first.current, attemptIds, jobIds, offsets],
    )
    await client.query("UPDATE processing_attempt SET state='running' WHERE id = ANY($1::uuid[])", [
      attemptIds,
    ])
    await client.query("UPDATE processing_attempt SET state='ready' WHERE id = ANY($1::uuid[])", [
      attemptIds,
    ])
    await client.query("UPDATE processing_job SET state='ready' WHERE id = ANY($1::uuid[])", [
      jobIds,
    ])
  })
  return sessions
}

export async function holdSlot(f: Fixture, attemptId: string, index = 0) {
  await f.db.pool.query(
    `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at) VALUES($1,$2,$3,now())
     ON CONFLICT (actor_id,slot_index) DO UPDATE SET attempt_id=excluded.attempt_id,claimed_at=now()`,
    [f.identity.actor, index, attemptId],
  )
}

export async function list(f: Fixture, query: AgentSessionQueryDto = {}) {
  return listAgentSessions(f.api.pool, f.config, query)
}
