import { useEffect, useEffectEvent } from 'react'
import { hashKey, useQueryClient, type Query, type QueryKey } from '@tanstack/react-query'
import { IntakeRequestError } from '@invimport/contracts/client'
import { useServerScope } from '#/context'
import { classifyFailure } from '#/operator/command-failure'
import { freshReads } from './fresh-reads'
import { serverQueryKey } from './scope'

/** The wait before each retry of one read, the last repeated until it works. */
export const RETRY_WAITS_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const

const BUSY_STATUSES = new Set([408, 429])

/** Whether asking again could be answered differently, with nothing changed by the operator. */
function mayRecover(error: unknown) {
  return (
    (error instanceof IntakeRequestError && BUSY_STATUSES.has(error.status)) ||
    classifyFailure(error).kind === 'uncertain'
  )
}

/** Whether an observer already reads it again on a timer, as while live updates are down. */
function isPolled(query: Query) {
  return query.observers.some(({ options: { refetchInterval } }) =>
    Boolean(typeof refetchInterval === 'function' ? refetchInterval(query) : refetchInterval),
  )
}

const canAsk = () => document.visibilityState !== 'hidden' && navigator.onLine

/**
 * Reads again each failed read of the batch that is on screen, until it works: live updates only
 * read again after a change, so otherwise it would stay failed. A read with its own refresh
 * (`liveReconcile`) and one already polled are left alone. `own` reads one key its own way.
 */
export function useFailedReadRetry(
  batchId: string,
  own: { queryKey: QueryKey; read: () => Promise<unknown> },
) {
  const client = useQueryClient()
  const scope = useServerScope()

  const readAgain = useEffectEvent((query: Query) =>
    query.queryHash === hashKey(own.queryKey)
      ? own.read()
      : client.refetchQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false }),
  )

  useEffect(() => {
    const cache = client.getQueryCache()
    const registry = freshReads(client)
    const waits = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>()

    const failed = (query: Query) =>
      query.state.status === 'error' || registry.unavailableSinceRead(query.queryKey)

    const watched = (query: Query) =>
      query.isActive() &&
      query.meta?.liveReconcile === undefined &&
      query.queryHash.includes(batchId) &&
      !isPolled(query)

    function check() {
      const queries = cache.findAll({ queryKey: serverQueryKey(scope) }).filter(watched)
      const failing = new Map(queries.filter(failed).map((query) => [query.queryHash, query]))
      for (const [hash, wait] of waits) {
        // A first read being tried again is neither failed nor read yet, so its waits go on.
        const pending = cache.get(hash)?.state.status === 'pending'
        if (!failing.has(hash) && !pending) {
          clearTimeout(wait.timer)
          waits.delete(hash)
        }
      }
      for (const [hash, query] of failing) {
        const wait = waits.get(hash) ?? { tries: 0 }
        const idle = query.state.fetchStatus !== 'fetching'
        if (wait.timer === undefined && idle && canAsk() && mayRecover(query.state.error)) {
          const delay = RETRY_WAITS_MS[Math.min(wait.tries, RETRY_WAITS_MS.length - 1)]
          wait.timer = setTimeout(() => {
            wait.timer = undefined
            wait.tries += 1
            // What it does next is told by the cache, or by the read ending.
            void readAgain(query)
              .catch(() => undefined)
              .finally(check)
          }, delay)
          waits.set(hash, wait)
        }
      }
    }

    function pause() {
      waits.forEach((wait) => clearTimeout(wait.timer))
      waits.clear()
    }

    /** Hidden or offline nothing is asked; coming back starts from the shortest wait. */
    function resume() {
      pause()
      if (canAsk()) {
        check()
      }
    }

    // The registry hears of a failure from the same cache event, so both are read after it.
    let queued = false
    let stopped = false

    const later = () => {
      if (!queued) {
        queued = true
        queueMicrotask(() => {
          queued = false
          if (!stopped) {
            check()
          }
        })
      }
    }

    const unwatch = [cache.subscribe(later), registry.subscribe(later)]
    document.addEventListener('visibilitychange', resume)
    addEventListener('online', resume)
    addEventListener('offline', resume)
    check()
    return () => {
      stopped = true
      pause()
      unwatch.forEach((stop) => stop())
      document.removeEventListener('visibilitychange', resume)
      removeEventListener('online', resume)
      removeEventListener('offline', resume)
    }
  }, [client, scope, batchId])
}
