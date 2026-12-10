import type { PoolClient } from 'pg'
import { CRASHED_TURN_LIMIT } from '@invimport/contracts'

/**
 * Whether the `agent_session` row named by `session` (a table name or alias) is crash-limited: a
 * retained failure for each of its last `CRASHED_TURN_LIMIT` turns. A turn that finished, or a
 * startup timeout the runner requeued, has no failure row and breaks the run; a fresh attempt
 * starts with none. Of the states the sweep wakes, only `interrupted` can end a failed turn, so the
 * sweep never queues such a session again (`resumeOwed`, the sweep's waiting page), and its
 * continuation is Start fresh.
 */
export function crashLimitSql(session: string) {
  // A failure row is never above the turn count, and there is one per turn at most.
  return `((SELECT count(*) FROM public.agent_session_failure crashed
             WHERE crashed.attempt_id = ${session}.attempt_id
               AND crashed.turn_count > ${session}.turn_count - ${CRASHED_TURN_LIMIT})
           >= ${CRASHED_TURN_LIMIT})`
}

/** Whether the attempt's session is crash-limited (`crashLimitSql`). */
export async function crashLimited(client: PoolClient, attemptId: string) {
  const rows = await client.query<{ limited: boolean }>(
    `SELECT ${crashLimitSql('s')} AS limited FROM public.agent_session s WHERE s.attempt_id = $1`,
    [attemptId],
  )
  return rows.rows[0]?.limited === true
}
