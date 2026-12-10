import type { PoolClient } from 'pg'
import { CRASHED_TURN_LIMIT, type SessionStateDto } from '@invimport/contracts'

/** Settled states that end a crash streak: the turn ran and the session can go on from it. */
const CLEAN_SETTLEMENTS = new Set<SessionStateDto>(['finished', 'waiting_input', 'queued'])

/**
 * `agent_session.crash_streak` after a turn that ran settles in `state`, in the settlement's own
 * transaction: an interruption adds one, a clean settlement clears it, and any other outcome
 * leaves it. A requeued admission timeout or unstarted turn is not a settlement and never calls
 * this, so neither can end a streak; nor can a failure diagnostic that wasn't kept.
 */
export function crashStreakAfter(state: SessionStateDto, streak: number) {
  if (state === 'interrupted') {
    return streak + 1
  }
  return CLEAN_SETTLEMENTS.has(state) ? 0 : streak
}

/**
 * Whether the `agent_session` row named by `session` (a table name or alias) is crash-limited: its
 * last `CRASHED_TURN_LIMIT` settled turns ended interrupted. A crash-limited session is
 * `interrupted`, since a streak ends only in a settlement; the sweep never queues it again
 * (`resumeOwed`, the sweep's pages), and its continuation is Start fresh.
 */
export function crashLimitSql(session: string) {
  return `(${session}.crash_streak >= ${CRASHED_TURN_LIMIT})`
}

/** Whether the attempt's session is crash-limited (`crashLimitSql`). */
export async function crashLimited(client: PoolClient, attemptId: string) {
  const rows = await client.query<{ limited: boolean }>(
    `SELECT ${crashLimitSql('s')} AS limited FROM public.agent_session s WHERE s.attempt_id = $1`,
    [attemptId],
  )
  return rows.rows[0]?.limited === true
}
