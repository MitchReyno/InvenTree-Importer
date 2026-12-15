import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'

import { database, discardClient } from '#/db/database.ts'
import { failureRun } from '#/events/failure-run.ts'
import type { EventLog } from '#/events/log.ts'
import type { MatchReader } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts.service.ts'
import { systemClock, type Clock } from '#/time/clock.ts'

import { requestDriftedSearches } from './commands.ts'
import { driftMemory } from './drift-memory.ts'
import { matchSearch } from './search.ts'
import {
  departedRequests,
  MatchDeferFailed,
  nextRetryInMs,
  settlePendingSearches,
  type MatchOutcome,
  type MatchRequestKey,
  type MatchSearch,
} from './settle.ts'
import { scheduleSweep, type SubscribeToCommits, type SweepPassResult } from './sweep-schedule.ts'

/** Notified once by each committed transaction that appends events (migration 0076). */
export const UI_EVENT_CHANNEL = 'bench_ui_event'

export type SweepOptions = {
  clock?: Clock
  /** The drift scan's page; tests set a small one. */
  driftLimit?: number
}

/** The sweep's own pool: one connection listens, the other does the work. */
export const MATCH_SWEEP_CONNECTIONS = 2

/** How long LISTEN may take before the attempt is refused and its connection discarded. */
export const MATCH_LISTEN_TIMEOUT_MS = 5000

/** Labels the sweep's sessions in `pg_stat_activity`. */
export const MATCH_SWEEP_APPLICATION = 'intake-match-sweep'

/**
 * The API process's durable sweep: it requests a search for each lot Capture has rebound since
 * Match saw it, then settles committed, unsettled search requests. It passes when a commit that
 * appended events is notified, when the earliest failed request comes due, and at a fallback, and
 * polls each second while it cannot listen, so a request committed before a restart or a failure
 * still settles. `pool` is the sweep's own: a held listener and one connection of work.
 *
 * Failures are reported as two runs. A scan failure (the drift scan, the departed-request read or
 * the pending-list query) recovers on the next pass whose reads all succeed, unless that pass
 * fails to save a request's backoff. A settle failure remembers each failed request,
 * and recovers only once every one has left the pending set: settled, superseded, or settled by
 * another sweep. A pass in which other requests settle, or none is due, is not recovery.
 */
export function startMatchSweep(
  pool: Pool,
  config: ProcessingConfig,
  search: MatchSearch,
  log: EventLog,
  options: SweepOptions = {},
) {
  const clock = options.clock ?? systemClock
  const { pass } = matchSweepRuns(pool, config, search, log, options)
  return scheduleSweep(pass, subscribeToCommits(pool, clock), log, clock)
}

/**
 * Listens for commit notifications on a client of its own. A failed connection is released as
 * broken and reported once through `lost`; closing discards the connection rather than returning
 * a listening session to the pool. A LISTEN that has not answered by its deadline, or when `signal`
 * aborts, is refused and its connection discarded: a stalled socket gives no error of its own.
 */
export function subscribeToCommits(pool: Pool, clock: Clock): SubscribeToCommits {
  return async ({ notified, lost, signal }) => {
    const client = await pool.connect()
    if (signal.aborted) {
      // Stopped during checkout: the client never listened, and the sweep is closing.
      discardClient(client)
      throw signal.reason
    }
    let listening = false
    let released = false
    let failure: unknown

    const release = () => {
      if (!released) {
        released = true
        discardClient(client)
      }
    }

    // TODO(#849): a listener whose peer goes silent without failing is never detected.
    client.on('notification', (message) => {
      if (listening && message.channel === UI_EVENT_CHANNEL) {
        notified()
      }
    })
    // pg-pool drops its idle error handler on checkout, so the client needs its own. Attached
    // before LISTEN, and kept after release so a late error is never unhandled.
    client.on('error', (error) => {
      if (released) {
        return
      }
      if (!listening) {
        failure ??= error
        return
      }
      listening = false
      release()
      lost(error)
    })
    try {
      await answeredWithin(client.query(`LISTEN ${UI_EVENT_CHANNEL}`), clock, signal)
    } catch (error) {
      release()
      throw failure ?? error
    }
    if (failure !== undefined) {
      release()
      throw failure
    }
    listening = true
    return {
      async close() {
        listening = false
        release()
      },
    }
  }
}

