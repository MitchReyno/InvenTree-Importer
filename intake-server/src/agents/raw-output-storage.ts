import { Client, type PoolClient, type QueryResult, type QueryResultRow } from 'pg'
import {
  assertRawOutputCapture,
  type RawOutputCaptureDto,
  type SessionStateDto,
} from '@invimport/contracts'
import type { RawOutputProvider } from '#/agents/raw-output.ts'
import { rawOutputEvents } from '#/agents/raw-output-events.ts'
import { nextCaptureUnit } from '#/agents/raw-output.ts'
import {
  DEFAULT_POOL_CONNECTIONS,
  cancelRunningStatement,
  closeClient,
  type ConnectionOptions,
} from '#/db/database.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/** Whether settled turns' records are stored; a worker whose startup checks fail still stores none. */
export const RAW_OUTPUT_RETENTION = true
/**
 * Raw output's connections: the one `RawOutputConnection`, apart from the turns' pool, which the
 * store and the sweep take turns on, each within its own deadline.
 */
export const RAW_OUTPUT_CONNECTIONS = 1
/** The processing role's connections: the worker's turns' pool, and its raw output connection. */
export const PROCESSING_CONNECTION_LIMIT = DEFAULT_POOL_CONNECTIONS + RAW_OUTPUT_CONNECTIONS
/** Settled turns' records waiting for the writer; past it, a record is dropped. */
const RAW_OUTPUT_QUEUE_CAPACITY = 8
/** Live rows kept at most; a store at the cap is skipped until the sweep frees room. */
export const RAW_OUTPUT_ROW_CAP = 5000
/** A store gives up this long after it starts, so it holds the worker's turn only briefly. */
export const RAW_OUTPUT_STORE_DEADLINE_MS = 2000
/** A lock wait never takes more than this of the store's deadline. */
const LOCK_WAIT_MAX_MS = 1000
/** Records older than this are deleted by the sweep and never read. */
export const RAW_OUTPUT_RETENTION_DAYS = 14
/** The same period as elapsed time: a day-based interval would stretch across a clock change. */
export const RAW_OUTPUT_RETENTION_HOURS = RAW_OUTPUT_RETENTION_DAYS * 24

/**
 * SQL for the oldest `captured_at` still retained as of `clock`, given the period in hours as
 * `hours`; the sweep and the reads both use it, so they agree on one elapsed-time cutoff.
 */
export function retainedSince(clock: string, hours: string) {
  return `${clock} - make_interval(hours => ${hours})`
}

const SWEEP_INTERVAL_MS = 60 * 60 * 1000
export const META_MAX_BYTES = 4 * 1024
/** The `provider` and `settled_state` columns hold short fixed names; anything longer isn't one. */
export const STORED_LABEL_MAX_BYTES = 32
/** The serialized stdout and stderr: their 320 KiB of text, with room for JSON escaping. */
export const CAPTURE_MAX_BYTES = 768 * 1024

const STORED_STATES = new Set<SessionStateDto>([
  'finished',
  'waiting_input',
  'queued',
  'failed',
  'interrupted',
  'waiting_for_login',
  'resume_unavailable',
  'cancelled',
])

export interface RawOutputRow {
  attemptId: string
  turn: bigint
  provider: RawOutputProvider
  /** The state the turn's settlement committed. */
  state: SessionStateDto
  capture: RawOutputCaptureDto
}

export type RawOutputStoreResult =
  | 'stored'
  | 'duplicate'
  | 'not_current'
  | 'storage_full'
  | 'invalid'
  | 'parameter_logging'
  | 'unavailable'

const utf8 = new TextEncoder()

/** Only fixed events and a SQLSTATE: never a message, detail or value. */
function report(event: string, error?: unknown) {
  const code = (error as { code?: unknown } | undefined)?.code
  const sqlstate = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined
  rawOutputEvents.emit(sqlstate ? { event, sqlstate } : { event })
}

