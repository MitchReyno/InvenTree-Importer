import type { ProcessingSnapshotDto } from '@invimport/contracts'
import type { Batch } from './lot-pipeline.ts'
import { processingOf, snapshotOf } from './batch-routes.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'

/** What Processing shows of one job: its state, and its outputs as current or stale, newest first. */
export interface ShownJob {
  state: string
  outputs: [id: string, standing: 'current' | 'stale'][]
}

/** Every job Processing lists, by ID. */
export async function shownJobs(batch: Pick<Batch, 'fixture' | 'batchId'>) {
  const { jobs } = await processingOf(batch.fixture, batch.batchId)
  return new Map(jobs.map((job) => [job.id, shownJob(job)]))
}

function shownJob(job: ProcessingSnapshotDto['jobs'][number]): ShownJob {
  return {
    state: job.state,
    outputs: job.proposals.map(({ id, currentness }) => [
      id,
      currentness?.state === 'stale' ? 'stale' : 'current',
    ]),
  }
}

/**
 * What the rule ("Outputs count by lot, not by attempt" in the `processing-agent-sessions` spec)
 * says each job shows, worked out from the stored rows alone; undefined for a job not listed.
 */
export async function ruledJobs({ fixture, batchId }: Pick<Batch, 'fixture' | 'batchId'>) {
  const { pool } = fixture.db
  const capture = await snapshotOf(fixture, batchId)
  const retired = new Set(capture.lots.filter((lot) => lot.retired).map((lot) => lot.id))
  const jobs = await pool.query<{
    id: string
    lot: string | null
    state: string
    attempt: string | null
    sessions: number
  }>(
    `SELECT j.id, j.subject_id AS lot, j.state, j.current_attempt_id AS attempt,
       (SELECT count(*)::int FROM processing_attempt_lot m WHERE m.job_id=j.id) AS sessions
     FROM processing_job j WHERE j.batch_id=$1`,
    [batchId],
  )
  // Joined afresh, so the order is not the one the read under test asks the database for.
  const outputs = await pool.query<{
    id: string
    job: string
    attempt: string
    joined: string
    sequence: string
    lot: string
    kind: string
    in_identity: boolean
    outcome: string | null
    question: string | null
  }>(
    `SELECT p.id, m.job_id AS job, p.attempt_id AS attempt, m.joined_at::text AS joined,
       s.sequence::text AS sequence, v->>'subject_id' AS lot, v->>'schema_version' AS kind,
       COALESCE(convert_from(k.identity_bytes,'UTF8')::jsonb->'amendments' ? p.id::text, false)
         AS in_identity,
       w.outcome, q.state AS question
     FROM processing_proposal p
     CROSS JOIN LATERAL (SELECT convert_from(p.value_bytes,'UTF8')::jsonb AS v) value
     JOIN processing_message s ON s.id=p.message_id
     JOIN processing_attempt_lot m ON m.attempt_id=p.attempt_id AND m.job_id=processing_proposal_job(p.id)
     LEFT JOIN processing_match k ON k.lot_id::text=v->>'subject_id'
     LEFT JOIN processing_identity_work_settlement w ON w.proposal_id=p.id
     LEFT JOIN processing_match_question q ON q.id=w.question_id`,
  )
  const facts = await transaction(pool, (client) => proposalCurrentnessFacts(client, batchId))
  const later = (a: (typeof outputs.rows)[number], b: (typeof outputs.rows)[number]) =>
    a.joined === b.joined ? Number(a.sequence) - Number(b.sequence) : a.joined < b.joined ? -1 : 1

  return new Map(
    jobs.rows.map((job): [string, ShownJob | undefined] => {
      const listed =
        job.attempt !== null ||
        job.state === 'unclaimed' ||
        (job.sessions > 0 && !retired.has(job.lot ?? ''))
      if (!listed) {
        return [job.id, undefined]
      }
      const own = outputs.rows.filter((row) => row.job === job.id)
      const shown = own
        .sort((a, b) => later(b, a))
        .flatMap((row): ShownJob['outputs'] => {
          const fresh = !facts.get(row.id)?.stale
          const here = row.attempt === job.attempt
          if (retired.has(row.lot)) {
            return here ? [[row.id, 'stale']] : []
          }
          if (row.kind === 'research-identity/1') {
            const kept = row.in_identity || row.outcome === null || row.question === 'open'
            return fresh && kept ? [[row.id, 'current']] : here ? [[row.id, 'stale']] : []
          }
          const replaced = own.some(
            (other) => other.lot === row.lot && other.kind === row.kind && later(other, row) > 0,
          )
          if (replaced) {
            return here ? [[row.id, 'stale']] : []
          }
          return [[row.id, fresh ? 'current' : 'stale']]
        })
      return [job.id, { state: job.state, outputs: shown }]
    }),
  )
}
