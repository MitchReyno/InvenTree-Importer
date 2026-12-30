import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import {
  validate,
  type CaptureObservationDto,
  type CatalogueSearchKindDto,
  type VocabularyKindDto,
} from '@invimport/contracts'
import { captureService } from '#/capture/capture.service.ts'
import { CaptureError } from '#/capture/model.ts'
import { requireCurrentTargetContext } from '#/capture/target-context.service.ts'
import type { DevConfig } from '#/config.ts'
import { failureRun } from '#/events/failure-run.ts'
import { log } from '#/events/log.ts'
import { clock, type Clock } from '#/time/clock.ts'
import { inventreeLookups, type LookupReaders, type RecordFacts } from './inventree.service.ts'
import { RESEARCH_OBSERVATION_CAPACITY, TEMPLATE_OBSERVATION_CAPACITY } from './lookup-model.ts'
import { selectPendingLookups, settleLookup, type LookupOutcome } from './lookups.repository.ts'

const POLL_MS = 500
/** Research's own allowance of InvenTree reads, apart from the operator's pickers. */
const LOOKUPS_AT_ONCE = 2

type PendingLookup = Awaited<ReturnType<typeof selectPendingLookups>>[number]

/**
 * Answers sessions' catalogue lookups in the process that holds the target-bound reader. It reads
 * InvenTree outside any transaction, and only reads it. The one thing it saves is a record read
 * into the batch, a link with its template, through Capture's own command: the lookup's ID is that
 * command's key, so a lookup taken again after a restart saves nothing more.
 *
 * It polls: requests are rare, a wait is seconds long, and the web process has no connection to
 * spare for a listener.
 */
export function catalogueLookupServer(
  pool: Pool,
  config: DevConfig,
  readers: LookupReaders | undefined,
) {
  const inventree = readers && inventreeLookups(readers)
  const captures = captureService(pool, config)
  const polling = failureRun({
    failed: 'catalogue_lookup_poll_failed',
    recovered: 'catalogue_lookup_poll_recovered',
  })
  const running = new Map<string, Promise<void>>()

  async function read(
    { read: readRecord }: NonNullable<typeof inventree>,
    lookup: PendingLookup,
    pk: string,
  ): Promise<LookupOutcome> {
    const found = await readRecord(lookup.model as VocabularyKindDto, pk)
    if (typeof found === 'string') {
      return { state: found }
    }
    await requireCurrentTargetContext(pool, config)
    const observed_at = clock.wallNow().toISOString()

    const observed = (facts: RecordFacts) => {
      const observation: CaptureObservationDto = {
        id: randomUUID(),
        ...facts,
        target_context_id: config.targetContextId,
        observed_at,
      }
      validate('CaptureObservation', observation)
      return observation
    }

    const [first, ...others] = found
    const ofTemplate =
      lookup.model === 'parameter_template' || lookup.model === 'category_parameter'
    try {
      const [saved, template] = (await captures.observeMissing(
        lookup.batchId,
        lookup.id,
        [observed(first), ...others.map(observed)],
        ofTemplate ? TEMPLATE_OBSERVATION_CAPACITY : RESEARCH_OBSERVATION_CAPACITY,
      )) as CaptureObservationDto[]
      return {
        state: 'answered',
        observationId: saved!.id,
        ...(template ? { templateObservationId: template.id } : {}),
      }
    } catch (error) {
      if (error instanceof CaptureError && error.code === 'capture_capacity') {
        return { state: 'full' }
      }
      throw error
    }
  }

  async function found(
    lookups: NonNullable<typeof inventree>,
    lookup: PendingLookup,
  ): Promise<LookupOutcome> {
    if (lookup.model === 'tag') {
      return { state: 'answered', ...(await lookups.tags(lookup.query)) }
    }
    if (lookup.pk !== null) {
      return read(lookups, lookup, lookup.pk)
    }
    const listed =
      lookup.category === null
        ? await lookups.search(lookup.model as CatalogueSearchKindDto, lookup.query!)
        : await lookups.links(lookup.category)
    return typeof listed === 'string' ? { state: listed } : { state: 'answered', ...listed }
  }

  async function outcomeOf(lookup: PendingLookup): Promise<LookupOutcome> {
    if (!inventree) {
      return { state: 'unavailable' }
    }
    await requireCurrentTargetContext(pool, config)
    const outcome = await found(inventree, lookup)
    await requireCurrentTargetContext(pool, config)
    return outcome
  }

  async function serve(lookup: PendingLookup) {
    let outcome: LookupOutcome
    try {
      outcome = await outcomeOf(lookup)
    } catch (error) {
      // The session is told only that InvenTree couldn't be read, so the cause is logged.
      log.warn({ event: 'catalogue_lookup_failed', lookup_id: lookup.id, error })
      outcome = { state: 'unavailable' }
    }
    try {
      await settleLookup(pool, lookup.id, outcome)
    } catch (error) {
      // Left pending: a later pass takes it again, or the session stops waiting.
      log.warn({ event: 'catalogue_lookup_settle_failed', lookup_id: lookup.id, error })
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
export function registerCatalogueLookups(
  server: FastifyInstance,
  pool: Pool,
  config: DevConfig,
  readers: LookupReaders | undefined,
  pace: Clock,
) {
  const lookups = catalogueLookupServer(pool, config, readers)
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
