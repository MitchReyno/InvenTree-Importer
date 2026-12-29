import { randomUUID } from 'node:crypto'
import type { CapturePurchaseOrderDto, CaptureSettingsIntentDto } from '@invimport/contracts'
import { supplierSettings } from './new-supplier.ts'

type Order = CaptureSettingsIntentDto['order']
type Supplier = Extract<
  CaptureSettingsIntentDto['supplier']['selection'],
  { mode: 'existing' }
>['reference']

export const orderSetting = (
  fields: Partial<CapturePurchaseOrderDto> = {},
): CapturePurchaseOrderDto => ({
  enabled: true,
  draft_id: randomUUID(),
  receiving: 'receive',
  missing_sku: 'link',
  ...fields,
})

/** A save of a batch's settings that asks for an order from a supplier InvenTree has. */
export function orderedSettings(
  supplier: Supplier,
  purchaseOrder: CapturePurchaseOrderDto | undefined,
  order: Partial<Order> = {},
) {
  const settings = supplierSettings([])
  return {
    ...settings,
    intent: {
      ...settings.intent,
      supplier: {
        absent: false,
        selection: { mode: 'existing' as const, reference: supplier },
      },
      order: { ...settings.intent.order, ...order },
      ...(purchaseOrder ? { purchase_order: purchaseOrder } : {}),
    },
  }
}
