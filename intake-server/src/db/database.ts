import { randomUUID } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { Client, Pool, type PoolClient, type PoolConfig } from 'pg'
import { DrizzleQueryError } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { withoutLogContext } from '#/events/log.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { clock } from '#/time/clock.ts'
import * as schema from './schema.ts'

/** Reuse the caller's connection and transaction; this adapter never checks out a client. */
export function queryDatabase(connection: Pool | PoolClient) {
  return drizzle(connection, { schema })
}

/** Preserve pg failure identity without Drizzle's additional SQL/parameter-bearing wrapper. */
export async function executeDatabaseQuery<T>(query: PromiseLike<T>): Promise<T> {
  try {
    return await query
  } catch (error) {
    if (error instanceof DrizzleQueryError && error.cause) {
      throw error.cause
    }
    throw error
  }
}

/**
 * A pooled connection, opened in no log context. A pool opens a connection inside whichever
 * request first needs one, and Node runs the connection's later callbacks, such as an idle
 * client's error, in the context it was opened in.
 */
class PooledClient extends Client {
  override connect(): Promise<Client>
  override connect(callback: (error: Error | null) => void): void
  override connect(callback?: (error: Error | null) => void): Promise<Client> | void {
    return withoutLogContext(() => (callback ? super.connect(callback) : super.connect()))
  }

  /**
   * Drops the socket when a statement is still unanswered. A pipelining client would otherwise
   * wait for its answer, which a stalled peer never sends.
   */
  override end(): Promise<void>
  override end(callback: (error: Error) => void): void
  override end(callback?: (error: Error) => void): Promise<void> | void {
    if (runningQuery(this) || sentQueries(this).length) {
      destroySocket(this)
    }
    return callback ? super.end(callback) : super.end()
  }
}

/** A pool's connections unless its caller asks for another number. */
export const DEFAULT_POOL_CONNECTIONS = 4
/** What API requests share. A page asks for many images at once, and its own reads wait with them. */
export const HTTP_CONNECTIONS = 4

/** Explicit database only; no default connection, secret discovery or import-time work. */
/** `applicationName` labels the pool's sessions in `pg_stat_activity`. */
export function database(
  connectionString: string,
  maxConnections = DEFAULT_POOL_CONNECTIONS,
  applicationName?: string,
  /** Keeps idle connections open, for a pool opened in full at startup (`prewarm`). */
  { keepOpen = false }: { keepOpen?: boolean } = {},
) {
  const pool = new Pool({
    connectionString,
    max: maxConnections,
    ...(applicationName ? { application_name: applicationName } : {}),
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: keepOpen ? 0 : 5000,
    statement_timeout: 5000,
    idle_in_transaction_session_timeout: 10000,
    // Statements issued together are sent together; each still gets its own answer, in order.
    pipeline: true,
    Client: PooledClient,
  })
  pool.on('error', () => {
    /* No reconnect confers writer authority. Apply owns fatal lock loss. */
  })
  // TODO(#847): `pool.end()` never destroys an idle socket whose peer stalls, so it can hold a worker's shutdown.
  return { pool, orm: queryDatabase(pool), close: () => pool.end() }
}

/**
 * Opens a pool up to `count` connections and returns the new ones to it, so a pool kept open
 * holds them from the start. Clients already checked out count toward `count`, so a caller
 * holding one (as the supervisor lock does) never waits on itself.
 */
export async function prewarm(pool: Pool, count: number) {
  const held = pool.totalCount - pool.idleCount
  const wanted = Math.max(0, count - held)
  // Each client is watched from checkout to release: one that drops while the others still dial
  // fails the warmup instead of raising an unhandled error.
  let lost: Error | undefined

  const onLost = (error: Error) => {
    lost ??= error
  }

  const checkout = async () => {
    const client = await pool.connect()
    client.on('error', onLost)
    return client
  }

  const opened = await Promise.allSettled(Array.from({ length: wanted }, checkout))
  const closing: Promise<boolean>[] = []
  for (const result of opened) {
    if (result.status === 'fulfilled') {
      result.value.removeListener('error', onLost)
      if (lost) {
        closing.push(closeClient(result.value))
      } else {
        result.value.release()
      }
    }
  }
  // A warmup that failed gives its connections back before its caller dials anything else.
  await Promise.all(closing)
  const failed = opened.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
  if (lost) {
    throw lost
  }
}

/**
 * Returns a pool kept open to ordinary use: idle connections time out again after
 * `idleTimeoutMillis`, and those idle now are closed, so a warmup that failed holds nothing.
 */
