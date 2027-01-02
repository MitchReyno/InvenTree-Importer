import type { Pool, PoolClient } from 'pg'
import {
  savedBatchSettings,
  settingsAfter,
  settingsIntent,
  type CaptureSettingsIntentDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { hasEnded } from '#/execution/effects/order-steps.ts'
import { captureInTransaction, type OrderSettingsHook } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { claimsReader } from '#/execution/claims.service.ts'
import { transaction } from '#/db/database.ts'
import type { OrderReader } from '#/inventory/order-reads.ts'
import { LIST_MAX_TIMEOUT_MS } from '#/inventory/transport.ts'
import { changedOrderFields, leavesOrder, refusedNumber, takesOrder } from './order-settings.ts'

/** The claim that makes, or made, the order of a batch's settings, while nothing released it. */
async function heldOrder(
  client: PoolClient,
  { targetId }: Pick<CaptureBinding, 'targetId'>,
  sourceKey: string,
  settings: CaptureSettingsIntentDto | undefined,
) {
  const draftId = settings?.purchase_order?.draft_id
  if (draftId === undefined) {
    return null
  }
  const orders = await claimsReader(client).orders({ targetId, originalSourceKey: sourceKey })
  return orders.get(draftId)?.live ?? null
}

/**
 * Keeps the settings an order was made with as they are while it can still be added to. InvenTree
 * alone knows whether it can, so a save that leaves the order reads it first, outside any lock.
 */
export function orderSettings(
  pool: Pool,
  config: CaptureBinding,
  reader: OrderReader | undefined,
): OrderSettingsHook {
  return {
    async before(batchId, change) {
      const left = await transaction(pool, async (client) => {
        const { snapshot } = await captureInTransaction(client, config, batchId)
        const was = snapshot.settings_intent?.value
        const next = settingsAfter(savedBatchSettings(snapshot), change)
        if ('changed' in next) {
          // The save itself refuses it, under the batch's lock.
          return null
        }
        return leavesOrder(was, settingsIntent(next.settings))
          ? heldOrder(client, config, snapshot.source_id, was)
          : null
      })
      const pk = left?.state?.remotePks[0]
      if (!pk || !reader) {
        return null
      }
      const read = await reader.order(pk, LIST_MAX_TIMEOUT_MS)
      if (read.kind === 'unavailable') {
        return null
      }
      return { pk, ended: read.kind !== 'found' || hasEnded(read.value) }
    },

    async allow(
      client: PoolClient,
      { source_id: sourceKey, ...before }: CaptureSnapshotDto,
      next,
      shown,
    ) {
      const was = before.settings_intent?.value
      const now = settingsIntent(next.settings)
      if (refusedNumber(was, now)) {
        fail('order_number_too_long')
      }
      if (takesOrder(was, now) && (await heldOrder(client, config, sourceKey, now))) {
        // It was left because it ended. A new order needs an ID of its own.
        fail('order_ended', 409)
      }
      const held = was?.purchase_order?.enabled
        ? await heldOrder(client, config, sourceKey, was)
        : null
      // No round adds to one that was deleted, or that the operator kept though it differs.
      if (!was || !held || held.outcome === 'gone' || held.outcome === 'kept') {
        return
      }
      if (leavesOrder(was, now)) {
        const pk = held.state?.remotePks[0]
        if (!pk) {
          fail('order_unsettled', 409)
        }
        if (shown?.pk !== pk) {
          fail('order_unreadable', 409)
        }
        return shown.ended ? undefined : fail('order_already_made', 409)
      }
      const changed = changedOrderFields(
        { intent: was, drafts: before.reference_drafts },
        { intent: now, drafts: next.drafts },
      )
      if (changed.length) {
        fail('order_already_made', 409, changed)
      }
    },
  }
}
