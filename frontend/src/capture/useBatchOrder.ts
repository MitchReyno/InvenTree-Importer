import type { ManualWorkspaceDto } from '@invimport/contracts'
import { batchOrder } from '#/changes/orders'
import { useRetainedPollInterval, useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import type { SettingsPorts, Snapshot } from './types'

/**
 * The order the batch's saved settings hold on to, from its rounds: undefined until they are read,
 * and null when none makes one. Nothing is read while the order is off.
 */
export function useBatchOrder(batch: Snapshot, read: SettingsPorts['workspace']) {
  const scope = useServerScope()
  const interval = useRetainedPollInterval()
  const saved = batch.settings_intent?.value.purchase_order
  const held = saved?.enabled ? saved.draft_id : null
  const { data, query } = useFreshRead<ManualWorkspaceDto>({
    queryKey: serverQueryKey(scope, 'manual', batch.id),
    queryFn: () => read!(),
    enabled: held !== null && read !== undefined,
    refetchInterval: interval,
  })
  const order = held === null ? null : data && batchOrder(data.runs, held)
  return { order, refresh: () => void query.refetch() }
}
