import { briefFailures } from '#/db/brief-failures.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { log } from '#/events/log.ts'
import { sleep } from '#/time/clock.ts'

/** How often a running turn's attempt is read. */
const CANCEL_POLL_MS = 500
/** Longer than the pool's connection and statement timeouts together, which a stalled socket escapes. */
const READ_LIMIT_MS = 10_000

/** A read no reply came to. Its code is a socket timeout's, so it counts as a brief failure. */
class AttemptReadStalled extends IntakeError {
  readonly code = 'ETIMEDOUT'
}

/** The session's attempt as read, or no row. */
type AttemptRead = () => Promise<readonly { state: string }[]>

function isRunning(rows: Awaited<ReturnType<AttemptRead>>) {
  return rows[0]?.state === 'running'
}

/**
 * The read, failing once it has waited `READ_LIMIT_MS`. The next call waits on a read that is still
 * out instead of starting another, so a stalled database holds one connection. Of what comes too late,
 * only `running` can have changed since, so only that is read again.
 */
function limitedRead(read: AttemptRead, signal: AbortSignal): AttemptRead {
  let out: { answer: ReturnType<AttemptRead>; late: boolean } | undefined
  return async () => {
    const answered = new AbortController()
    const limit = sleep(READ_LIMIT_MS, { signal: AbortSignal.any([signal, answered.signal]) }).then(
      () => 'stalled' as const,
    )
    try {
      for (;;) {
        out ??= { answer: read(), late: false }
        const current = out
        const rows = await Promise.race([current.answer, limit]).catch((error: unknown) => {
          out = undefined
          throw error
        })
        if (rows === 'stalled') {
          current.late = true
          throw new AttemptReadStalled('attempt_read_stalled')
        }
        out = undefined
        if (!current.late || !isRunning(rows)) {
          return rows
        }
      }
    } finally {
      answered.abort()
    }
  }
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
  const limited = limitedRead(read, signal)
  while (!signal.aborted) {
    await sleep(CANCEL_POLL_MS, { signal }).catch(() => undefined)
    if (signal.aborted) {
      return
    }
    try {
      const rows = await reads.attempt(limited)
      if (rows && !isRunning(rows)) {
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
