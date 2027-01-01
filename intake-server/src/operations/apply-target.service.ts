import type { Pool, PoolClient } from 'pg'
import type { ApplyTargetDto } from '@invimport/contracts'
import { loadDesignation } from '#/execution/designation.service.ts'
import { stockDetailsAdmitted } from '#/execution/effects/effects-capability.ts'
import { selectTargetDeployment } from '#/execution/deployments.service.ts'

/** Where approvals write, as readiness and connection status report it. Holds no secret. */
export interface ApplyTargetView {
  writes: ApplyTargetDto
  /** The designation's label; null unless the deployment is designated. */
  label: string | null
  /** The InvenTree user a designated deployment writes as. */
  writer: string | null
  /** The deployment adds stock with its stock details and tags. */
  stockDetails: boolean
  /** A batch can ask for a purchase order. */
  purchaseOrders: boolean
}

/** Off until orders are qualified on a real server; Capture refuses the setting until then too. */
const PURCHASE_ORDERS = false

const NONE: ApplyTargetView = {
  writes: 'none',
  label: null,
  writer: null,
  stockDetails: false,
  purchaseOrders: false,
}

/**
 * Derives where approvals write from the deployment the API was started with: a designated
 * deployment writes to the local stack or an external server, any other deployment of this
 * target is the owned fake's, and no deployment (a read-only target) writes nowhere.
 */
export async function applyTarget(
  client: Pool | PoolClient,
  deploymentId: string | undefined,
  targetId: string,
): Promise<ApplyTargetView> {
  if (!deploymentId) {
    return NONE
  }
  const designation = await loadDesignation(client, deploymentId)
  if (designation) {
    if (designation.targetId !== targetId) {
      return NONE
    }
    return {
      writes: designation.kind === 'local' ? 'local_inventree' : 'designated_server',
      label: designation.label,
      writer: designation.writerUsername,
      stockDetails: stockDetailsAdmitted(designation.capability),
      purchaseOrders: PURCHASE_ORDERS,
    }
  }
  const [owned] = await selectTargetDeployment(client, deploymentId, targetId)
  return owned
    ? {
        writes: 'owned_test',
        label: null,
        writer: null,
        stockDetails: stockDetailsAdmitted(owned.capability),
        purchaseOrders: PURCHASE_ORDERS,
      }
    : NONE
}
