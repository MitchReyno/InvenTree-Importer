import type { Clock } from '#/time/clock.ts'
import { failureRun } from '#/events/failure-run.ts'
import type { EventLog } from '#/events/log.ts'
import { eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { targets } from '#/db/schema.ts'
import { fail } from '#/capture/model.ts'
import type { ConnectionStatusDto, InventoryCredentialDto } from '@invimport/contracts'
import type { DevConfig } from '#/config.ts'
import { connectionStatus, type TargetProbe } from './connection.ts'
import type { ApplyTargetView } from '#/operations/apply-target.service.ts'

type Binding = Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>

/** A header binding plus whether its target is the owned test fake and where approvals write. */
type StatusBinding = Binding & Pick<DevConfig, 'targetKind'> & { applyTarget?: ApplyTargetView }

export async function requireHeaderContext(client: Pool | PoolClient, binding: Binding) {
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ context: targets.currentContextId })
      .from(targets)
      .where(eq(targets.id, binding.targetId)),
  )
  if (rows[0]?.context !== binding.targetContextId) {
    fail('target_context_changed', 409)
  }
}

/** What connection status is scoped to, including whether the target is the owned test fake. */
export function statusBinding(binding: StatusBinding) {
  return {
    actorId: binding.actorId,
    targetId: binding.targetId,
    targetContextId: binding.targetContextId,
    targetKind: binding.targetKind,
    applyTarget: binding.applyTarget,
  }
}

/**
 * Logs each health poll's outcome, and a failed scope read as a failure run: one warning with
 * its cause when reads start failing, and one recovery once a read works again.
 */
export function targetHealthReport(log: EventLog) {
  const scopeRead = failureRun(log, {
    failed: 'target_health_scope_failed',
    recovered: 'target_health_scope_recovered',
  })
  return (outcome: string, elapsedMs: number, scopeError?: unknown) => {
    if (scopeError === undefined) {
      scopeRead.succeeded()
    } else {
      scopeRead.failed({ error: scopeError })
    }
    log.write('target_health', { outcome, elapsedMs })
  }
}

export function scopedConnectionStatus(
  pool: Pool,
  binding: StatusBinding,
  origin: string | undefined,
  probe: TargetProbe | undefined,
  version: TargetProbe | undefined,
  /** The read token the probes use; only its source is reported, never the token. */
  credential: undefined | { state: () => InventoryCredentialDto; current: () => string },
  /** Each poll's outcome; `scopeError` is set when the scope read itself failed. */
  report: ((outcome: string, elapsedMs: number, scopeError?: unknown) => void) | undefined,
  clock: Pick<Clock, 'epochMs' | 'now'>,
) {
  const scope = statusBinding(binding)
  const status = connectionStatus(scope, origin, probe, clock, version, credential)

  const fenced = (run: () => Promise<ConnectionStatusDto>) => async () => {
    const generation = status.generation()
    await requireHeaderContext(pool, scope)
    if (status.generation() !== generation) {
      return status.latest()
    }
    const result = await run()
    await requireHeaderContext(pool, scope)
    // The token changed while the context was checked: that answer describes the old one.
    return status.generation() === generation ? result : status.latest()
  }

  let timer: NodeJS.Timeout | undefined
  let running = false
  let epoch = 0
  const refresh = fenced(status.refresh)

  function schedule(delayMs: number) {
    clearTimeout(timer)
    if (running) {
      timer = setTimeout(() => void poll(epoch), delayMs)
      timer.unref()
    }
  }

  async function poll(started: number) {
    const start = clock.now()
    let outcome = 'scope_unavailable'
    let next = 4000 + Math.random() * 500
    let scopeError: unknown
    try {
      const result = await refresh()
      outcome = result.target.failure_code ?? result.target.state
      if (result.target.state === 'reachable' || result.target.failure_code === 'unauthorized') {
        next = 30_000
      }
    } catch (error) {
      // A failed scope read cannot establish a target failure; the caller logs its cause.
      scopeError = error ?? new Error('scope_read_failed')
    } finally {
      if (started === epoch) {
        report?.(outcome, Math.round(clock.now() - start), scopeError)
        schedule(next)
      }
    }
  }

  const snapshot = fenced(async () => status.latest())
  let reading: Promise<ConnectionStatusDto> | undefined

  function read() {
    reading ??= snapshot().finally(() => {
      reading = undefined
    })
    return reading
  }

  function reset() {
    epoch += 1
    status.reset()
    schedule(0)
  }

  return Object.assign(read, {
    async check() {
      const previous = status.latest().target.observed_at
      const started = epoch
      const result = await fenced(status.check)()
      if (epoch !== started || result.target.observed_at === previous) {
        return result
      }
      if (result.target.state === 'reachable' || result.target.failure_code === 'unauthorized') {
        schedule(30_000)
      } else if (result.target.state === 'unavailable') {
        schedule(4000)
      }
      return result
    },
    reset,
    start() {
      running = Boolean(origin && probe)
      schedule(0)
    },
    stop() {
      running = false
      epoch += 1
      clearTimeout(timer)
      status.stop()
    },
  })
}
