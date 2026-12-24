import type { ExistingPartHoldingsDto } from '@invimport/contracts'
import { useServerScope, useWritesBlocked } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead, type FreshPhase } from '#/queries/useFreshRead'
import type { RecordsClient } from './useBatchRecords'

/** `off`: nothing to read here. `closed`: the page must be reloaded before it reads again. */
export type ExistingPartState = 'off' | 'closed' | 'reading' | 'failed' | 'read'

function stateOf(on: boolean, closed: boolean, phase: FreshPhase): ExistingPartState {
  if (!on) {
    return 'off'
  }
  if (closed) {
    return 'closed'
  }
  if (phase === 'failed') {
    return 'failed'
  }
  return phase === 'empty' ? 'reading' : 'read'
}

/**
 * What one existing Part holds in InvenTree, read whenever the caller mounts. `ready` says this
 * mount's own read succeeded, so a change may be confirmed over what it shows.
 */
export function useExistingPart(
  readPart: RecordsClient['existingPart'],
  batchId: string,
  partPk: string,
  wanted: boolean,
) {
  const scope = useServerScope()
  const closed = useWritesBlocked() === 'update_required'
  const on = wanted && readPart !== undefined
  const read = useFreshRead<ExistingPartHoldingsDto>({
    queryKey: serverQueryKey(scope, 'existing-part', batchId, partPk),
    queryFn: () => readPart!(batchId, partPk),
    enabled: on && !closed,
  })
  return {
    holdings: on ? read.data : undefined,
    state: stateOf(on, closed, read.phase),
    ready: on && !closed && read.commandsReady,
    fetching: read.query.isFetching,
    readAgain: () => read.query.refetch(),
  }
}
