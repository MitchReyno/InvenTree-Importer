import { failureRun } from '#/events/failure-run.ts'
import { clock } from '#/time/clock.ts'

/** Node socket failures: the database or the path to it is down for now. */
const SOCKET_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
])

/**
 * PostgreSQL states that usually pass by themselves:
 * - connection exceptions (class 08);
 * - insufficient resources (class 53), such as too many connections or a full disk;
 * - a serialization failure or deadlock (40001, 40P01);
 * - the server shutting down or starting (57P01–57P03), or an idle session ended (57P05);
 * - a statement cancelled or over `statement_timeout` (57014) and a session idle in a transaction
 *   past `idle_in_transaction_session_timeout` (25P03), both set on every pool by `database.ts`;
 * - a lock not available (55P03), which a lock timeout or `NOWAIT` raises.
 */
const BRIEF_SQLSTATE = /^(08[0-9A-Z]{3}|53[0-9A-Z]{3}|40001|40P01|57P0[1235]|57014|25P03|55P03)$/

/** node-postgres's own messages for a connection it lost or could not open in time. */
const LOST_CONNECTION_MESSAGES = new Set([
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
  // The next statement on a client whose connection dropped between two of them.
  'Client has encountered a connection error and is not queryable',
])

/** Whether an error is a database timeout, lost connection or conflict that trying again may pass. */
export function isBriefDatabaseFailure(error: unknown) {
  if (!(error instanceof Error)) {
    return false
  }
  const code = (error as { code?: unknown }).code
  return (
    (typeof code === 'string' && (SOCKET_CODES.has(code) || BRIEF_SQLSTATE.test(code))) ||
    LOST_CONNECTION_MESSAGES.has(error.message)
  )
}

/**
 * Failures last once there have been this many in a row over at least this long. Both, so neither
 * a quick burst of refused connections nor two slow failures far apart counts as lasting.
 */
export const LASTING_FAILURES = 5
export const LASTING_FAILURE_MS = 60_000

export interface BriefFailures {
  /**
   * Runs the work, or answers `undefined` when it failed briefly. Rejects with any other failure
   * at once, and with a brief one once such failures last. The work must be safe to run again
   * after a failure that hid its commit.
   */
  attempt<T>(work: () => Promise<T>): Promise<T | undefined>
}

/**
 * The rule for polled database work that a brief timeout or lost connection must not end: the
 * caller's next poll is the retry. Each piece of work keeps its own, and a run of failures is
 * logged as `failureRun` logs it, with `fields`.
 */
export function briefFailures(
  events: { failed: string; recovered: string },
  fields: Record<string, unknown> = {},
): BriefFailures {
  const run = failureRun(events)
  let failures = 0
  let firstAt = 0
  return {
    async attempt(work) {
      try {
        const result = await work()
        failures = 0
        run.succeeded(fields)
        return result
      } catch (error) {
        if (!isBriefDatabaseFailure(error)) {
          throw error
        }
        const now = clock.now()
        if (failures === 0) {
          firstAt = now
        }
        failures += 1
        if (failures >= LASTING_FAILURES && now - firstAt >= LASTING_FAILURE_MS) {
          throw error
        }
        run.failed({ ...fields, error })
        return undefined
      }
    },
  }
}
