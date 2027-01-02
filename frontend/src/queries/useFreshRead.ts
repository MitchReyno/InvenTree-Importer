import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import {
  hashKey,
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseQueryResult,
} from '@tanstack/react-query'
import type { Standing } from './standing'
import { freshReads } from './fresh-reads'

export type FreshPhase = 'empty' | 'cached' | 'refreshing' | 'current' | 'failed'

/** How often a visible read that failed tries again on its own key. */
export const FAILED_READ_RECOVERY_MS = 15_000

/**
 * The poll interval for a tracked read: a failed read, or one the registry marks unavailable,
 * retries every 15 s on its own key while visible (`enabled`), however its owner otherwise polls.
 */
export function recoveryInterval(
  client: QueryClient,
  queryKey: QueryKey,
  enabled: boolean,
  refetchInterval: number | false | undefined,
) {
  const recovering =
    client.getQueryState(queryKey)?.status === 'error' ||
    (enabled && freshReads(client).unavailableSinceRead(queryKey))
  return recovering
    ? Math.min(refetchInterval || FAILED_READ_RECOVERY_MS, FAILED_READ_RECOVERY_MS)
    : refetchInterval
}

/**
 * `recoveryInterval` for a plain `useQuery` owner: it also re-renders on registry changes, so a
 * read the registry marks unavailable starts recovering.
 */
export function useRecoveryInterval(
  queryKey: QueryKey,
  enabled: boolean,
  refetchInterval: number | false | undefined,
) {
  const client = useQueryClient()
  const registry = freshReads(client)
  useSyncExternalStore(
    useCallback((notify: () => void) => registry.subscribe(notify), [registry]),
    () => registry.version(),
  )
  return recoveryInterval(client, queryKey, enabled, refetchInterval)
}

/** Why a read's commands wait: a read still to land, or one that failed. */
export type FreshReason = 'Updating…' | 'Status unavailable'

export interface FreshReadOptions<T> {
  queryKey: QueryKey
  queryFn: () => Promise<T>
  enabled?: boolean
  /** Milliseconds, or how to work them out from the data as each read lands. */
  refetchInterval?: number | false | ((data: T | undefined) => number | false)
  /** Keeps that interval while another browser tab is in front. */
  refetchIntervalInBackground?: boolean
  /** A page's own test of the data, such as a matching capture revision, for the `current` phase. */
  current?: (data: T) => boolean
  /** Display-only data restored from session storage; shown while the query has none. */
  restored?: T
  /**
   * Shows the previous key's data while a new key is first read; it never verifies the new key.
   * `unless-failed` shows nothing instead when the previous key's last read failed.
   */
  keepPrevious?: boolean | 'unless-failed'
}

export interface FreshRead<T> {
  query: UseQueryResult<T>
  /** The query's data, else the restored snapshot. */
  data: T | undefined
  /** The data shown is a restored snapshot, not a read made in this tab's session. */
  restored: boolean
  phase: FreshPhase
  /** A read whose request started after this observer mounted is in the cache. */
  verified: boolean
  /** Verified, and not failed or paused. Commands that carry a revision gate on this. */
  commandsReady: boolean
  /**
   * The start order of the last network read made since this observer mounted. Unlike `verified`, a
   * later failure keeps it, so it says what the page has learned, not what a command may rely on.
   */
  lastRead?: number
  /** Commands ready on a read that started after the last live hint, for commands with no revision. */
  settledAfterHint: boolean
  /** The shown read started after every hint relevant to what it displays. */
  displayCurrent: boolean
  /** The shown read's non-status fields are current: status-only hints never clear this. */
  nonStatusCurrent: boolean
  /** How the shown read's non-status fields stand, for a display that says so. */
  standing: Standing
  /**
   * The verified read's data. A revision-checked command dispatches from it while a later read
   * that a hint overtook is on screen.
   */
  verifiedData: T | undefined
  reason?: FreshReason
  /** The same tests on the cache as it is now, for a check at dispatch. */
  commandsReadyNow: () => boolean
  /**
   * As `commandsReadyNow`, for a screen that shows `verifiedData` and sends a revision with each
   * command: a retained read a hint overtook may have landed since, but what is shown still stands.
   */
  verifiedDataReadyNow: () => boolean
  /** When `verifiedData`'s read started, in the registry's order. */
  verifiedOrder: number | undefined
  settledAfterHintNow: () => boolean
  /** `current` checked on the cache now: verified, settled, the shown read, and the page's test. */
  currentNow: () => boolean
}

/**
 * A server read with its freshness. Every caller of a query key goes through this hook, so every
 * request for that key is numbered and only a request this observer saw start can verify it.
 */