const STORED_PROVIDERS = new Set<string>(['claude', 'codex'])

/**
 * Whether a row's provider and settled state are ones the writer stores. The reads apply the same
 * check, so a row the writer would refuse never reads as available.
 */
export function storedKind(provider: string, state: string) {
  return STORED_PROVIDERS.has(provider) && STORED_STATES.has(state as SessionStateDto)
}

/** The two text columns, or undefined for a record the table must not take. */
function serialize(row: RawOutputRow) {
  try {
    assertRawOutputCapture(row.capture)
  } catch {
    return undefined
  }
  if (!storedKind(row.provider, row.state) || row.turn < 1n) {
    return undefined
  }
  const { stdout, stderr, ...flags } = row.capture
  const { text: stdoutText, ...stdoutTotals } = stdout
  const { text: stderrText, ...stderrTotals } = stderr
  // Measured before it is built: escaping can multiply the text's size several times over.
  const captureBytes =
    CAPTURE_FRAME_BYTES + jsonStringBytes(stdoutText) + jsonStringBytes(stderrText)
  if (captureBytes > CAPTURE_MAX_BYTES) {
    return undefined
  }
  const meta = JSON.stringify({ stdout: stdoutTotals, stderr: stderrTotals, ...flags })
  const capture = JSON.stringify({ stdout: stdoutText, stderr: stderrText })
  return utf8.encode(meta).byteLength <= META_MAX_BYTES ? { meta, capture } : undefined
}

/** `{"stdout":,"stderr":}` around the two strings. */
const CAPTURE_FRAME_BYTES = utf8.encode('{"stdout":,"stderr":}').byteLength

/** The UTF-8 bytes `JSON.stringify` gives a string, quotes included, counted without building it. */
export function jsonStringBytes(text: string) {
  let bytes = 2
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0x22 || code === 0x5c || code === 0x08 || code === 0x0c) {
      bytes += 2
    } else if (code === 0x0a || code === 0x0d || code === 0x09) {
      bytes += 2
    } else if (code < 0x20) {
      bytes += 6
    } else if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      const paired = next >= 0xdc00 && next <= 0xdfff
      bytes += paired ? 4 : 6
      index += paired ? 1 : 0
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // A lone low surrogate is written as `\uXXXX`.
      bytes += 6
    } else {
      bytes += 3
    }
  }
  return bytes
}

class StoreDeadline extends IntakeError {
  readonly code = 'raw_output_store_deadline'

  constructor() {
    super('raw_output_store_deadline')
  }
}

/** One sweep batch's limit, so a stalled delete never holds the worker. */
const SWEEP_BATCH_DEADLINE_MS = 30_000
/** A sweep never waits long behind another lock on the table; the next run tries again. */
export const SWEEP_LOCK_WAIT_MS = 5_000

/** Points in a store between its statements, where a test can land other work. */
export type RawOutputStoreStep = 'checked' | 'bound' | 'inserted'

/**
 * Bounds the next statement by the time left: the statement and its lock wait alike. A plan with
 * bound values substituted is never built, so no plan log can show them.
 */
async function boundNext(client: Statements, until: number) {
  const left = Math.floor(until - performance.now())
  if (left <= 0) {
    throw new StoreDeadline()
  }
  await client.query(
    `SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true),
            set_config('plan_cache_mode', 'force_generic_plan', true)`,
    [`${left}ms`, `${Math.min(left, LOCK_WAIT_MAX_MS)}ms`],
  )
}

/** What raw output's work checks a connection out of: a pool, or `RawOutputConnection`. */
export interface ConnectionSource extends ConnectionOptions {
  connect(): Promise<PoolClient>
}

