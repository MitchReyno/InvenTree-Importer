import type { Clock } from '#/time/clock.ts'
import type { Pool, PoolClient } from 'pg'
import { cancelRunningStatement } from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/** The `application_name` of the projection pool's session, so operators can tell it apart. */
export const LIVE_PROJECTION_APPLICATION = 'intake-live-projection'

/** The most one projection pass may take, from joining the queue to releasing its connection. */
export const PROJECTION_DEADLINE_MS = 5_000

/**
 * How long a cancelled statement or rollback may take to settle before its connection is
 * discarded rather than returned to the pool.
 */
export const CANCEL_SETTLE_MS = 1_000

/** Why a pass stopped before finishing: its socket closed, or it missed its deadline. */
export class ProjectionAborted extends IntakeError {
  readonly code = 'projection_aborted'

  constructor(readonly reason: 'closed' | 'deadline') {
    super(`projection_${reason}`, { context: { reason } })
  }
}

/** One pass's database work, in a transaction the gate owns; it checks `signal` between queries. */
export type ProjectionWork<T> = (client: PoolClient, signal: AbortSignal) => Promise<T>

type Settled<T> =
  { kind: 'done'; value: T } | { kind: 'failed'; error: unknown } | { kind: 'stuck' }

/** Sends a cancel for the client's running statement; returns whether one was running. */
export type StatementCanceller = (pool: Pool, client: PoolClient) => boolean

/**
 * Runs projection passes on their own pool. Passes queue here, not in `pg-pool`, whose acquisition
 * can't be cancelled: a pass whose socket closes or whose deadline passes leaves the queue, and a
 * checkout that completes after that is released at once without a transaction.
 */
export function projectionGate(
  pool: Pool,
  cancel: StatementCanceller = cancelRunningStatement,
  clock: Pick<Clock, 'now'>,
) {
  const capacity = pool.options.max ?? 1
  let active = 0
  const waiting: (() => void)[] = []

  function admit(signal: AbortSignal): Promise<void> {
    if (signal.aborted) {
      return Promise.reject(abortReason(signal))
    }
    if (active < capacity) {
      active++
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', leave)
        resolve()
      }

      const leave = () => {
        const index = waiting.indexOf(grant)
        if (index >= 0) {
          waiting.splice(index, 1)
        }
        reject(abortReason(signal))
      }

      waiting.push(grant)
      signal.addEventListener('abort', leave, { once: true })
    })
  }

  /** Hands the place to the next waiting pass, so the count never exceeds the pool's size. */
  function leaveGate() {
    const next = waiting.shift()
    if (next) {
      next()
      return
    }
    active--
  }

  async function pass<T>(signal: AbortSignal, work: ProjectionWork<T>): Promise<T> {
    await admit(signal)
    try {
      const client = await pool.connect()
      if (signal.aborted) {
        client.release()
        throw abortReason(signal)
      }
      return await inTransaction(pool, client, signal, work, cancel, clock)
    } finally {
      leaveGate()
    }
  }

  return { pass, waiting: () => waiting.length }
}

/**
 * Runs `work` in a transaction on `client` and releases it. On abort the running statement is
 * cancelled and nothing commits after it. One `CANCEL_SETTLE_MS` budget from the abort covers
 * every phase, rollback included. A connection that misses it, or whose statement was cancelled
 * (the cancel could still reach its next statement), is discarded.
 */
async function inTransaction<T>(
  pool: Pool,
  client: PoolClient,
  signal: AbortSignal,
  work: ProjectionWork<T>,
  cancel: StatementCanceller,
  clock: Pick<Clock, 'now'>,
): Promise<T> {
  let discard = false
  let cancelled = false
  let settleBy = Number.POSITIVE_INFINITY

  const onError = () => {
    discard = true
  }

  const onAbort = () => {
    settleBy = clock.now() + CANCEL_SETTLE_MS
    cancelled = cancel(pool, client)
  }

  // Only marks the connection for discard; the failed query carries the error.
  client.on('error', onError)
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const outcome = await settledOrStuck(
      transact(client, signal, work),
      signal,
      () => settleBy,
      clock,
    )
    if (!signal.aborted && outcome.kind === 'done') {
      return outcome.value
    }
    if (!signal.aborted && outcome.kind === 'failed') {
      const rollbackBy = clock.now() + CANCEL_SETTLE_MS
      const rolledBack = await settledOrStuck(
        client.query('ROLLBACK'),
        AbortSignal.abort(),
        () => rollbackBy,
        clock,
      )
      discard ||= rolledBack.kind !== 'done'
      throw outcome.error
    }
    // Aborted; a stuck outcome only follows an abort.
    if (outcome.kind === 'stuck' || cancelled) {
      discard = true
    } else {
      const rolledBack = await settledOrStuck(
        client.query('ROLLBACK'),
        signal,
        () => settleBy,
        clock,
      )
      discard ||= rolledBack.kind !== 'done'
    }
    throw abortReason(signal)
  } finally {
    signal.removeEventListener('abort', onAbort)
    // A cancel sent on any path could still reach the next statement on this session.
    client.release(discard || cancelled)
    client.removeListener('error', onError)
  }
}

/** The transaction itself; an abort before `COMMIT` stops it there. */
async function transact<T>(client: PoolClient, signal: AbortSignal, work: ProjectionWork<T>) {
  await client.query('BEGIN')
  const value = await work(client, signal)
  signal.throwIfAborted()
  await client.query('COMMIT')
  return value
}

/** Waits for `running`, but once `signal` has aborted, no later than `settleBy()`. */
async function settledOrStuck<T>(
  running: Promise<T>,
  signal: AbortSignal,
  settleBy: () => number,
  clock: Pick<Clock, 'now'>,
): Promise<Settled<T>> {
  const settled = running.then(
    (value): Settled<T> => ({ kind: 'done', value }),
    (error: unknown): Settled<T> => ({ kind: 'failed', error }),
  )
  const stop = new AbortController()
  const stuck = new Promise<Settled<T>>((resolve) => {
    const expire = () => {
      const remaining = Math.max(0, settleBy() - clock.now())
      const timer = setTimeout(() => resolve({ kind: 'stuck' }), remaining)
      stop.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }

    if (signal.aborted) {
      expire()
      return
    }
    signal.addEventListener('abort', expire, { once: true, signal: stop.signal })
  })
  try {
    return await Promise.race([settled, stuck])
  } finally {
    stop.abort()
  }
}

function abortReason(signal: AbortSignal) {
  return signal.reason instanceof ProjectionAborted
    ? signal.reason
    : new ProjectionAborted('closed')
}