export function useFreshRead<T>({
  queryKey,
  queryFn,
  enabled = true,
  refetchInterval,
  refetchIntervalInBackground,
  current,
  restored,
  keepPrevious = false,
}: FreshReadOptions<T>): FreshRead<T> {
  const client = useQueryClient()
  const registry = freshReads(client)
  const hash = hashKey(queryKey)
  const [observer] = useState(() => Symbol('fresh-read'))
  // The order this observer mounted at, per registry and key; a new key or scope mounts it again.
  const [mount, setMount] = useState<{ registry: unknown; hash: string; order: number } | null>(
    null,
  )
  const mounted = mount?.registry === registry && mount.hash === hash ? mount : null

  // Before TanStack's subscription (a passive effect) starts the mount fetch, so that request
  // starts after this mount order.
  useLayoutEffect(() => {
    if (!enabled) {
      setMount(null)
      return
    }
    const order = mounted?.order ?? registry.nextOrder()
    if (!mounted) {
      setMount({ registry, hash, order })
    }
    return registry.observe(queryKey, observer, order)
    // The hash stands for the key, and `mounted` only changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registry, hash, enabled, observer])

  const query = useQuery<T>({
    queryKey,
    queryFn: registry.track(queryKey, () => queryFn()),
    enabled,
    refetchInterval:
      typeof refetchInterval === 'function'
        ? ({ state }) => recoveryInterval(client, queryKey, enabled, refetchInterval(state.data))
        : recoveryInterval(client, queryKey, enabled, refetchInterval),
    refetchIntervalInBackground,
    placeholderData:
      keepPrevious === 'unless-failed'
        ? keepUnlessFailed(registry)
        : keepPrevious
          ? keepPreviousData
          : undefined,
  })
  useSyncExternalStore(
    useCallback((notify) => registry.subscribe(notify), [registry]),
    () => registry.version(),
  )

  const mountOrder = mounted?.order
  // A replacement that ran out of time is a failure too, until a newer read lands.
  const failed =
    query.isError || query.fetchStatus === 'paused' || registry.unavailableSinceRead(queryKey)
  const verified = enabled && registry.verified(queryKey, mountOrder)
  const settledAfterHint = enabled && registry.settledAfterHint(queryKey, mountOrder)
  const data = query.data ?? restored
  const displayCurrent = enabled && registry.adoptedAfterHint(queryKey)
  const nonStatusCurrent = enabled && registry.nonStatusCurrent(queryKey)
  const phase = freshPhase({
    failed,
    hasData: data !== undefined,
    // A shown read a relevant hint has since made stale is refreshing until its successor lands.
    fetching: query.isFetching || (verified && !displayCurrent),
    current: verified && query.data !== undefined && (current?.(query.data) ?? true),
  })

  const renderedRead = registry.adoptedOrder(queryKey)
  const verifiedOrder = verified ? registry.verifiedOrder(queryKey) : undefined
  const lastRead = registry.lastReadOrder(queryKey)
  const readSinceMount =
    enabled && mountOrder !== undefined && lastRead !== undefined && lastRead > mountOrder

  function healthyNow() {
    registry.checkCoverage()
    const state = client.getQueryState(queryKey)

    return (
      state?.status === 'success' &&
      state.fetchStatus !== 'paused' &&
      !registry.unavailableSinceRead(queryKey)
    )
  }

  // At dispatch the cache must still hold the read this render showed: a newer one may have
  // changed what the command would act on, so the operator sees it first.
  function readyNow(test: 'verified' | 'afterHint') {
    const healthy = healthyNow() && registry.adoptedOrder(queryKey) === renderedRead
    const proven =
      test === 'verified'
        ? registry.verified(queryKey, mountOrder) && registry.showsVerified(queryKey)
        : registry.settledAfterHint(queryKey, mountOrder)
    return enabled && healthy && proven
  }

  return {
    query,
    data,
    restored: query.data === undefined && restored !== undefined,
    phase,
    verified,
    lastRead: readSinceMount ? lastRead : undefined,
    // A control dispatches from what it shows, so it waits while a retained read is on screen.
    commandsReady: verified && !failed && registry.showsVerified(queryKey),
    settledAfterHint: settledAfterHint && !failed,
    displayCurrent,
    nonStatusCurrent,
    standing: failed
      ? 'unavailable'
      : nonStatusCurrent && !query.isPlaceholderData
        ? 'current'
        : 'updating',
    verifiedData: verified ? registry.verifiedData<T>(queryKey) : undefined,
    verifiedOrder,
    reason: freshReason(failed, verified),
    commandsReadyNow: () => readyNow('verified'),
    verifiedDataReadyNow: () =>
      enabled &&
      healthyNow() &&
      registry.verified(queryKey, mountOrder) &&
      registry.verifiedOrder(queryKey) === verifiedOrder,
    settledAfterHintNow: () => readyNow('afterHint'),
    currentNow: () => {
      const state = client.getQueryState<T>(queryKey)
      if (state?.fetchStatus !== 'idle' || state.data === undefined || !readyNow('verified')) {
        return false
      }
      return current?.(state.data) ?? true
    },
  }
}

/** `keepPreviousData`, except after the previous key's last read failed or outlasted its deadline. */
const keepUnlessFailed = (registry: ReturnType<typeof freshReads>) =>
  (<T>(
    previous: T | undefined,
    previousQuery?: { queryKey: QueryKey; state: { status: string } },
  ) =>
    previousQuery &&
    (previousQuery.state.status === 'error' ||
      registry.unavailableSinceRead(previousQuery.queryKey))
      ? undefined
      : previous) as typeof keepPreviousData

function freshPhase({
  failed,
  hasData,
  fetching,
  current,
}: {
  failed: boolean
  hasData: boolean
  fetching: boolean
  current: boolean
}): FreshPhase {
  if (failed) {
    return 'failed'
  }
  if (!hasData) {
    return 'empty'
  }
  if (fetching) {
    return 'refreshing'
  }
  return current ? 'current' : 'cached'
}

function freshReason(failed: boolean, verified: boolean): FreshReason | undefined {
  if (failed) {
    return 'Status unavailable'
  }
  return verified ? undefined : 'Updating…'
}