/** A pooled connection by `until`; one that arrives later goes straight back. */
async function connectBy(pool: ConnectionSource, until: number, signal?: AbortSignal) {
  const connecting = pool.connect()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop: (() => void) | undefined
  // Gives up at the deadline or on abort, even while the checkout is still queued.
  const late = new Promise<never>((_, reject) => {
    stop = () => reject(new StoreDeadline())
    timer = setTimeout(stop, Math.max(0, until - performance.now()))
    signal?.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([connecting, late])
  } catch (error) {
    // A connection that arrives after giving up goes back without running anything.
    connecting.then((client) => client.release()).catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop!)
  }
}

/** The only way `work` reaches its connection: one statement at a time, each one guarded. */
interface Statements {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>
}

/**
 * Runs `work` on a pooled connection that it must finish with by `until`, checkout included. Past
 * it, or once `signal` aborts, no further statement is sent, the one running is cancelled and the
 * connection is destroyed, so an unanswered statement or an uncertain commit never holds the
 * caller, and the call rejects. A connection that failed or was cut is never reused.
 */
async function boundedClient<T>(
  pool: ConnectionSource,
  until: number,
  signal: AbortSignal | undefined,
  work: (client: Statements) => Promise<T>,
  /**
   * For a connection borrowed from another pool's budget: a cut statement is cancelled and its
   * end awaited, and the connection goes back to its pool healthy, so its slot never moves.
   * Only a connection that can't recover is closed, waiting for its end.
   */
  { confirmClose = false }: { confirmClose?: boolean } = {},
): Promise<T> {
  if (signal?.aborted) {
    throw new StoreDeadline()
  }
  const client = await connectBy(pool, until, signal)
  if (signal?.aborted || performance.now() >= until) {
    client.release()
    throw new StoreDeadline()
  }
  let broken: Error | undefined
  // A socket error, as opposed to a deadline or abort: the connection can't be reused then.
  let socketFailed = false
  // The statement last sent, so a cut one can be waited for.
  let sent: Promise<unknown> = Promise.resolve()

  // A dropped socket also emits `error`; unhandled, it would end the worker.
  const onError = (error: Error) => {
    socketFailed = true
    broken ??= error
  }

  client.on('error', onError)
  let timer: ReturnType<typeof setTimeout> | undefined
  let cut: (() => void) | undefined
  const ended = new Promise<never>((_, reject) => {
    cut = () => {
      broken ??= new StoreDeadline()
      reject(broken)
    }
    timer = setTimeout(cut, Math.max(0, until - performance.now()))
    signal?.addEventListener('abort', cut, { once: true })
  })
  // Checked as each statement is sent, not when a timer gets to run.
  const statements: Statements = {
    query: (text, values) => {
      if (!broken && (signal?.aborted || performance.now() >= until)) {
        broken = new StoreDeadline()
      }
      if (broken) {
        return Promise.reject(broken)
      }
      const result = client.query(text, values)
      sent = result.catch(() => undefined)
      return result
    },
  }
  const running = work(statements)
  running.catch(() => undefined)
  try {
    return await Promise.race([running, ended])
  } catch (error) {
    broken ??= error instanceof Error ? error : new Error('raw_output_store_failed')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cut!)
    // A statement still running on the server is cancelled, not left holding locks once the
    // connection is gone.
    if (broken) {
      cancelRunningStatement(pool, client)
    }
    if (broken && confirmClose) {
      const recovered = !socketFailed && (await recoverConnection(client, sent))
      client.removeListener('error', onError)
      if (recovered && !socketFailed) {
        client.release()
      } else {
        await closeClient(client)
      }
    } else {
      client.removeListener('error', onError)
      // TODO(#688): an ordinary statement error, such as a lock wait behind a backup, loses it too.
      client.release(broken)
    }
  }
}

/** How long shutdown waits for raw output's connection to end before destroying its socket. */
const CLOSE_WAIT_MS = 1000

/** Labels raw output's connection in `pg_stat_activity`. */
export const RAW_OUTPUT_APPLICATION = 'bench-raw-output'

/** Work given to raw output's connection once it is lost, or after the worker gave it up. */
export class RawOutputUnavailable extends IntakeError {
  readonly code = 'raw_output_unavailable'

