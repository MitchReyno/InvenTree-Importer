import { useCallback, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { freshReads } from '#/queries/fresh-reads'
import { recoveryInterval } from '#/queries/useFreshRead'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { useReportRefreshing, useRetainedPollInterval, useServerScope } from '#/context'
import { appendOlderPage, mergeNewestPage, type HeldHistory } from './session-history'
import { nextHistoryOrder } from './pending-sends'
import type { ProcessingClient } from './types'

type HistoryRead = NonNullable<ProcessingClient['history']>

/** Reads the newest page, placed in the order send receipts share, so a send can tell it's covered. */
export async function readNewestHistory(
  read: HistoryRead,
  batchId: string,
  jobId: string,
  attemptId?: string,
) {
  const readOrder = nextHistoryOrder()
  const page = attemptId
    ? await read(batchId, jobId, undefined, attemptId)
    : await read(batchId, jobId)

  return { ...page, readOrder }
}

/** A job's newest history page: of one session (`attemptId`), or of all its sessions. */
export function newestHistoryKey(
  scope: ServerScope,
  batchId: string,
  jobId: string,
  attemptId?: string,
) {
  return serverQueryKey(
    scope,
    'processing',
    batchId,
    'history',
    jobId,
    'newest',
    attemptId ?? 'all',
  )
}

/**
 * The drawer's history: only the newest page of its session (`attemptId`), or of the job's
 * sessions before the drawer has pinned one, re-read on every live hint or poll. Under the
 * batch's Processing key, so the same invalidations reach it.
 */
export function useNewestHistory(
  read: HistoryRead,
  batchId: string,
  jobId: string,
  attemptId?: string,
) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const queryClient = useQueryClient()
  const queryKey = newestHistoryKey(scope, batchId, jobId, attemptId)
  useRegistryUpdates()
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, () =>
      readNewestHistory(read, batchId, jobId, attemptId),
    ),
    // Reconciliation leaves a failed read to this owner, so it retries while failed.
    refetchInterval: recoveryInterval(queryClient, queryKey, true, pollInterval),
  })
  useReportRefreshing(query.data !== undefined && query.isFetching)
  return query
}

/**
 * The session page's history, of every session of the job or of `attemptId`'s: each read of the newest page merges into the entries already held,
 * which live in the cache so an answer's remount keeps the older pages loaded.
 */
export function useSessionPageHistory(
  read: HistoryRead,
  batchId: string,
  jobId: string,
  attemptId?: string,
) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(
    scope,
    'processing',
    batchId,
    'history',
    jobId,
    'page',
    attemptId ?? 'all',
  )
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed'>('idle')
  const registry = freshReads(queryClient)
  useRegistryUpdates()
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, async () => {
      const page = await readNewestHistory(read, batchId, jobId, attemptId)
      // Merged with what is held when the page lands, so an older page loaded meanwhile stays.
      const merged = mergeNewestPage(queryClient.getQueryData<HeldHistory>(queryKey), page)
      return { ...merged, readOrder: page.readOrder }
    }),
    // Reconciliation leaves a failed read to this owner, so it retries while failed.
    refetchInterval: recoveryInterval(queryClient, queryKey, true, pollInterval),
  })
  useReportRefreshing(query.data !== undefined && query.isFetching)
  // Load older writes the cache, which clears the query's error; the registry keeps the failure.
  const unavailable = registry.unavailableSinceRead(queryKey)

  async function loadOlder() {
    const cursor = queryClient.getQueryData<HeldHistory>(queryKey)?.before
    if (cursor === undefined || older === 'loading') {
      return
    }
    setOlder('loading')
    try {
      const page = await (attemptId
        ? read(batchId, jobId, cursor, attemptId)
        : read(batchId, jobId, cursor))
      // An older page only extends the newest read, so its freshness stays.
      freshReads(queryClient).merge<HeldHistory>(queryKey, (held) =>
        held ? appendOlderPage(held, page, cursor) : held,
      )
      setOlder('idle')
    } catch {
      setOlder('failed')
    }
  }

  return {
    query,
    loadOlder,
    older,
    /** The newest page's last re-read failed or paused; what is shown is the last copy. */
    refreshFailed: query.isRefetchError || query.fetchStatus === 'paused' || unavailable,
  }
}

/** Re-renders on registry changes, so a read the registry marks unavailable starts recovering. */
function useRegistryUpdates() {
  const registry = freshReads(useQueryClient())
  useSyncExternalStore(
    useCallback((notify: () => void) => registry.subscribe(notify), [registry]),
    () => registry.version(),
  )
}
