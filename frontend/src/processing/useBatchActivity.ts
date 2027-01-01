import { useQuery, useQueryClient } from '@tanstack/react-query'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { useReadFailed } from '#/queries/standing'
import { useReadAfterHint } from '#/queries/useReadAfterHint'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { useRetainedPollInterval, useServerScope } from '#/context'
import type { ProcessingClient } from './types'

/**
 * Processing's recent activity across the batch's sessions, under the batch's Processing key so
 * the live hints and polls that refresh Processing refresh it too. Off without a session read.
 */
export function useBatchActivity(read: ProcessingClient['batchActivity'], batchId: string) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const queryClient = useQueryClient()
  const queryKey = serverQueryKey(scope, 'processing', batchId, 'activity')
  // Reconciliation leaves a failed read to this owner, so it retries while failed.
  const refetchInterval = useRecoveryInterval(queryKey, read !== undefined, pollInterval)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, () => read!(batchId)),
    enabled: read !== undefined,
    refetchInterval,
  })
  // Current for display once a read started after the last relevant hint, or its cursor covers it.
  const current = useReadAfterHint(read ? queryKey : undefined, 'shown')
  const failed = useReadFailed(queryKey)
  return { query, current, failed }
}