  constructor() {
    super('raw_output_unavailable')
  }
}

interface Waiter {
  resolve: (client: PoolClient) => void
  reject: (error: Error) => void
}

/**
 * Raw output's one connection, opened once at startup and never replaced. It is lent to one
 * caller at a time, in order. A broken release, a socket error or the connection ending loses it
 * for the process: every caller still waiting fails, no connection is opened in its place, and
 * `onLost` handlers run once.
 */
export class RawOutputConnection implements ConnectionSource {
  private busy = false
  private lost = false
  private readonly waiters: Waiter[] = []
  private readonly lostHandlers: (() => void)[] = []

  private constructor(
    private readonly client: Client,
    readonly options: ConnectionOptions['options'],
  ) {
    // A dropped socket also emits `error`; unhandled, it would end the worker.
    client.on('error', () => this.lose())
    client.on('end', () => this.lose())
  }

  /** Opens the connection by `until`, or rejects; a connection that opens later is closed. */
  static async open(connectionString: string, until: number, signal?: AbortSignal) {
    const options = {
      connectionString,
      application_name: RAW_OUTPUT_APPLICATION,
      statement_timeout: RAW_OUTPUT_STORE_DEADLINE_MS,
      idle_in_transaction_session_timeout: 10_000,
    }
    const client = new Client(options)
    client.on('error', () => undefined)
    const connecting = client.connect()
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    const late = new Promise<never>((_, reject) => {
      stop = () => reject(new StoreDeadline())
      timer = setTimeout(stop, Math.max(0, until - performance.now()))
      signal?.addEventListener('abort', stop, { once: true })
    })
    try {
      await Promise.race([connecting, late])
      // A dial that completes after its deadline, ahead of an overdue timer, is still late.
      if (performance.now() >= until || signal?.aborted) {
        throw new StoreDeadline()
      }
    } catch (error) {
      // The dial itself is ended, not left to finish after the worker gave up on it.
      const dialing = client as unknown as { connection?: { stream?: { destroy(): void } } }
      dialing.connection?.stream?.destroy()
      connecting.then(() => client.end()).catch(() => undefined)
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop!)
    }
    return new RawOutputConnection(client, options)
  }

  /** Whether the connection is still raw output's to use. */
  get available() {
    return !this.lost
  }

  /** Runs `handler` once the connection is lost; at once if it already is. */
  onLost(handler: () => void) {
    if (this.lost) {
      handler()
      return
    }
    this.lostHandlers.push(handler)
  }

  connect(): Promise<PoolClient> {
    if (this.lost) {
      return Promise.reject(new RawOutputUnavailable())
    }
    if (!this.busy) {
      this.busy = true
      return Promise.resolve(this.lease())
    }
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  /**
   * Ends the connection at the worker's shutdown, failing anything still waiting. A connection
   * already lost has no socket to end; a live one is given a moment, then destroyed.
   */
  async close() {
    const wasLost = this.lost
    this.disable(false)
    if (wasLost) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const given = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, CLOSE_WAIT_MS)
    })
    await Promise.race([this.client.end().catch(() => undefined), given])
    clearTimeout(timer)
    this.destroySocket()
  }

  /** The client, released back here instead of to a pool. */
  private lease() {
    const client = this.client as unknown as PoolClient
    client.release = (broken?: Error | boolean) => this.released(Boolean(broken))
    return client
  }

  private released(broken: boolean) {
    if (this.lost) {
      return
    }
    if (broken) {
      this.lose()
      return
    }
    const next = this.waiters.shift()
    if (next) {
      next.resolve(this.lease())
      return
    }
    this.busy = false
  }

  private lose() {
    if (this.lost) {
      return
    }
    report('raw_output_disabled')
    this.disable(true)
    // Destroyed, not ended: a statement still running is cancelled by its caller, and nothing
    // waits on the server to finish with it.
    this.destroySocket()
  }

  private destroySocket() {
    const client = this.client as unknown as { connection: { stream: { destroy(): void } } }
    client.connection.stream.destroy()
  }

  private disable(notify: boolean) {
    if (this.lost) {
      return
    }
    this.lost = true
    for (const waiter of this.waiters.splice(0)) {
      waiter.reject(new RawOutputUnavailable())
    }
    if (notify) {
      for (const handler of this.lostHandlers.splice(0)) {
        handler()
      }
    }
  }
}