export async function relax(pool: Pool, idleTimeoutMillis: number) {
  pool.options.idleTimeoutMillis = idleTimeoutMillis
  // Only the clients already idle, taken from the pool's own list: a checkout could dial a new
  // one just to close it. Each leaves the pool's count as it is closed.
  const internals = pool as unknown as {
    _idle: { client: PoolClient }[]
    _remove(client: PoolClient): void
  }

  const stillIdle = (client: PoolClient) => internals._idle.some((item) => item.client === client)

  const idle = internals._idle.map((item) => item.client)
  for (const client of idle) {
    // Checked again after each wait: a client checked out meanwhile is its caller's now.
    if (stillIdle(client)) {
      await closeConnection(client, () => internals._remove(client))
    }
  }
}

/**
 * Gives a live pool its idle timeout back, for the clients idle now as well as those released
 * later. pg-pool arms a client's idle timer only when it is released, so each client idle now
 * gets the timer pg-pool would have given it; a checkout clears it as it clears any other. No
 * client is closed now, so none is taken from a caller that needs it.
 */
export function restoreIdleExpiry(pool: Pool, idleTimeoutMillis: number) {
  pool.options.idleTimeoutMillis = idleTimeoutMillis
  const internals = pool as unknown as {
    _idle: { client: PoolClient; timeoutId?: ReturnType<typeof setTimeout> }[]
    _remove(client: PoolClient, callback?: () => void): void
    _pulseQueue(): void
  }
  for (const item of internals._idle) {
    if (item.timeoutId !== undefined) {
      continue
    }
    // eslint-disable-next-line clock/no-direct-timers -- real time timer: pg-pool clears item.timeoutId with native clearTimeout on checkout
    item.timeoutId = setTimeout(() => {
      if (internals._idle.includes(item)) {
        internals._remove(item.client, () => internals._pulseQueue())
      }
    }, idleTimeoutMillis)
  }
}

/** How long a closed connection is given to end before its socket is destroyed. */
const CLOSE_END_WAIT_MS = 10_000

/** Releases a checked-out client as broken, and waits as `closeConnection` does. */
export function closeClient(client: PoolClient) {
  return closeConnection(client, () => client.release(true))
}

/**
 * Discards a connection whose session has nothing to finish, such as a listener's, without
 * waiting for the server: its socket is destroyed at once, so a stalled peer cannot hold it open.
 */
export function discardClient(client: PoolClient) {
  client.release(true)
  destroySocket(client)
}

/** The statement a client is running. pg's public name for it warns that it is deprecated. */
function runningQuery(client: Client | PoolClient): unknown {
  return (client as unknown as { _activeQuery?: unknown })._activeQuery
}

/** The statements sent after the running one. Between two answers, none is running. */
function sentQueries(client: Client): readonly unknown[] {
  return (client as unknown as { _sentQueryQueue?: unknown[] })._sentQueryQueue ?? []
}

/** pg's `Client` keeps its socket as `connection.stream`, which its types leave out. */
function destroySocket(client: Client | PoolClient) {
  const socket = client as unknown as { connection?: { stream?: { destroy(): void } } }
  socket.connection?.stream?.destroy()
}

/** PostgreSQL's answer to every statement after the one that failed in a transaction. */
const IN_FAILED_TRANSACTION = '25P02'

const foundAborted = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code === IN_FAILED_TRANSACTION

/**
 * The answers of reads issued together on one client, in order. It waits for every read even when
 * one fails, so none is still using the client once the caller goes on. The failure reported is the
 * first that isn't only a later statement finding the transaction aborted.
 */
export async function allAnswered<T extends readonly unknown[] | []>(reads: T) {
  const failures: unknown[] = []
  await Promise.all(
    reads.map((read) => Promise.resolve(read).catch((error: unknown) => failures.push(error))),
  )
  if (failures.length) {
    throw failures.find((failure) => !foundAborted(failure)) ?? failures[0]
  }
  return Promise.all(reads)
}

/** A query no answer came to in time. Its code is a socket timeout's, so it counts as brief. */
class QueryOverdue extends IntakeError {
  readonly code = 'ETIMEDOUT'
}

/**
 * Runs a query on its own connection, and fails once it has waited `limitMs` for the answer. The
 * connection is then discarded, so a peer that stalls, which the server's own `statement_timeout`
 * can't end, holds neither the caller nor a place in the pool.
 */
export async function queryWithin<T>(
  pool: Pool,
  limitMs: number,
  query: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let cancelLimit: (() => void) | undefined
  const overdue = new Promise<never>((_, reject) => {
    cancelLimit = clock.after(limitMs, () => reject(new QueryOverdue('query_overdue')))
  })

  const ignore = () => undefined

  // A dropped connection rejects the query; its event needs a listener too.
  client.on('error', ignore)
  try {
    const answer = await Promise.race([query(client), overdue])
    client.release()
    client.removeListener('error', ignore)
    return answer
  } catch (error) {
    discardClient(client)
    throw error
  } finally {
    cancelLimit?.()
  }
}

