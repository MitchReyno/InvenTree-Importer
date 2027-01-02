import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { HandAnswerDto } from '@invimport/contracts'

export interface HandRecordRow {
  change_key: string
  sequence: string
  /** Null where the answer before it was taken back. */
  answer: HandAnswerDto | null
  created_at: Date
}

/** Its time is the statement's own, since the run's lock may have been waited for. */
export function insertHandRecord(
  client: PoolClient,
  row: Pick<HandRecordRow, 'change_key' | 'sequence' | 'answer'> & {
    runId: string
    actorId: string
  },
) {
  return client.query(
    `INSERT INTO public.manual_hand_record
       (id, run_id, change_key, sequence, answer, actor_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp())`,
    [randomUUID(), row.runId, row.change_key, row.sequence, row.answer, row.actorId],
  )
}

/** The latest row of each of these steps of a round, one that took its answer back included. */
export function selectLatestHandRecords(
  client: PoolClient,
  runId: string,
  changeKeys: readonly string[],
) {
  return client.query<HandRecordRow>(
    `SELECT DISTINCT ON (change_key) change_key, sequence::text, answer, created_at
     FROM public.manual_hand_record
     WHERE run_id = $1 AND change_key = ANY($2::text[])
     ORDER BY change_key, sequence DESC`,
    [runId, changeKeys],
  )
}