/** How long a cut statement on a borrowed connection is given to stop after its cancel. */
const RECOVER_WAIT_MS = 10_000

/**
 * Whether a connection whose statement was cancelled is usable again: the statement has
 * stopped and a `ROLLBACK` (a no-op outside a transaction) completes, both within the wait.
 */
async function recoverConnection(client: PoolClient, sent: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const given = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), RECOVER_WAIT_MS)
  })
  try {
    const stopped = await Promise.race([sent.then(() => true), given])
    if (!stopped) {
      return false
    }
    return await Promise.race([
      client.query('ROLLBACK').then(
        () => true,
        () => false,
      ),
      given,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Where a session's setting may come from and still hold for the whole session. */
const SESSION_FIXED_SOURCES = new Set(['user', 'database', 'database user'])

/**
 * Whether this session could log a bound value at any point while it lasts. Both parameter
 * limits must be `0` and set for the role or database, which a configuration reload doesn't
 * override in a running session; and no module that logs statements with their values
 * (`auto_explain`, pgAudit) may be loaded in it, which a reload can't do to a running session.
 * Both encodings must be UTF-8 too: a character the database can't represent fails the bind
 * with its bytes in the error, whatever the limits say.
 */
export async function parametersLogged(client: Statements) {
  const settings = await client.query<{ name: string; setting: string; source: string }>(
    `SELECT name, setting, source FROM pg_settings
      WHERE name IN ('log_parameter_max_length', 'log_parameter_max_length_on_error')`,
  )
  const pinned =
    settings.rows.length === 2 &&
    settings.rows.every((row) => row.setting === '0' && SESSION_FIXED_SOURCES.has(row.source))
  const session = await client.query<{
    explain: string | null
    audit: string | null
    server: string
    client: string
  }>(
    `SELECT current_setting('auto_explain.log_min_duration', true) AS explain,
            current_setting('pgaudit.log', true) AS audit,
            current_setting('server_encoding') AS server,
            current_setting('client_encoding') AS client`,
  )
  const row = session.rows[0]
  const loaded = row?.explain != null || row?.audit != null
  const utf8 = row?.server === 'UTF8' && row.client === 'UTF8'
  return !pinned || loaded || !utf8
}

/**
 * Stores one settled turn's record in a transaction of its own, after its settlement committed,
 * if its session exists and has reached that turn. A claim that moves the session on meanwhile
 * leaves the record under the turn that ran. Never throws: a record that can't be stored is lost,
 * and the turn is unaffected.
 */
export async function retainRawOutput(
  pool: ConnectionSource,
  row: RawOutputRow,
  options: {
    cap?: number
    deadlineMs?: number
    /** The worker's shutdown: the store stops sending and gives up. */
    signal?: AbortSignal
    /** For tests: runs between the store's statements. */
    between?: (step: RawOutputStoreStep) => Promise<void>
  } = {},
): Promise<RawOutputStoreResult> {
  const columns = serialize(row)
  if (!columns) {
    report('raw_output_store_refused')
    return 'invalid'
  }
  const until = performance.now() + (options.deadlineMs ?? RAW_OUTPUT_STORE_DEADLINE_MS)
  const key = [row.attemptId, row.turn.toString()]
  try {
    const result = await boundedClient(pool, until, options.signal, async (client) => {
      await client.query('BEGIN')
      await boundNext(client, until)
      if (await parametersLogged(client)) {
        await client.query('ROLLBACK')
        return 'parameter_logging' as const
      }
      await options.between?.('checked')
      await boundNext(client, until)
      await options.between?.('bound')
      // node-postgres encodes the bound text as it sends the insert: a capture unit of its own.
      await nextCaptureUnit()
      // The session has reached the turn: a later claim moving it on leaves the record its own.
      // TODO(#685): concurrent stores from several workers can each pass the cap check.
      const inserted = await client.query(
        `INSERT INTO agent_session_raw_output
           (attempt_id, turn_count, provider, settled_state, meta, capture)
         SELECT $1, $2, $3, $4, $5, $6
          WHERE EXISTS (SELECT 1 FROM agent_session WHERE attempt_id = $1 AND turn_count >= $2)
            AND (SELECT count(*) FROM agent_session_raw_output) < $7
         ON CONFLICT DO NOTHING
         RETURNING turn_count`,
        [
          ...key,
          row.provider,
          row.state,
          columns.meta,
          columns.capture,
          options.cap ?? RAW_OUTPUT_ROW_CAP,
        ],
      )
      if (inserted.rowCount === 1) {
        await options.between?.('inserted')
        await boundNext(client, until)
        await client.query('COMMIT')
        return 'stored' as const
      }
      await boundNext(client, until)
      const why = await client.query<{ duplicate: boolean; reached: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM agent_session_raw_output
                         WHERE attempt_id = $1 AND turn_count = $2) AS duplicate,
                EXISTS (SELECT 1 FROM agent_session
                         WHERE attempt_id = $1 AND turn_count >= $2) AS reached`,
        key,
      )
      await client.query('ROLLBACK')
      if (why.rows[0]?.duplicate) {
        return 'duplicate' as const
      }
      return why.rows[0]?.reached ? ('storage_full' as const) : ('not_current' as const)
    })
    if (result === 'parameter_logging') {
      report('raw_output_parameter_logging')
    } else if (result === 'storage_full') {
      report('raw_output_storage_full')
    }
    return result
  } catch (error) {
    report('raw_output_store_failed', error)
    return 'unavailable'
  }
}

/**
 * The worker's check before it stores any record: whether its runner connections log no bound
 * values for as long as they last. Refused, it logs a fixed event and stores nothing.
 */
export async function rawOutputRetentionAllowed(pool: ConnectionSource, signal?: AbortSignal) {
  try {
    const until = performance.now() + RAW_OUTPUT_STORE_DEADLINE_MS
    if (await boundedClient(pool, until, signal, parametersLogged)) {
      report('raw_output_logging_unsafe')
      return false
    }
    return true
  } catch (error) {
    report('raw_output_logging_unsafe', error)
    return false
  }
}

/**
 * Deletes expired records oldest first, in bounded batches, until none are left, the batches are
 * spent or `signal` aborts, which cuts a batch in flight. Returns how many were deleted.
 */
export async function sweepRawOutput(
  pool: ConnectionSource,
  signal: AbortSignal,
  options: { batches?: number; batchSize?: number; batchDeadlineMs?: number } = {},
) {
  const batches = options.batches ?? 20
  const batchSize = options.batchSize ?? 500
  let deleted = 0
  for (let batch = 0; batch < batches && !signal.aborted; batch += 1) {
    const until = performance.now() + (options.batchDeadlineMs ?? SWEEP_BATCH_DEADLINE_MS)
    let count: number
    try {
      count = await boundedClient(pool, until, signal, async (client) => {
        await client.query('BEGIN')
        await client.query(
          "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
          [`${Math.max(1, Math.floor(until - performance.now()))}ms`, `${SWEEP_LOCK_WAIT_MS}ms`],
        )
        const result = await client.query(
          `DELETE FROM agent_session_raw_output
            WHERE (attempt_id, turn_count) IN (
              SELECT attempt_id, turn_count FROM agent_session_raw_output
               WHERE captured_at < ${retainedSince('now()', '$1')}
               ORDER BY captured_at
               LIMIT $2)`,
          [RAW_OUTPUT_RETENTION_HOURS, batchSize],
        )
        await client.query('COMMIT')
        return result.rowCount ?? 0
      })
    } catch (error) {
      if (signal.aborted) {
        break
      }
      throw error
    }
    deleted += count
    if (count < batchSize) {
      break
    }
  }
  return deleted
}

/** Runs the sweep now and then every hour, never two at once, until `signal` aborts. */
export function startRawOutputSweep(
  pool: ConnectionSource,
  signal: AbortSignal,
  options: { intervalMs?: number } = {},
) {
  let running: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const run = () => {
    if (running || closed || signal.aborted) {
      return
    }
    running = sweepRawOutput(pool, signal)
      .then(() => undefined)
      .catch((error: unknown) => {
        if (!signal.aborted) {
          report('raw_output_sweep_failed', error)
        }
      })
      .finally(() => {
        running = undefined
        if (!closed && !signal.aborted) {
          timer = setTimeout(run, options.intervalMs ?? SWEEP_INTERVAL_MS)
          timer.unref()
        }
      })
  }

  const stop = () => clearTimeout(timer)

  signal.addEventListener('abort', stop, { once: true })
  run()
  return {
    /** Waits for a run in progress, which `signal`'s abort cuts at once. */
    async close() {
      closed = true
      stop()
      signal.removeEventListener('abort', stop)
      await running
    },
  }
}

/** Spare connections at each level, as one connection sees them; -1 means no limit. */
interface ConnectionRoom {
  role_limit: number
  role_used: string
  database_limit: number
  database_used: string
  server_spare: string
}

/**
 * Whether raw output may open its one connection now. Read at startup, once every other
 * connection the worker uses is open and held, so what is spare is what raw output would take.
 * The login role's limit must still allow the turns' full pool beside it, and the role, the
 * database and the server must each have a connection to spare. Refused, unreadable or not
 * answered within the store's deadline, raw output stays off.
 */
export async function rawOutputConnectionAvailable(pool: ConnectionSource, signal?: AbortSignal) {
  try {
    const until = performance.now() + RAW_OUTPUT_STORE_DEADLINE_MS
    const room = await boundedClient(
      pool,
      until,
      signal,
      (client) =>
        client.query<ConnectionRoom>(
          // The login role's limit counts connections, whatever role a connection then sets.
          // Reserved slots are for superusers and roles granted them, which this role isn't.
          `
        SELECT
          (SELECT rolconnlimit FROM pg_roles WHERE rolname = session_user) AS role_limit,
          (SELECT count(*) FROM pg_stat_activity
            WHERE usename = session_user AND backend_type = 'client backend') AS role_used,
          (SELECT datconnlimit FROM pg_database WHERE datname = current_database()) AS database_limit,
          -- Every role's sessions: pg_stat_activity hides other roles' backend type from this one.
          (SELECT numbackends FROM pg_stat_database
            WHERE datname = current_database()) AS database_used,
          current_setting('max_connections')::int
            - current_setting('superuser_reserved_connections')::int
            - coalesce(current_setting('reserved_connections', true)::int, 0)
            - (SELECT sum(numbackends) FROM pg_stat_database)
            AS server_spare`,
        ),
      // At startup the borrowed turn connection must be back before startup goes on.
      { confirmClose: true },
    )
    const row = room.rows[0]
    // An answer that arrives after the deadline, ahead of an overdue timer, is still too late.
    const inTime = performance.now() < until && !signal?.aborted
    if (row && inTime && connectionRoom(row)) {
      return true
    }
    report('raw_output_connection_unavailable')
  } catch (error) {
    report('raw_output_connection_unavailable', error)
  }
  return false
}

/** Room for one more connection at each level, and a role limit that allows the full budget. */
function connectionRoom(row: ConnectionRoom) {
  const roleUnlimited = row.role_limit === -1
  const roleBudget = roleUnlimited || row.role_limit >= PROCESSING_CONNECTION_LIMIT
  const roleSpare = roleUnlimited || row.role_limit - Number(row.role_used) >= 1
  const databaseSpare =
    row.database_limit === -1 || row.database_limit - Number(row.database_used) >= 1
  const serverSpare = Number(row.server_spare) >= 1
  return roleBudget && roleSpare && databaseSpare && serverSpare
}

/** A settled turn's record, handed to the writer while its capture is still being finalized. */
export interface PendingRawOutput {
  row: Omit<RawOutputRow, 'capture'>
  /** Resolves to the record, or undefined once it is lost; never rejects. */
  capture: Promise<RawOutputCaptureDto | undefined>
  /** Stops the record's capture work, for a record the writer drops after taking it. */
  discard?: () => void
}

export interface RawOutputWriter {
  /** Whether a record queued now would be kept; a turn finalizes no record the writer would drop. */
  accepts(): boolean
  /** Whether the writer still stores records: false once it is closed or its connection is lost. */
  running(): boolean
  /** Queues a record and returns at once; a full queue or a closed writer drops it. */
  enqueue(pending: PendingRawOutput): void
  /** Resolves once every queued record is stored or dropped. For tests. */
  idle(): Promise<void>
  /** Drops what is queued and waits for the store in progress, which shutdown cuts. */
  close(): Promise<void>
}

/**
 * Stores settled turns' records one at a time, apart from the turns: a turn hands its record over
 * and returns, so no store, wait or lock behind it holds anything a turn needs.
 */
export function startRawOutputWriter(
  pool: ConnectionSource,
  signal: AbortSignal,
  options: { capacity?: number } = {},
): RawOutputWriter {
  const queue: PendingRawOutput[] = []
  const capacity = options.capacity ?? RAW_OUTPUT_QUEUE_CAPACITY
  let running: Promise<void> | undefined
  let closed = false

  const stopped = () => closed || signal.aborted

  // The record being stored counts toward the capacity with the queued ones.
  let storing = false
  // Drops are counted on the turn's path and reported later, so a refusal does no I/O there.
  let dropped = 0

  const drop = () => {
    if (dropped++ === 0) {
      setImmediate(() => {
        rawOutputEvents.emit({ event: 'raw_output_queue_full', dropped })
        dropped = 0
      })
    }
  }

  const held = () => queue.length + (storing ? 1 : 0)

  // The record being stored, so a close can stop its capture work too.
  let current: PendingRawOutput | undefined

  /** Drops every queued record and stops its capture work, which can no longer be stored. */
  const discardQueued = () => {
    for (const pending of queue.splice(0)) {
      pending.discard?.()
    }
  }

  const storeQueued = async () => {
    for (let next = queue.shift(); next && !stopped(); next = queue.shift()) {
      storing = true
      current = next
      try {
        const capture = await next.capture
        // Its serialization runs as a capture unit, taking its turn with every other one.
        if (capture && !stopped()) {
          await nextCaptureUnit()
        }
        if (capture && !stopped()) {
          await retainRawOutput(pool, { ...next.row, capture }, { signal })
        }
      } finally {
        storing = false
        current = undefined
      }
    }
    discardQueued()
  }

  const start = () => {
    running ??= storeQueued().finally(() => {
      running = undefined
      // A record queued after the last one was taken, before this run ended.
      if (queue.length && !stopped()) {
        start()
      }
    })
  }

  return {
    running() {
      return !stopped()
    },
    accepts() {
      if (stopped()) {
        return false
      }
      if (held() >= capacity) {
        drop()
        return false
      }
      return true
    },
    enqueue(pending) {
      if (stopped()) {
        return
      }
      if (held() >= capacity) {
        drop()
        return
      }
      queue.push(pending)
      start()
    },
    async idle() {
      while (running) {
        await running
      }
    },
    async close() {
      closed = true
      current?.discard?.()
      discardQueued()
      await running
    },
  }
}
