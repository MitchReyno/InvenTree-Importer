import { hashKey, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useCallback, useRef, useSyncExternalStore } from 'react'

import { useNow } from '#/browser/useNow'
import { useOnline } from '#/browser/useOnline'
import { useIntakeConnection, useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'

/** Matches the header's connection freshness contract. */
export const APPLICATION_FRESH_MS = 60_000
const CLOCK_MS = 5_000

type ConnectionSnapshot = {
  status: 'pending' | 'error' | 'success'
  fetchStatus: 'fetching' | 'paused' | 'idle'
  dataUpdatedAt: number
}

const EMPTY_SNAPSHOT: ConnectionSnapshot = {
  status: 'pending',
  fetchStatus: 'idle',
  dataUpdatedAt: 0,
}

/**
 * Passively observes the masthead's scoped connection cache entry without installing a second
 * query observer or overriding its query function.
 */
function usePassiveConnectionState(queryKey: QueryKey): ConnectionSnapshot {
  const queryClient = useQueryClient()
  const keyHash = hashKey(queryKey)
  const last = useRef<ConnectionSnapshot>(EMPTY_SNAPSHOT)

  const subscribe = useCallback(
    (notify: () => void) =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.query.queryHash === keyHash) {
          notify()
        }
      }),
    [queryClient, keyHash],
  )

  const getSnapshot = useCallback((): ConnectionSnapshot => {
    const query = queryClient.getQueryCache().get(keyHash)
    if (!query) {
      return EMPTY_SNAPSHOT
    }
    const { status, fetchStatus, dataUpdatedAt } = query.state
    const previous = last.current
    if (
      previous.status === status &&
      previous.fetchStatus === fetchStatus &&
      previous.dataUpdatedAt === dataUpdatedAt
    ) {
      return previous
    }
    const next: ConnectionSnapshot = { status, fetchStatus, dataUpdatedAt }
    last.current = next
    return next
  }, [queryClient, keyHash])

  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_SNAPSHOT)
}

/**
 * Editing needs a fresh scoped observation of the application API: the header's shared
 * connection read or this batch's own capture read, succeeded within 60 seconds and not now
 * failing. No probe loop is added. A suspended page becomes stale until a read refreshes.
 */
export function useApplicationAvailable(captureUpdatedAt: number, captureFailing: boolean) {
  const scope = useServerScope()
  const connection = usePassiveConnectionState(serverQueryKey(scope, 'header-connection'))
  const now = useNow(CLOCK_MS)
  const online = useOnline()
  const intake = useIntakeConnection()
  const connectionFailing = connection.status === 'error' || connection.fetchStatus === 'paused'
  const observedAt = Math.max(connection.dataUpdatedAt, captureUpdatedAt)
  const fresh = observedAt > 0 && now - observedAt <= APPLICATION_FRESH_MS
  const local = intake?.contact !== 'disconnected' && observedAt >= (intake?.recoveredAt ?? 0)
  return local && online && !connectionFailing && !captureFailing && fresh
}
