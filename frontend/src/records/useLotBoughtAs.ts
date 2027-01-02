import type { LotBoughtAsDto } from '@invimport/contracts'
import { useServerScope, useWritesBlocked } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import type { RecordsClient } from './useBatchRecords'

/**
 * What one lot on the batch's order could have been bought as. Any edit can change that, so each
 * revision is read anew, over what the last one showed. `ready` says this revision's read succeeded.
 */
export function useLotBoughtAs(
  readBoughtAs: RecordsClient['boughtAs'],
  batchId: string,
  lotId: string,
  revision: string,
  /** False while the lot goes on no order, when there is nothing to read. */
  ordered: boolean,
) {
  const scope = useServerScope()
  const closed = useWritesBlocked() === 'update_required'
  const read = useFreshRead<LotBoughtAsDto>({
    queryKey: serverQueryKey(scope, 'bought-as', batchId, lotId, revision),
    queryFn: () => readBoughtAs!(batchId, lotId),
    enabled: ordered && readBoughtAs !== undefined && !closed,
    keepPrevious: true,
  })
  return {
    boughtAs: read.data,
    /** `boughtAs` is what an earlier revision's read showed. */
    earlier: read.query.isPlaceholderData,
    /** The page must be reloaded before it reads again. */
    closed,
    failed: read.phase === 'failed' || read.data?.state === 'unavailable',
    ready: !closed && read.commandsReady,
    fetching: read.query.isFetching,
    readAgain: () => read.query.refetch(),
  }
}
