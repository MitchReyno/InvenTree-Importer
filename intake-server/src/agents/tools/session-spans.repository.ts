import type { PoolClient } from 'pg'

/**
 * The parts lots had in sessions (`processing_attempt_lot`), each with the time it ended. A part
 * left unended, as a failed session Start fresh replaced leaves it, ends when the lot's next part
 * began. `jobs` is a SQL expression yielding the job IDs whose parts are needed.
 */
export function sessionSpans(jobs: string) {
  return `SELECT m.attempt_id, m.job_id, m.joined_at,
          COALESCE(m.ended_at, lead(m.joined_at) OVER (PARTITION BY m.job_id ORDER BY m.joined_at),
                   'infinity') AS until
     FROM public.processing_attempt_lot m
    WHERE m.job_id IN (${jobs})`
}

/**
 * Holds when a lot's own inbox item, created at `created`, belongs to session `attempt`: it came
 * before that session's part ended and after every earlier part of the lot ended, so an item sent
 * while the lot waited belongs to the next session. `spans` names a relation of `sessionSpans`.
 */
export function ownItemInSession(spans: string, job: string, attempt: string, created: string) {
  return `EXISTS (
    SELECT 1 FROM ${spans} w
     WHERE w.attempt_id=${attempt} AND w.job_id=${job} AND ${created} < w.until
       AND NOT EXISTS (
         SELECT 1 FROM ${spans} o
          WHERE o.job_id=${job} AND o.joined_at < w.joined_at AND ${created} < o.until))`
}

export function selectItemInSession(
  client: PoolClient,
  jobId: string,
  attemptId: string,
  createdAt: Date,
) {
  return client.query<{ held: boolean }>(
    `WITH spans AS (${sessionSpans('$1::uuid')})
     SELECT ${ownItemInSession('spans', '$1::uuid', '$2::uuid', '$3::timestamptz')} AS held`,
    [jobId, attemptId, createdAt],
  )
}
