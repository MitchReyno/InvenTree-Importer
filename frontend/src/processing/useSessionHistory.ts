import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { freshReads } from '#/queries/fresh-reads'
import { useReadStanding } from '#/queries/standing'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { useReportRefreshing, useRetainedPollInterval, useServerScope } from '#/context'
import {
  readRange,
  shownHistory,
  showsOlder,
  type NewestRead,
  type RangeRead,
} from './history-range'
import { mergeNewestPage } from './session-history'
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
  const refetchInterval = useRecoveryInterval(queryKey, true, pollInterval)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, () =>
      readNewestHistory(read, batchId, jobId, attemptId),
    ),
    // Reconciliation leaves a failed read to this owner, so it retries while failed.
    refetchInterval,
  })
  useReportRefreshing(query.data !== undefined && query.isFetching)
  return query
}

/** How often entries below the newest page are read again, at most, as each read is every page. */
export const OLDER_REFRESH_MS = 10_000

/** How many times Load older starts over when a live update cancels its read. */
const LOAD_OLDER_TRIES = 3

/**
 * The session page's history, of every session of the job or of `attemptId`'s. The newest page is
 * read on every live hint. Entries below it, loaded by the operator or pushed off it since, are read
 * again together with it, in one read of the whole range at a slower pace.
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

  const keyOf = (view: 'page' | 'range') =>
    serverQueryKey(scope, 'processing', batchId, 'history', jobId, view, attemptId ?? 'all')

  const queryKey = keyOf('page')
  const rangeKey = keyOf('range')
  const [older, setOlder] = useState<'idle' | 'loading' | 'failed' | 'none'>('idle')
  const further = useRef(false)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, async (): Promise<NewestRead> => {
      const { readOrder, ...page } = await readNewestHistory(read, batchId, jobId, attemptId)

      return {
        ...mergeNewestPage(queryClient.getQueryData<NewestRead>(queryKey), page),
        readOrder,
        page,
      }
    }),
    // Reconciliation leaves a failed read to this owner, so it retries while failed.
    refetchInterval: useRecoveryInterval(queryKey, true, pollInterval),
  })
  useReportRefreshing(query.data !== undefined && query.isFetching)
  const standing = useReadStanding(queryKey)
  const rangeStanding = useReadStanding(rangeKey)

  const held = () =>
    shownHistory(
      queryClient.getQueryData<NewestRead>(queryKey),
      queryClient.getQueryData<RangeRead>(rangeKey),
    )

  const range = useQuery({
    queryKey: rangeKey,
    queryFn: freshReads(queryClient).track(rangeKey, (): Promise<RangeRead> =>
      readRange(
        (before) =>
          attemptId ? read(batchId, jobId, before, attemptId) : read(batchId, jobId, before),
        nextHistoryOrder(),
        { through: held()?.entries.at(-1), further: further.current },
      ),
    ),
    enabled: showsOlder(query.data, held()),
    // Each hint would start another read of every page, so this paces them itself.
    meta: { liveReconcile: false },
    refetchInterval: useRecoveryInterval(
      rangeKey,
      true,
      rangeStanding === 'current' ? pollInterval && OLDER_REFRESH_MS : OLDER_REFRESH_MS,
    ),
  })
  const history = shownHistory(query.data, range.data)

  /** Reads the range again and, for Load older, one page further. */
  async function readAgain() {
    for (let tries = 0; tries < LOAD_OLDER_TRIES; tries += 1) {
      const before = queryClient.getQueryData<RangeRead>(rangeKey)?.readOrder
      const result = await range.refetch()
      if (result.isError || result.data?.readOrder !== before) {
        return result
      }
    }
    return undefined
  }

  async function loadOlder() {
    if (history?.below === undefined || older === 'loading') {
      return
    }
    setOlder('loading')
    further.current = true
    const oldest = history.entries.at(-1)?.id
    const result = await readAgain()
    further.current = false
    if (!result || result.isError) {
      setOlder('failed')
    } else {
      setOlder(result.data?.entries.at(-1)?.id === oldest ? 'none' : 'idle')
    }
  }

  return {
    query,
    history,
    loadOlder,
    older,
    /**
     * How the entries below the newest page stand, while any show. While live updates are off a
     * change can go unseen between reads, so `polled` asks for the time even when they are current.
     */
    olderRead: showsOlder(query.data, history)
      ? {
          at: range.dataUpdatedAt,
          standing: rangeStanding,
          polled: pollInterval !== false,
          checkNow: () => void readAgain(),
        }
      : undefined,
    /** The newest page's last re-read failed or paused; what is shown is the last copy. */
    refreshFailed: standing === 'unavailable',
    /** How the newest page stands, status lines aside. */
    standing,
  }
}
