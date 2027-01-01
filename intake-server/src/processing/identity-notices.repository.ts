import type { PoolClient } from 'pg'
import type { StaleReason } from '#/processing/model.ts'
import { readsStaleSql } from './inputs.repository.ts'
import { lotOutputsSql } from './kept-outputs.repository.ts'

/** A lot a group session holds, with the job and input of its part in the group. */
export interface HeldLot {
  lot_id: string
  job_id: string
  attempt_id: string
  group_lineage: string
  manifest_bytes: Buffer
  manifest_digest: Buffer
  started: boolean
}

/** Every lot a group session holds in a batch, or one lot; none in an archived batch. */
export function selectHeldLots(client: PoolClient, where: { batchId: string } | { lotId: string }) {
  return client.query<HeldLot>(
    `SELECT j.subject_id AS lot_id, j.id AS job_id, m.attempt_id, g.lineage_id AS group_lineage,
       i.manifest_bytes, i.manifest_digest, COALESCE(s.turn_count,0)>0 AS started
     FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
     JOIN public.processing_lot_group g ON g.attempt_id=m.attempt_id
     JOIN public.processing_input i ON i.id=m.input_id
     JOIN public.capture_batch b ON b.id=j.batch_id AND NOT b.archived
     LEFT JOIN public.agent_session s ON s.attempt_id=m.attempt_id
     WHERE m.state='active' AND ($1::uuid IS NULL OR j.batch_id=$1)
       AND ($2::uuid IS NULL OR j.subject_id=$2)
     ORDER BY j.subject_id, j.stage`,
    ['batchId' in where ? where.batchId : null, 'lotId' in where ? where.lotId : null],
  )
}

/**
 * The lot job's outputs its session must decide on: for each kind, the newest it published for the
 * lot, when it doesn't hold under the lot's outcome and identity revision now. One nothing
 * marked stale was published under an identity or outcome replaced since.
 */
export function selectOutputsToDecide(client: PoolClient, jobId: string, lotId: string) {
  return client.query<{ id: string; kind: string; reason: StaleReason }>(
    `WITH outputs AS (${lotOutputsSql('$1', '$2')})
     SELECT newest.id, newest.kind, newest.reason
     FROM (SELECT DISTINCT ON (o.kind) o.* FROM outputs o ORDER BY o.kind, o.age) newest
     WHERE ${readsStaleSql('ARRAY[newest.id]')}
     ORDER BY newest.kind`,
    [jobId, lotId],
  )
}
