import { keyedFailureRun, type KeyedFailureRun } from '#/events/failure-run.ts'

/**
 * A wait on the writer check, which reads the server's version and then the token's user. The
 * queued dispatch records it and its round shows it.
 */
export type WriterWait =
  | 'server_version_unsupported'
  | 'server_version_unreadable'
  | 'writer_identity_changed'
  | 'writer_identity_unreadable'

/**
 * Why a dispatch is left unsettled for now. Each can pass by itself or be put right by the
 * operator, so the dispatch stays deliverable and is tried again. A lost database can't be
 * recorded in that database, so only a writer wait is; one lost after the claim leaves the
 * dispatch claimed, and the next attempt only inspects it. An attempt that sees the runner's stop
 * before its claim claims nothing; the runner that starts next tries again.
 */
export type DispatchWait = WriterWait | 'database_unavailable' | 'runner_stopping'

/** One attempt's outcome: wait and try again, or the dispatch's final result. */
export type DispatchAttempt<T> =
  { kind: 'waiting'; reason: DispatchWait } | { kind: 'decided'; result: T }

const WRITER_WAITS = new Set<string>([
  'server_version_unsupported',
  'server_version_unreadable',
  'writer_identity_changed',
  'writer_identity_unreadable',
] satisfies WriterWait[])

/** Whether `value` is a writer wait, the only reason a queued dispatch records. */
export function isWriterWait(value: unknown): value is WriterWait {
  return typeof value === 'string' && WRITER_WAITS.has(value)
}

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
 * PostgreSQL states that pass by themselves or that the operator puts right:
 * - connection exceptions (class 08) and a refused login (class 28), which a runner restarted with
 *   corrected configuration resumes;
 * - insufficient resources (class 53), such as too many connections or a full disk;
 * - a serialization failure or deadlock (40001, 40P01);
 * - the server shutting down or starting (57P01–57P03), or an idle session ended (57P05);
 * - a statement cancelled or over `statement_timeout` (57014) and a session idle in a transaction
 *   past `idle_in_transaction_session_timeout` (25P03), both set on every pool by `db/database.ts`;
 * - a lock not available (55P03), which a lock timeout or `NOWAIT` raises.
 * Anything else, such as a dropped database (57P04), an unknown commit (40003), a system or I/O
 * error (class 58) or an internal error (class XX), needs inspection and fails the dispatch.
 */
const TRANSIENT_SQLSTATE =
  /^(08[0-9A-Z]{3}|28[0-9A-Z]{3}|53[0-9A-Z]{3}|40001|40P01|57P0[1235]|57014|25P03|55P03)$/

/** node-postgres's own messages for a connection it lost or could not open in time. */
const LOST_CONNECTION_MESSAGES = new Set([
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'timeout exceeded when trying to connect',
])

/**
 * Sorts an attempt's failure: a wait, or `null` for one that won't pass by waiting. Only these
 * known cases wait; anything else is not assumed to pass.
 */
export function waitReason(error: unknown): DispatchWait | null {
  if (!(error instanceof Error)) {
    return null
  }
  if (isWriterWait(error.message)) {
    return error.message
  }
  const code = (error as { code?: unknown }).code
  const lostDatabase =
    (typeof code === 'string' && (SOCKET_CODES.has(code) || TRANSIENT_SQLSTATE.test(code))) ||
    LOST_CONNECTION_MESSAGES.has(error.message)
  return lostDatabase ? 'database_unavailable' : null
}

const FIRST_RETRY_MS = 2_000
export const LONGEST_RETRY_MS = 60_000

/** The pause after the given number of earlier waits: doubling from two seconds to a minute. */
export function retryDelayMs(waits: number) {
  const doublings = Math.min(waits, 5)
  return Math.min(FIRST_RETRY_MS * 2 ** doublings, LONGEST_RETRY_MS)
}

/**
 * Tries the dispatch until an attempt decides it, pausing between attempts. The runner passes a
 * durable step and a durable sleep, so a restart resumes the wait rather than dropping it.
 */
export async function dispatchWhenReady<T>(
  attempt: () => Promise<DispatchAttempt<T>>,
  wait: (ms: number) => Promise<void>,
  delayMs: (waits: number) => number = retryDelayMs,
): Promise<T> {
  for (let waits = 0; ; waits += 1) {
    const outcome = await attempt()
    if (outcome.kind === 'decided') {
      return outcome.result
    }
    await wait(delayMs(waits))
  }
}

/** The workflow engine's durable step and sleep, as `DBOS` provides them. */
export interface DurableRuntime {
  runStep<R>(step: () => Promise<R>, options: { name: string; retriesAllowed: boolean }): Promise<R>
  sleep(ms: number): Promise<void>
}

/** One record when a dispatch starts waiting and one when it stops, however long it waits. */
export function dispatchWaits(): KeyedFailureRun {
  return keyedFailureRun({
    failed: 'manual_dispatch_waiting',
    recovered: 'manual_dispatch_resumed',
  })
}

/**
 * Inside a workflow: each attempt is a recorded step and each pause a durable sleep, so a restart
 * replays the attempts already made and resumes the pause rather than starting again.
 */
export function durableDispatch<T>(
  runtime: DurableRuntime,
  workflowId: string,
  waits: KeyedFailureRun,
  attempt: () => Promise<DispatchAttempt<T>>,
  delayMs: (waits: number) => number = retryDelayMs,
): Promise<T> {
  const recorded = async () => {
    let outcome: DispatchAttempt<T>
    try {
      outcome = await runtime.runStep(attempt, {
        name: 'manualDispatchAttempt',
        retriesAllowed: false,
      })
    } catch (error) {
      waits.gone(workflowId)
      throw error
    }
    if (outcome.kind === 'waiting') {
      waits.failed(workflowId, { workflow_id: workflowId, reason: outcome.reason })
    } else {
      waits.succeeded(workflowId, { workflow_id: workflowId })
    }
    return outcome
  }

  return dispatchWhenReady(recorded, (ms) => runtime.sleep(ms), delayMs)
}

/**
 * Runs a process's `main`, then ends the process. A dispatch paused in `DBOS.sleep` keeps its
 * timer after DBOS stops, which would hold the process past its supervisor's grace; DBOS resumes
 * the pause at the next launch.
 */
export async function exitOnceStopped(
  main: () => Promise<unknown>,
  exit: () => unknown = () => process.exit(),
) {
  await main()
  exit()
}
