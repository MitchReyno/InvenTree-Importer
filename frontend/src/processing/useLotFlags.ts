import type { LotFlagsDto } from '@invimport/contracts'
import { useApiClients, useRetainedPollInterval, useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead, type FreshRead } from '#/queries/useFreshRead'

/**
 * What agents flagged on the batch's live lots. Under the batch's Processing key, so the live
 * hints, polls and refreshes that reach Processing reach it too.
 */
export function useLotFlags(batchId: string): FreshRead<LotFlagsDto> {
  const { processing } = useApiClients()
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const enabled = processing?.flags !== undefined
  return useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batchId, 'flags'),
    queryFn: () => processing!.flags!(batchId),
    enabled,
    refetchInterval: enabled ? pollInterval : false,
  })
}
