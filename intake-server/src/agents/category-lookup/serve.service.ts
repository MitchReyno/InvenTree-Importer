import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import {
  CATEGORY_LOOKUP_MAX_RESULTS,
  validate,
  type CaptureObservationDto,
} from '@invimport/contracts'
import { captureService } from '#/capture/capture.service.ts'
import type { CatalogueReader } from '#/capture/catalogue.ts'
import { CaptureError } from '#/capture/model.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import type { DevConfig } from '#/config.ts'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { clock, type Clock } from '#/time/clock.ts'
import { RESEARCH_OBSERVATION_CAPACITY } from './lookup-model.ts'
import { selectPendingLookups, settleLookup, type LookupOutcome } from './lookups.repository.ts'

const POLL_MS = 500
/** Research's own allowance of InvenTree reads, apart from the operator's pickers. */
const LOOKUPS_AT_ONCE = 2

type PendingLookup = Awaited<ReturnType<typeof selectPendingLookups>>[number]

/**
 * Answers sessions' category lookups in the process that holds the target-bound reader. It reads
 * InvenTree outside any transaction, and only reads it. The one thing it saves is a category read
 * into the batch, through Capture's own command: the lookup's ID is that command's key, so a
 * lookup taken again after a restart saves one observation.
 *
 * It polls: requests are rare, a wait is seconds long, and the web process has no connection to
 * spare for a listener.
 */
export function categoryLookupServer(
  pool: Pool,
  config: DevConfig,
  reader: CatalogueReader | undefined,
) {
  const captures = captureService(pool, config)
  const polling = failureRun({
    failed: 'category_lookup_poll_failed',
    recovered: 'category_lookup_poll_recovered',
  })
  const running = new Map<string, Promise<void>>()

  async function search(catalogue: CatalogueReader, query: string): Promise<LookupOutcome> {
    const found = await catalogue.search('category', query, CATEGORY_LOOKUP_MAX_RESULTS)
    const matches = found.results.flatMap((record) =>
      record.kind === 'category'
        ? [{ pk: record.pk, name: record.name, path: record.path, structural: record.structural }]
        : [],
    )
    return { state: 'answered', matches, total: found.coverage.total }
  }

  async function read(
    catalogue: CatalogueReader,
    lookup: PendingLookup,
    pk: string,
  ): Promise<LookupOutcome> {
    const found = await catalogue.record('category', pk)
    if (found.status === 'not_found') {
      return { state: 'not_found' }
    }
    if (found.status !== 'found' || found.record.kind !== 'category') {
      throw new Error('category_read_unavailable')
    }
    const { name, path, structural } = found.record
    if (structural) {
      return { state: 'parent_only' }
    }
    await requireCurrentTargetContext(pool, config)
    const observation: CaptureObservationDto = {
      id: randomUUID(),
      model: 'category',
      pk,
      label: name,
      mapping: { kind: 'category' },
      path,
      structural,
      target_context_id: config.targetContextId,
      observed_at: clock.wallNow().toISOString(),
    }
    validate('CaptureObservation', observation)
    try {
      const saved = await captures.observe(
        lookup.batchId,
        lookup.id,
        observation,
        RESEARCH_OBSERVATION_CAPACITY,
      )
      return { state: 'answered', observationId: (saved as CaptureObservationDto).id }
    } catch (error) {
      if (error instanceof CaptureError && error.code === 'capture_capacity') {
        return { state: 'full' }
      }
      throw error
    }
  }

  async function outcomeOf(lookup: PendingLookup): Promise<LookupOutcome> {
    if (!reader) {
      return { state: 'unavailable' }
    }
    await requireCurrentTargetContext(pool, config)
    const outcome =
      lookup.query !== null
        ? await search(reader, lookup.query)
        : await read(reader, lookup, lookup.categoryPk!)
    await requireCurrentTargetContext(pool, config)
    return outcome
  }

  async function serve(lookup: PendingLookup) {
    let outcome: LookupOutcome
    try {
      outcome = await outcomeOf(lookup)
    } catch (error) {
      // The session is told only that InvenTree couldn't be read, so the cause is logged.
      log.warn({ event: 'category_lookup_failed', lookup_id: lookup.id, error })
      outcome = { state: 'unavailable' }
    }
    try {
      await settleLookup(pool, lookup.id, outcome)
    } catch (error) {
      // Left pending: a later pass takes it again, or the session stops waiting.
      log.warn({ event: 'category_lookup_settle_failed', lookup_id: lookup.id, error })
    }
  }

  return {
    /** Starts what is waiting, up to the allowance; resolves once started, not once answered. */
    async pass() {
      const room = LOOKUPS_AT_ONCE - running.size
      if (room <= 0) {
        return
      }
      try {
        // Those running are still pending, so they are read past.
        const pending = await selectPendingLookups(pool, config, LOOKUPS_AT_ONCE + running.size)
        for (const lookup of pending.filter(({ id }) => !running.has(id)).slice(0, room)) {
          running.set(
            lookup.id,
            serve(lookup).finally(() => running.delete(lookup.id)),
          )
        }
        polling.succeeded()
      } catch (error) {
        polling.failed({ error })
      }
    },
    /** Resolves once every lookup already started has been settled. */
    async idle() {
      await Promise.all(running.values())
    },
  }
}

/** Runs the lookup server while the web process serves, one pass at a time. */
export function registerCategoryLookups(
  server: FastifyInstance,
  pool: Pool,
  config: DevConfig,
  reader: CatalogueReader | undefined,
  pace: Clock,
) {
  const lookups = categoryLookupServer(pool, config, reader)
  let stopped = false
  let cancelTimer: (() => void) | undefined
  let passing: Promise<void> = Promise.resolve()

  const next = () => {
    if (!stopped) {
      cancelTimer = pace.after(POLL_MS, () => {
        passing = lookups.pass().then(next)
      })
    }
  }

  server.addHook('onReady', async () => next())
  server.addHook('preClose', async () => {
    stopped = true
    cancelTimer?.()
    await passing
    await lookups.idle()
  })
}
