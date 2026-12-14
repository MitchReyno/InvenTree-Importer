import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import type { MatchReader } from '#/inventory/match-reads.ts'
import { matchSearch } from './search.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import {
  departedRequests,
  MatchDeferFailed,
  settlePendingSearches,
  type MatchOutcome,
  type MatchRequestKey,
  type MatchSearch,
} from './settle.ts'
import { failureRun } from '#/events/failure-run.ts'
import type { EventLog } from '#/events/log.ts'
import { requestDriftedSearches } from './commands.ts'

/** Notified once by each committed transaction that appends events (migration 0076). */
export const UI_EVENT_CHANNEL = 'bench_ui_event'

/** How often the API looks for committed search requests to run. */
export const MATCH_SWEEP_INTERVAL_MS = 1000

/**
 * The API process's durable sweep: it requests a search for each lot Capture has rebound since
 * Match saw it, then settles committed, unsettled search requests. One sweep runs at a time, and
 * the next interval tries again after a failure, so a request committed before a restart or a
 * failure still settles.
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
  intervalMs = MATCH_SWEEP_INTERVAL_MS,
) {
  let stopped = false
  let running: Promise<void> | undefined
  const { pass } = matchSweepRuns(pool, config, search, log)

  const tick = () => {
    if (stopped || running) {
      return
    }
    running = pass().finally(() => {
      running = undefined
    })
  }

  const timer = setInterval(tick, intervalMs)
  tick()
  return {
    async stop() {
      stopped = true
      clearInterval(timer)
      await running
    },
  }
}

/** One sweep pass at a time, with its two failure runs; `startMatchSweep` drives it on a timer. */
export function matchSweepRuns(
  pool: Pool,
  config: ProcessingConfig,
  search: MatchSearch,
  log: EventLog,
) {
  const scan = failureRun(log, { failed: 'match_scan_failed', recovered: 'match_scan_recovered' })
  const settle = settleFailures(log)

  const pass = async () => {
    let reachedSettlement = false
    try {
      // Enqueue searches for lots Capture has rebound since Match saw them; the pending query
      // below applies its own order.
      await requestDriftedSearches(pool, config)
      settle.departed(await departedRequests(pool, settle.keys()))
      await settlePendingSearches(pool, config, search, undefined, (outcome) => {
        reachedSettlement = true
        settle.outcome(outcome)
      })
      scan.succeeded()
    } catch (error) {
      if (reachedSettlement && !(error instanceof MatchDeferFailed)) {
        // The pending list was read, so the scan worked; the failure was a request's.
        scan.succeeded()
      } else {
        // A failed backoff save is a database failure, as a failed scan is.
        scan.failed({ error })
      }
    }
    settle.endOfPass()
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
 * Runs the sweep for the life of an API server: started once it is ready, stopped before it
 * closes. Without a reader every InvenTree read is unavailable; import references still settle.
 */
export function registerMatchSweep(
  server: FastifyInstance,
  pool: Pool,
  config: ProcessingConfig,
  reader: MatchReader | undefined,
  log: EventLog,
) {
  let sweep: ReturnType<typeof startMatchSweep> | undefined
  server.addHook('onReady', async () => {
    sweep = startMatchSweep(pool, config, matchSearch(pool, config, reader), log)
  })
  server.addHook('preClose', async () => sweep?.stop())
}
