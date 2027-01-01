import type { BatchAttentionDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { useServerScope, useRetainedPollInterval } from '#/context'

export type AttentionClient = { read: (batchId: string) => Promise<BatchAttentionDto> }

/**
 * Tab badges and the need-you panel read this one projection, so they never disagree.
 * The batch revision is part of the key, so an accepted edit reads fresh counts.
 */
export function useBatchAttention(
  client: AttentionClient | undefined,
  batchId: string,
  revision: string | undefined,
) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()

  return useFreshRead({
    queryKey: serverQueryKey(scope, 'attention', batchId, revision ?? 'unknown'),
    queryFn: () => client!.read(batchId),
    enabled: client !== undefined,
    refetchInterval: pollInterval,
    keepPrevious: true,
  })
}
