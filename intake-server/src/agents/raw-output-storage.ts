import type { Pool, PoolClient } from 'pg'
import {
  assertRawOutputCapture,
  type RawOutputCaptureDto,
  type SessionStateDto,
} from '@invimport/contracts'
import type { RawOutputProvider } from '#/agents/raw-output.ts'

/** Whether settled turns' records are stored. Off until the records can be read (PR-D). */
export const RAW_OUTPUT_RETENTION = false
/** Live rows kept at most; a store at the cap is skipped until the sweep frees room. */
export const RAW_OUTPUT_ROW_CAP = 5000
/** A store gives up this long after it starts, so it holds the worker's turn only briefly. */
export const RAW_OUTPUT_STORE_DEADLINE_MS = 2000
/** A lock wait never takes more than this of the store's deadline. */
const LOCK_WAIT_MAX_MS = 1000
/** Records older than this are deleted by the sweep and never read. */
export const RAW_OUTPUT_RETENTION_DAYS = 14
const SWEEP_INTERVAL_MS = 60 * 60 * 1000
const META_MAX_BYTES = 4 * 1024
/** The serialized stdout and stderr: their 320 KiB of text, with room for JSON escaping. */
const CAPTURE_MAX_BYTES = 768 * 1024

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
  process.stderr.write(JSON.stringify(sqlstate ? { event, sqlstate } : { event }) + '\n')
}

/** The two text columns, or undefined for a record the table must not take. */
function serialize(row: RawOutputRow) {
  try {
    assertRawOutputCapture(row.capture)
  } catch {
    return undefined
  }
  if (!STORED_STATES.has(row.state) || row.turn < 1n) {
    return undefined
  }
  const { stdout, stderr, ...flags } = row.capture
  const { text: stdoutText, ...stdoutTotals } = stdout
  const { text: stderrText, ...stderrTotals } = stderr
  const meta = JSON.stringify({ stdout: stdoutTotals, stderr: stderrTotals, ...flags })
  const capture = JSON.stringify({ stdout: stdoutText, stderr: stderrText })
  const fits =
    utf8.encode(meta).byteLength <= META_MAX_BYTES &&
    utf8.encode(capture).byteLength <= CAPTURE_MAX_BYTES
  return fits ? { meta, capture } : undefined
}

class StoreDeadline extends Error {
  constructor() {
    super('raw_output_store_deadline')
  }
}

/** Bounds the next statement by the time left: the statement and its lock wait alike. */
async function boundNext(client: PoolClient, until: number) {
  const left = Math.floor(until - performance.now())
  if (left <= 0) {
    throw new StoreDeadline()
  }
  await client.query(
    "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
    [`${left}ms`, `${Math.min(left, LOCK_WAIT_MAX_MS)}ms`],
  )
}

/** A pooled connection within the deadline; one that arrives later goes straight back. */
async function connectBy(pool: Pool, until: number) {
  const connecting = pool.connect()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StoreDeadline()), Math.max(0, until - performance.now()))
  })
  try {
    return await Promise.race([connecting, late])
  } catch (error) {
    connecting.then((client) => client.release()).catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Stores one settled turn's record in a transaction of its own, after its settlement committed.
 * Never throws: a record that can't be stored is lost, and the turn is unaffected.
 */
export async function retainRawOutput(
  pool: Pool,
  row: RawOutputRow,
  options: { cap?: number; deadlineMs?: number } = {},
): Promise<RawOutputStoreResult> {
  const columns = serialize(row)
  if (!columns) {
    report('raw_output_store_refused')
    return 'invalid'
  }
  const until = performance.now() + (options.deadlineMs ?? RAW_OUTPUT_STORE_DEADLINE_MS)
  let client: PoolClient
  try {
    client = await connectBy(pool, until)
  } catch (error) {
    report('raw_output_store_failed', error)
    return 'unavailable'
  }
  let broken: Error | undefined
  try {
    await client.query('BEGIN')
    await boundNext(client, until)
    // A bound capture must never reach the server log, on success or on error.
    const logging = await client.query<{ success: string; error: string }>(
      `SELECT current_setting('log_parameter_max_length') AS success,
              current_setting('log_parameter_max_length_on_error') AS error`,
    )
    if (logging.rows[0]?.success !== '0' || logging.rows[0]?.error !== '0') {
      await client.query('ROLLBACK')
      report('raw_output_parameter_logging')
      return 'parameter_logging'
    }
    await boundNext(client, until)
    const key = [row.attemptId, row.turn.toString()]
    const inserted = await client.query(
      `INSERT INTO agent_session_raw_output
         (attempt_id, turn_count, provider, settled_state, meta, capture)
       SELECT $1, $2, $3, $4, $5, $6
        WHERE EXISTS (SELECT 1 FROM agent_session WHERE attempt_id = $1 AND turn_count = $2)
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
      await client.query('COMMIT')
      return 'stored'
    }
    await boundNext(client, until)
    const why = await client.query<{ duplicate: boolean; current: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM agent_session_raw_output
                       WHERE attempt_id = $1 AND turn_count = $2) AS duplicate,
              EXISTS (SELECT 1 FROM agent_session
                       WHERE attempt_id = $1 AND turn_count = $2) AS current`,
      key,
    )
    await client.query('ROLLBACK')
    if (why.rows[0]?.duplicate) {
      return 'duplicate'
    }
    if (!why.rows[0]?.current) {
      return 'not_current'
    }
    report('raw_output_storage_full')
    return 'storage_full'
  } catch (error) {
    // The connection's state is unknown after a failed statement, so it is not reused.
    broken = error instanceof Error ? error : new Error('raw_output_store_failed')
    report('raw_output_store_failed', error)
    return 'unavailable'
  } finally {
    client.release(broken)
  }
}

/**
 * Deletes expired records oldest first, in bounded batches, until none are left, the batches are
 * spent or the worker stops. Returns how many were deleted.
 */
export async function sweepRawOutput(
  pool: Pool,
  signal: AbortSignal,
  options: { batches?: number; batchSize?: number } = {},
) {
  const batches = options.batches ?? 20
  const batchSize = options.batchSize ?? 500
  let deleted = 0
  for (let batch = 0; batch < batches && !signal.aborted; batch += 1) {
    const result = await pool.query(
      `DELETE FROM agent_session_raw_output
        WHERE (attempt_id, turn_count) IN (
          SELECT attempt_id, turn_count FROM agent_session_raw_output
           WHERE captured_at < now() - make_interval(days => $1)
           ORDER BY captured_at
           LIMIT $2)`,
      [RAW_OUTPUT_RETENTION_DAYS, batchSize],
    )
    deleted += result.rowCount ?? 0
    if ((result.rowCount ?? 0) < batchSize) {
      break
    }
  }
  return deleted
}

/** Runs the sweep now and then every hour, never two at once, until `signal` aborts. */
export function startRawOutputSweep(
  pool: Pool,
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
    /** Waits for a run in progress, which stops at its next batch once `signal` aborts. */
    async close() {
      closed = true
      stop()
      signal.removeEventListener('abort', stop)
      await running
    },
  }
}
