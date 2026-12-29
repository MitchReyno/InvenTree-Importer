import type { Pool } from 'pg'
import { briefFailures } from '#/db/brief-failures.ts'
import { queryWithin } from '#/db/database.ts'
import { log } from '#/events/log.ts'
import { watchedAttemptState } from '#/processing/reads.service.ts'
import { sleep } from '#/time/clock.ts'

/** How often a running turn's attempt is read. */
const CANCEL_POLL_MS = 500
/** Past the server's `statement_timeout`, which a stalled connection never reports. */
const ANSWER_LIMIT_MS = 7_000

/** The session's attempt as read, or no row. */
type AttemptRead = () => Promise<readonly { state: string }[]>

/** The attempt's state, read on a connection given up when no answer comes. */
export function readAttempt(pool: Pool, attemptId: string) {
  return queryWithin(pool, ANSWER_LIMIT_MS, (client) => watchedAttemptState(client, attemptId))
}

/**
 * Stops the turn once its attempt is no longer running, for example after a cancel. A read that
 * failed briefly is left for the next poll. Once the state can't be read, because such failures
 * last or for any other reason, the turn stops with that error: it may have been cancelled.
 */
export async function watchAttempt(
  attemptId: string,
  read: AttemptRead,
  signal: AbortSignal,
  stop: (unreadable?: { error: unknown }) => void,
) {
  const reads = briefFailures(
    { failed: 'session_attempt_read_retrying', recovered: 'session_attempt_read_recovered' },
    { attempt_id: attemptId },
  )
  while (!signal.aborted) {
    await sleep(CANCEL_POLL_MS, { signal }).catch(() => undefined)
    if (signal.aborted) {
      return
    }
    try {
      const rows = await reads.attempt(read)
      if (rows && rows[0]?.state !== 'running') {
        stop()
      }
    } catch (error) {
      if (!signal.aborted) {
        log.warn({ event: 'session_attempt_unreadable', attempt_id: attemptId, error })
        stop({ error })
      }
    }
  }
}
