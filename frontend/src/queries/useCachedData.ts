import { useCallback, useSyncExternalStore } from 'react'
import { hashKey, notifyManager, useQueryClient, type QueryKey } from '@tanstack/react-query'

/**
 * Another screen's settled read, taken from the cache without an observer, so that screen's fetch
 * options stay in force. Data is withheld, not shown as current, once its read fails or pauses, or
 * once it is invalidated with no refresh under way (its owning screen is closed). `lastKnown` keeps
 * giving it then, for a label that is better out of date than missing.
 */
export function useCachedData<T>(
  queryKey: QueryKey | undefined,
  { lastKnown = false }: { lastKnown?: boolean } = {},
): T | undefined {
  const cache = useQueryClient().getQueryCache()
  const hash = queryKey ? hashKey(queryKey) : undefined
  // Batched as React Query's own hooks do: a query built while another component renders must not
  // update this one mid-render.
  const subscribe = useCallback(
    (notify: () => void) => cache.subscribe(notifyManager.batchCalls(notify)),
    [cache],
  )
  const read = useCallback(() => {
    const state = hash ? cache.get(hash)?.state : undefined
    const current =
      lastKnown ||
      (state?.status === 'success' &&
        state.fetchStatus !== 'paused' &&
        !(state.isInvalidated && state.fetchStatus === 'idle'))
    return current ? (state?.data as T | undefined) : undefined
  }, [cache, hash, lastKnown])

  return useSyncExternalStore(subscribe, read)
}
