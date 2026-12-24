import type { BatchAttentionDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useCachedData } from '#/queries/useCachedData'
import { useServerScope } from '#/context'

type CachedBatch = { title: string; revision: string }

/**
 * The open batch's title and attention counts, from the reads the batch screen already holds.
 * Never fetches, so the header adds no requests and agrees with the batch's own tabs; a read that
 * has since failed gives nothing rather than stale counts.
 */
export function useCachedBatchReads(batchId: string | undefined) {
  const scope = useServerScope()
  const batch = useCachedData<CachedBatch>(
    batchId ? serverQueryKey(scope, 'capture', batchId) : undefined,
  )
  const revision = batch?.revision
  const attention = useCachedData<BatchAttentionDto>(
    batchId && revision ? serverQueryKey(scope, 'attention', batchId, revision) : undefined,
  )

  return { title: batch?.title, revision, attention }
}

/** The batch's title as last read, kept while its screen is closed and nothing refreshes it. */
// TODO(#1440): the cache drops an unused read after five minutes, and the title with it.
export function useKnownBatchTitle(batchId: string | undefined) {
  const scope = useServerScope()
  return useCachedData<CachedBatch>(
    batchId ? serverQueryKey(scope, 'capture', batchId) : undefined,
    { lastKnown: true },
  )?.title
}
