import type { Pool, PoolClient } from 'pg'
import { cancelRunningStatement } from '#/db/database.ts'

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
export class ProjectionAborted extends Error {
  constructor(readonly reason: 'closed' | 'deadline') {
    super(`projection_${reason}`)
  }
}

/** One pass's database work, in a transaction the gate owns; it checks `signal` between queries. */
export type ProjectionWork<T> = (client: PoolClient, signal: AbortSignal) => Promise<T>

type Settled<T> =
  { kind: 'done'; value: T } | { kind: 'failed'; error: unknown } | { kind: 'stuck' }

/**
 * Runs projection passes on their own pool. Passes queue here, not in `pg-pool`, whose acquisition
 * can't be cancelled: a pass whose socket closes or whose deadline passes leaves the queue, and a
 * checkout that completes after that is released at once without a transaction.
 */
export function projectionGate(pool: Pool) {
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
      return await inTransaction(pool, client, signal, work)
    } finally {
      leaveGate()
    }
  }

  return { pass, waiting: () => waiting.length }
}

/**
 * Runs `work` in a transaction on `client` and releases it. On abort the running statement is
 * cancelled; a statement or rollback that hasn't settled within `CANCEL_SETTLE_MS` of the abort
 * has its connection discarded.
 */
async function inTransaction<T>(
  pool: Pool,
  client: PoolClient,
  signal: AbortSignal,
  work: ProjectionWork<T>,
): Promise<T> {
  let discard = false

  const onError = () => {
    discard = true
  }

  const cancel = () => cancelRunningStatement(pool, client)

  client.on('error', onError)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await client.query('BEGIN')
    const outcome = await settledOrStuck(work(client, signal), signal)
    if (outcome.kind === 'stuck') {
      discard = true
      throw abortReason(signal)
    }
    if (outcome.kind === 'failed') {
      const rolledBack = await settledOrStuck(client.query('ROLLBACK'), AbortSignal.abort())
      discard = rolledBack.kind !== 'done'
      throw signal.aborted ? abortReason(signal) : outcome.error
    }
    await client.query('COMMIT')
    return outcome.value
  } finally {
    signal.removeEventListener('abort', cancel)
    client.release(discard)
    client.removeListener('error', onError)
  }
}

/** Waits for `running`, but no longer than `CANCEL_SETTLE_MS` once `signal` has aborted. */
async function settledOrStuck<T>(running: Promise<T>, signal: AbortSignal): Promise<Settled<T>> {
  const settled = running.then(
    (value): Settled<T> => ({ kind: 'done', value }),
    (error: unknown): Settled<T> => ({ kind: 'failed', error }),
  )
  const stop = new AbortController()
  const stuck = new Promise<Settled<T>>((resolve) => {
    const expire = () => {
      const timer = setTimeout(() => resolve({ kind: 'stuck' }), CANCEL_SETTLE_MS)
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
