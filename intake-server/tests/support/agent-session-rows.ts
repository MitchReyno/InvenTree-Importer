import { randomUUID } from 'node:crypto'
import type {
  AgentSessionQueryDto,
  ProcessingStateDto,
  SessionStateDto,
} from '@invimport/contracts'
import { processingFixture } from './processing.ts'
import { leadSession, lotSession } from './sessions.ts'
import { listAgentSessions } from '#/agents/session/sessions.service.ts'

export type Fixture = Awaited<ReturnType<typeof processingFixture>>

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

/** Finished sessions on new lots of the batch, two steps a lot; the newest is queued last. */
export async function finishedSessions(f: Fixture, capture: Capture, count: number) {
  const sessions = []
  for (let index = 0; sessions.length < count; index++) {
    await capture.edit({
      kind: 'add_lot',
      label: `Filler ${index}`,
      note: 'Finished earlier.',
      part_subject_id: null,
    })
    const lot = capture.batch.lots.find((candidate) => candidate.label === `Filler ${index}`)!
    for (const stage of ['research', 'images'] as const) {
      if (sessions.length < count) {
        sessions.push(
          await sessionChain(
            f,
            capture,
            lot,
            [{ path: ['running', 'ready'], session: 'finished' }],
            stage,
          ),
        )
      }
    }
  }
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
