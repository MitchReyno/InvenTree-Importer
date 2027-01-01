import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { useApiClients, useRetainedPollInterval, useServerScope } from '#/context'

/**
 * A lot's identity revision now, read only while there is a lot to ask about. It shares the Match
 * step's read, so the live hints and polls that reach Processing reach it too.
 */
export function useIdentityRevision(batchId: string, lotId: string | undefined) {
  const { processing } = useApiClients()
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const enabled = lotId !== undefined && processing?.match !== undefined
  const fresh = useFreshRead({
    queryKey: serverQueryKey(scope, 'processing', batchId, 'match'),
    queryFn: () => processing!.match!(batchId),
    enabled,
    refetchInterval: enabled ? pollInterval : false,
  })
  return fresh.data?.lots.find((lot) => lot.lot_id === lotId)?.identity_revision
}