/** `query`'s answer, or a refusal at `MATCH_LISTEN_TIMEOUT_MS` or when `signal` aborts. */
function answeredWithin(query: Promise<unknown>, clock: Clock, signal: AbortSignal) {
  let cancel = () => {}

  let refuse = () => {}

  return new Promise<void>((resolve, reject) => {
    // Handled first: a refused query still rejects once its connection is discarded.
    void query.then(() => resolve(), reject)
    refuse = () => reject(signal.reason)
    if (signal.aborted) {
      refuse()
      return
    }
    cancel = clock.after(MATCH_LISTEN_TIMEOUT_MS, () => reject(new Error('match_listen_timeout')))
    signal.addEventListener('abort', refuse, { once: true })
  }).finally(() => {
    cancel()
    signal.removeEventListener('abort', refuse)
  })
}

/** One sweep pass at a time, with its two failure runs; `startMatchSweep` drives it on a timer. */
export function matchSweepRuns(
  pool: Pool,
  config: ProcessingConfig,
  search: MatchSearch,
  log: EventLog,
  { clock = systemClock, driftLimit }: SweepOptions = {},
) {
  const scan = failureRun(log, { failed: 'match_scan_failed', recovered: 'match_scan_recovered' })
  const settle = settleFailures(log)
  const looked = driftMemory(clock)

  const pass = async (): Promise<SweepPassResult> => {
    let reachedSettlement = false
    let scanned = false
    let hurry = true
    let retryInMs: number | undefined
    try {
      // Enqueue searches for lots Capture has rebound since Match saw them; the pending query
      // below applies its own order. A full page may have left searchable lots behind it.
      const drift = await requestDriftedSearches(pool, config, looked, driftLimit)
      settle.departed(await departedRequests(pool, settle.keys()))
      await settlePendingSearches(pool, config, search, undefined, (outcome) => {
        reachedSettlement = true
        settle.outcome(outcome)
      })
      hurry = drift.pageFilled
      scanned = true
    } catch (error) {
      if (reachedSettlement && !(error instanceof MatchDeferFailed)) {
        // The pending list was read, so the scan worked; the failure was a request's.
        scanned = true
      } else {
        // A failed backoff save is a database failure, as a failed scan is.
        scan.failed({ error })
      }
    }
    if (scanned) {
      try {
        retryInMs = await nextRetryInMs(pool, config)
        scan.succeeded()
      } catch (error) {
        hurry = true
        scan.failed({ error })
      }
    }
    settle.endOfPass()
    return { hurry, retryInMs }
  }

  return { pass }
}

/** The settle run: the requests whose settlement failed, and how each has since left. */
function settleFailures(log: EventLog) {
  const failed = new Map<string, MatchRequestKey>()
  let settled = 0
  let superseded = 0
  let failing = false

  const keyOf = (key: MatchRequestKey) => `${key.lotId}:${key.generation}`

  const leave = (key: MatchRequestKey, how: 'settled' | 'superseded') => {
    if (failed.delete(keyOf(key))) {
      if (how === 'settled') {
        settled += 1
      } else {
        superseded += 1
      }
    }
  }

  return {
    keys: () => [...failed.values()],
    departed(keys: ReadonlyArray<MatchRequestKey & { how: 'settled' | 'superseded' }>) {
      for (const key of keys) {
        leave(key, key.how)
      }
    },
    outcome(outcome: MatchOutcome) {
      if (outcome.kind !== 'failed') {
        leave(outcome, outcome.kind)
        return
      }
      if (!failing) {
        log.write('match_settle_failed', {
          lot_id: outcome.lotId,
          generation: outcome.generation,
          error: outcome.error,
        })
      }
      failing = true
      failed.set(keyOf(outcome), { lotId: outcome.lotId, generation: outcome.generation })
    },
    endOfPass() {
      if (failing && failed.size === 0) {
        log.write('match_settle_recovered', { settled, superseded })
        failing = false
        settled = 0
        superseded = 0
      }
    },
  }
}

/**
 * Runs the sweep for the life of an API server on a pool of its own, opened once the server is
 * ready and closed after the sweep stops. Without a reader every InvenTree read is unavailable;
 * import references still settle.
 */
export function registerMatchSweep(
  server: FastifyInstance,
  databaseUrl: string,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  log: EventLog,
) {
  let own: ReturnType<typeof database> | undefined
  let sweep: ReturnType<typeof startMatchSweep> | undefined
  server.addHook('onReady', async () => {
    own = database(databaseUrl, MATCH_SWEEP_CONNECTIONS, MATCH_SWEEP_APPLICATION)
    sweep = startMatchSweep(own.pool, config, matchSearch(own.pool, config, reader), log)
  })
  server.addHook('preClose', async () => {
    await sweep?.stop()
    await own?.close()
  })
}
