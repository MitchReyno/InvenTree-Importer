import type { Pool, PoolClient } from 'pg'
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
 * Moves the attempt's crash streak on by the state its turn committed (`crashStreakAfter`), in the
 * transaction that committed it: settlement, and a recovery that interrupts a lost worker's turn.
 * Pass the state `setSessionState` returned, so a turn committed `cancelled` leaves the streak.
 */
export async function recordCrashStreak(
  client: PoolClient,
  attemptId: string,
  committed: SessionStateDto,
) {
  const rows = await client.query<{ crash_streak: number }>(
    'SELECT crash_streak FROM public.agent_session WHERE attempt_id=$1 FOR UPDATE',
    [attemptId],
  )
  const streak = rows.rows[0]?.crash_streak
  if (streak === undefined) {
    return
  }
  await client.query('UPDATE public.agent_session SET crash_streak=$2 WHERE attempt_id=$1', [
    attemptId,
    crashStreakAfter(committed, streak),
  ])
}

/**
 * Whether the `agent_session` row named by `session` (a table name or alias) is crash-limited: its
 * last `CRASHED_TURN_LIMIT` settled turns ended interrupted. A live crash-limited session is
 * `interrupted`, since only a clean settlement ends a streak; one cancelled after the limit keeps
 * its streak, which readers may evaluate but act on only for `interrupted`. The sweep never
 * queues a crash-limited session again (`resumeOwed`, the sweep's pages), and its continuation is
 * Start fresh.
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

/**
 * Whether this connection's role may write the crash streak. A coordinator role granted before
 * the streak was added can't, and every settlement and worker-loss recovery it made (all but
 * the early requeues) would be refused.
 */
export async function crashStreakWritable(client: Pool | PoolClient) {
  const granted = await client.query<{ writable: boolean }>(
    `SELECT has_column_privilege('public.agent_session','crash_streak','UPDATE') AS writable`,
  )
  return granted.rows[0]?.writable === true
}

/**
 * Refuses a worker's start, naming why (`session_role_grants_stale`), when its role can't write the
 * crash streak. Both worker entrypoints call it before they recover held capacity or claim
 * anything, since that recovery interrupts sessions and writes the streak.
 */
export async function requireSessionRoleGrants(client: Pool | PoolClient) {
  if (!(await crashStreakWritable(client))) {
    throw new Error('session_role_grants_stale')
  }
}