/**
 * Closes a connection with `close` and waits until it has ended, so the server has the slot
 * back before the caller opens another. An error on the way is ignored: only `end`, or the
 * deadline, ends the wait. Past the deadline the socket is destroyed, which ends the server's
 * session when it next reads; resolves false then, as the slot's release is unconfirmed.
 */
async function closeConnection(client: PoolClient, close: () => void) {
  const emitter = client as unknown as EventEmitter
  let cancelTimer: (() => void) | undefined

  const ignore = () => undefined

  emitter.on('error', ignore)
  const confirmed = await new Promise<boolean>((resolve) => {
    emitter.once('end', () => resolve(true))
    cancelTimer = clock.after(CLOSE_END_WAIT_MS, () => resolve(false))
    close()
  })
  cancelTimer?.()
  if (!confirmed) {
    destroySocket(client)
  }
  emitter.removeListener('error', ignore)
  return confirmed
}

/** Where a protocol cancel finds the server: a pool's options, or a client's. */
export interface ConnectionOptions {
  readonly options: PoolConfig
}

/** What a cancel request needs to know of the client whose statement it stops. */
interface CancelTarget {
  activeQuery: unknown
  processID: unknown
  secretKey: unknown
}

/** The parts of node-postgres's protocol cancel that its types leave out. */
interface CancellingClient {
  connection: {
    on(event: 'error' | 'end', listener: () => void): void
    stream: { destroy(): void; unref(): void }
  }
  cancel(target: CancelTarget, query: unknown): void
}

/** How long a cancel request's socket may stay open; the server normally closes it at once. */
const CANCEL_SOCKET_LIFETIME_MS = 5_000

/**
 * Asks the server to stop the statement a pool client is running, with a protocol cancel request
 * on a fresh socket rather than a new session, so it works when the role's connection limit is
 * reached. For a client given one statement at a time: a late request stops whichever statement
 * the session has reached. Best effort: the server answers nothing, a refused socket is ignored, and a stalled
 * one is closed after `CANCEL_SOCKET_LIFETIME_MS`. Returns whether a statement was running, so a
 * cancel was sent.
 */
export function cancelRunningStatement(
  pool: ConnectionOptions,
  target: PoolClient,
  lifetimeMs = CANCEL_SOCKET_LIFETIME_MS,
  /**
   * Runs once a sent request's socket has closed. `handled` is false when the server didn't close
   * it cleanly: the request can then still stop a later statement on the same client. Not called
   * when this returns false.
   */
  onSettled?: (handled: boolean) => void,
): boolean {
  const running = runningQuery(target)
  if (!running) {
    return false
  }
  const canceller = new Client(pool.options) as unknown as CancellingClient
  // The socket is opened outside the pool, so it gets its own bound. Neither it nor its timer
  // keeps the process up once connected; a connect still pending can delay exit until it settles.
  let handled = true

  const abandon = () => {
    handled = false
    canceller.connection.stream.destroy()
  }

  const cancelLifetime = clock.after(lifetimeMs, abandon, { unref: true })
  canceller.connection.stream.unref()
  canceller.connection.on('end', () => {
    cancelLifetime()
    onSettled?.(handled)
  })
  canceller.connection.on('error', () => {
    handled = false
  })
  const { processID, secretKey } = target as unknown as CancelTarget
  canceller.cancel({ activeQuery: running, processID, secretKey }, running)
  return true
}

/** What one transaction's writes are keyed by, kept only while it is open. */
interface TransactionScope {
  key: string
  calls: number
}

const scopes = new WeakMap<PoolClient, TransactionScope>()

/**
 * A key for one call within the open transaction, `<transaction>:<ordinal>`: no two transactions
 * share the first part, whichever pooled client they ran on, and no two calls in one the second.
 */
export function nextWriteKey(client: PoolClient) {
  const scope = scopes.get(client)
  if (!scope) {
    throw new Error('write_key_outside_transaction')
  }
  scope.calls += 1
  return `${scope.key}:${scope.calls}`
}

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  let broken = false

  const onError = () => {
    broken = true
  }

  client.on('error', onError)
  try {
    await client.query('BEGIN')
    scopes.set(client, { key: randomUUID(), calls: 0 })
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    broken = true
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    scopes.delete(client)
    client.release(broken)
    client.removeListener('error', onError)
  }
}
