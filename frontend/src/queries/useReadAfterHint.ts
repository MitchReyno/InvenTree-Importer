import { useCallback, useSyncExternalStore } from 'react'
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { freshReads } from './fresh-reads'

/**
 * How current a tracked read must be: `shown` for status text, `nonStatus` for the other fields
 * a display shows (status-only traffic leaves them current), `settled` for a command.
 */
export type AfterHint = 'shown' | 'nonStatus' | 'settled'

/**
 * Whether one tracked read holds a successful result current for the last live hint. `shown`
 * counts display hints and cursor coverage; `settled` needs a verified read started after the last
 * command-relevant hint, for a command checked at dispatch, and survives a display-only refetch.
 */
export function readAfterHint(client: QueryClient, key: QueryKey, level: AfterHint) {
  const state = client.getQueryState(key)
  const registry = freshReads(client)
  if (state?.status !== 'success' || state.fetchStatus === 'paused') {
    return false
  }
  if (level === 'settled') {
    // Any tracked request verifies it, so the order to compare from is the start.
    return registry.settledAfterHint(key, 0)
  }
  if (level === 'nonStatus') {
    return registry.nonStatusCurrent(key)
  }

  return registry.adoptedAfterHint(key)
}

/** `readAfterHint` for one read, following the cache and live hints; false without a key. */
export function useReadAfterHint(key: QueryKey | undefined, level: AfterHint) {
  const client = useQueryClient()
  const subscribe = useCallback(
    (notify: () => void) => {
      const stopCache = client.getQueryCache().subscribe(notify)
      const stopHints = freshReads(client).subscribe(notify)
      return () => {
        stopCache()
        stopHints()
      }
    },
    [client],
  )

  return useSyncExternalStore(subscribe, () => (key ? readAfterHint(client, key, level) : false))
}

/** `readAfterHint` for each of several reads, in order. */
export function useReadsAfterHint(keys: readonly QueryKey[], level: AfterHint) {
  const client = useQueryClient()
  const subscribe = useCallback(
    (notify: () => void) => {
      const stopCache = client.getQueryCache().subscribe(notify)
      const stopHints = freshReads(client).subscribe(notify)
      return () => {
        stopCache()
        stopHints()
      }
    },
    [client],
  )
  // A string snapshot, so an unchanged answer is equal between renders.
  const snapshot = useSyncExternalStore(subscribe, () =>
    keys.map((key) => (readAfterHint(client, key, level) ? '1' : '0')).join(''),
  )
  return [...snapshot].map((flag) => flag === '1')
}

/** Whether a read's adopted request started after live coverage was last lost (true if never). */
export function useReadAfterLoss(key: QueryKey) {
  const client = useQueryClient()
  const subscribe = useCallback(
    (notify: () => void) => freshReads(client).subscribe(notify),
    [client],
  )

  return useSyncExternalStore(subscribe, () => freshReads(client).adoptedAfterLoss(key))
}

/** Whether read `a`'s adopted request started after read `b`'s; false while `a` has none. */
export function useReadNewer(a: QueryKey | undefined, b: QueryKey) {
  const client = useQueryClient()
  const subscribe = useCallback(
    (notify: () => void) => freshReads(client).subscribe(notify),
    [client],
  )

  return useSyncExternalStore(subscribe, () => {
    const registry = freshReads(client)
    const own = a ? registry.adoptedOrder(a) : undefined
    const other = registry.adoptedOrder(b)
    return own !== undefined && (other === undefined || own > other)
  })
}
