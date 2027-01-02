import { useCallback, useSyncExternalStore } from 'react'
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { freshReads } from './fresh-reads'
import { useReadAfterHint } from './useReadAfterHint'

/**
 * How a shown value stands: `current`, `updating` while a newer read is due, or `unavailable` while
 * the read that supplies it can't be made.
 */
export type Standing = 'current' | 'updating' | 'unavailable'

const WORST_FIRST = ['unavailable', 'updating', 'current'] as const

/** The standing of a value taken from several reads: the worst of theirs. */
export function worstStanding(standings: readonly Standing[]): Standing {
  return WORST_FIRST.find((standing) => standings.includes(standing)) ?? 'current'
}

/** A read of one batch that a value is shown from, and the Capture revision it was made at. */
export type BatchRead = { revision: string; standing: Standing }

/**
 * The standing of a value shown from reads of one batch. The newest Capture revision any read names,
 * `others` included, is the batch now, so what is shown from an older one is at best updating.
 */
export function batchStanding(
  shown: readonly BatchRead[],
  others: readonly (string | undefined)[] = [],
): Standing {
  const named = [...shown.map(({ revision }) => revision), ...others].filter(
    (revision) => revision !== undefined,
  )
  const newest = named.map(BigInt).reduce((left, right) => (right > left ? right : left), 0n)
  const behind = shown.some(({ revision }) => BigInt(revision) < newest)

  return worstStanding([...shown.map(({ standing }) => standing), behind ? 'updating' : 'current'])
}

/** Whether a read failed, paused or ran out of time, and no newer one has landed. */
export function readFailed(client: QueryClient, key: QueryKey) {
  const state = client.getQueryState(key)
  return (
    state?.status === 'error' ||
    state?.fetchStatus === 'paused' ||
    freshReads(client).unavailableSinceRead(key)
  )
}

/** How what one read says stands, status lines aside, for a read not made by `useFreshRead`. */
export function useReadStanding(key: QueryKey): Standing {
  const failed = useReadFailed(key)
  const current = useReadAfterHint(key, 'nonStatus')
  if (failed) {
    return 'unavailable'
  }

  return current ? 'current' : 'updating'
}

/** `readFailed` for a read another screen owns, following the cache. */
export function useReadFailed(key: QueryKey) {
  const client = useQueryClient()
  const subscribe = useCallback(
    (notify: () => void) => {
      const stopCache = client.getQueryCache().subscribe(notify)
      const stopReads = freshReads(client).subscribe(notify)
      return () => {
        stopCache()
        stopReads()
      }
    },
    [client],
  )

  return useSyncExternalStore(subscribe, () => readFailed(client, key))
}
