import type { ApplyTargetDto, ConnectionStatusDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useCachedData } from '#/queries/useCachedData'
import { useServerScope } from '#/context'

/** Where approvals write, as the server's connection status says. Never holds a token. */
export interface ApprovalTarget {
  writes: ApplyTargetDto
  /** The designated target's label. */
  label: string | null
  /** The InvenTree user a designated target is written as. */
  writer: string | null
  /** Whether approvals add stock with its stock details and tags. */
  stockDetails: boolean
  /** Whether a batch can ask for a purchase order. */
  purchaseOrders: boolean
}

/** Undefined until a server that reports it has answered. */
export function approvalTarget(
  target: Partial<ConnectionStatusDto['target']> | undefined,
): ApprovalTarget | undefined {
  if (!target?.writes) {
    return undefined
  }
  return {
    writes: target.writes,
    label: target.write_label ?? null,
    writer: target.writer_username ?? null,
    stockDetails: target.stock_details === true,
    purchaseOrders: target.purchase_orders === true,
  }
}

/** Approvals reach InvenTree through a designation: the local stack or an external server. */
export function designated(target: ApprovalTarget | undefined) {
  return target?.writes === 'local_inventree' || target?.writes === 'designated_server'
}

/** The one sentence the server menu and Settings › InvenTree use for where approvals write. */
export function approvalSentence(target: ApprovalTarget | undefined): string | undefined {
  if (!target) {
    return undefined
  }
  switch (target.writes) {
    case 'owned_test':
      return 'Approvals write only to this test InvenTree, never to a real one.'
    case 'local_inventree':
      return 'Approvals add records to the local development InvenTree.'
    case 'designated_server':
      return `Approvals add records to ${target.label ?? 'the designated InvenTree'}.`
    case 'none':
      return 'Approvals can’t write anywhere: this InvenTree is read-only.'
  }
}

/** What the approval action says it adds to: a designated target by its label. */
export function approvalDestination(target: ApprovalTarget | undefined) {
  return designated(target) && target?.label ? target.label : 'InvenTree'
}

/** Where approvals write, from the header's connection read; this never reads it again. */
export function useApprovalTarget() {
  const scope = useServerScope()
  const connection = useCachedData<ConnectionStatusDto>(serverQueryKey(scope, 'header-connection'))
  return approvalTarget(connection?.target)
}
