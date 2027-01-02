import { useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import type { AgentSessionFilter, AgentSessionListDto } from '@invimport/contracts'
import { freshReads } from '#/queries/fresh-reads'
import { recoveryInterval, useFreshRead } from '#/queries/useFreshRead'
import { useServerScope } from '#/context'
import { worstStanding } from '#/queries/standing'
import { usePushedLines, withPushedLine } from '#/processing/live-progress'
import { useReadsAfterHint } from '#/queries/useReadAfterHint'
import {
  mergedRows,
  rowsFromStalePages,
  sessionListKey,
  type SessionListRead,
} from './session-list'
import { useLocalDay } from './useLocalDay'

type Options = {
  filter: AgentSessionFilter
  /** Narrows the list, its counts and totals to one batch. */
  batchId?: string
  /** Opt in to bulk-resolved batch titles, subject labels and live-lot eligibility. */
  includeDisplay?: boolean
  enabled?: boolean
  refetchInterval?: number | false
}

/**
 * The session list under one filter: its newest page as a fresh read, so commands can wait on
 * it, and the pages Load more added after it. Each page is re-read with the others, so a live
 * hint refreshes every row shown.
 */
export function useSessionList(read: SessionListRead, options: Options) {
  const scope = useServerScope()
  const day = useLocalDay()
  const base = {
    filter: options.filter,
    ...day,
    ...(options.batchId ? { batch_id: options.batchId } : {}),
    ...(options.includeDisplay ? { include_display: 'true' as const } : {}),
  }
  const enabled = options.enabled ?? true
  const queryClient = useQueryClient()
  const lines = usePushedLines()
  // How many pages Load more added after the first; a new filter or batch starts from the newest.
  const listKey = `${options.filter}:${options.batchId ?? ''}`
  const [loaded, setLoaded] = useState({ key: listKey, extra: 0 })
  const extra = loaded.key === listKey ? loaded.extra : 0
  const fresh = useFreshRead<AgentSessionListDto>({
    queryKey: sessionListKey(scope, base),
    queryFn: () => read(base),
    enabled,
    refetchInterval: options.refetchInterval,
    // The chips stay in place while another filter's first read lands.
    keepPrevious: true,
  })
  // Each later page starts after the previous page as last read, never a stored cursor, so a
  // session that moves across a page boundary between reads is never skipped.
  const cursors: string[] = []
  let cursor = fresh.query.isPlaceholderData ? null : (fresh.query.data?.next_before ?? null)
  for (let page = 0; page < extra && cursor !== null; page += 1) {
    cursors.push(cursor)
    const held = queryClient.getQueryData<AgentSessionListDto>(
      sessionListKey(scope, { ...base, before: cursor }),
    )
    cursor = held ? held.next_before : null
  }
  const laterKeys = cursors.map((before) => sessionListKey(scope, { ...base, before }))
  const later = useQueries({
    queries: cursors.map((before, page) => ({
      queryKey: laterKeys[page],
      queryFn: freshReads(queryClient).track(laterKeys[page], () => read({ ...base, before })),
      enabled,
      // `fresh` re-renders on registry changes, so a page that fails starts retrying here.
      refetchInterval: recoveryInterval(
        queryClient,
        laterKeys[page],
        enabled,
        options.refetchInterval,
      ),
    })),
  })
  const laterCurrent = useReadsAfterHint(laterKeys, 'shown')
  const laterNonStatus = useReadsAfterHint(laterKeys, 'nonStatus')
  const registry = freshReads(queryClient)
  const laterHealthy = later.map(
    (page, index) =>
      !page.isError &&
      page.fetchStatus !== 'paused' &&
      !registry.unavailableSinceRead(laterKeys[index]),
  )
  const current = !fresh.query.isPlaceholderData
  const pages = current ? [fresh.query.data, ...later.map((page) => page.data)] : []
  const rowStale = rowsFromStalePages(pages, [fresh.nonStatusCurrent, ...laterNonStatus])
  const healthy = [fresh.phase !== 'failed', ...laterHealthy]
  const rowFailed = rowsFromStalePages(pages, healthy)
  const last = later.at(-1)
  const lastPage = cursors.length ? last?.data : fresh.query.data
  const next = current && cursors.length === extra ? (lastPage?.next_before ?? null) : null

  function loadMore() {
    if (next === null) {
      return
    }
    setLoaded({ key: listKey, extra: extra + 1 })
  }

  return {
    fresh,
    /** The selected filter's read; absent while only another filter's read is held. */
    list: current ? fresh.query.data : undefined,
    /** Shown until the selected filter's first read lands, so the chips stay in place. */
    previous: fresh.query.data,
    rows: mergedRows(pages).map((row) =>
      rowFailed.has(row.job_id) ? row : withPushedLine(row, lines),
    ),
    /**
     * Rows a page read before the last status hint supplied, with a newer read due: their status
     * lines may be old. A page that can't be read isn't updating, and `standing` says so.
     */
    statusStale: rowsFromStalePages(
      pages,
      [fresh.displayCurrent, ...laterCurrent].map((shown, page) => shown || !healthy[page]),
    ),
    /** Rows from a page a session change has made old: what they say beyond status may be too. */
    rowStale,
    /** Rows from a page whose own last read failed, paused or ran out of time. */
    rowFailed,
    /** How the counts, totals and every loaded row stand together. */
    standing: worstStanding([
      fresh.standing,
      rowFailed.size ? 'unavailable' : 'current',
      rowStale.size ? 'updating' : 'current',
    ]),
    canLoadMore: next !== null,
    loadingMore: last?.isPending === true && !last.isError,
    // A failed re-read of any added page counts: its rows stay but may be out of date.
    moreFailed: later.some((page) => page.isError),
    /** Load more has added a page, so its button stays as a focus target once all are in. */
    loadedMore: extra > 0,
    loadMore,
    /** Reads the page that failed again, from the same place. */
    retryMore: () => {
      for (const page of later) {
        if (page.isError) {
          void page.refetch()
        }
      }
    },
  }
}
