import type { HeldLine, HeldOrder } from '#/inventory/order-reads.ts'
import { sameDecimal } from '#/inventory/exact-decimals.ts'
import type { EffectsPlan, EffectsStockOperation } from './effects-plan.ts'
import { orderStepKey, receivedLots } from './purchase-order-plan.ts'

/** What the plan's order says of one stock line, or undefined for stock on no order. */
export function orderLotOf(plan: Pick<EffectsPlan, 'purchaseOrder'>, stockKey: string) {
  return plan.purchaseOrder?.lots.find((lot) => lot.stockOperationKey === stockKey)
}

/** Whether a stock line's item is made by receiving its order line, not by a create. */
export function isReceivedLot(plan: EffectsPlan, stockKey: string) {
  return receivedLots(plan.purchaseOrder).has(stockKey)
}

/** The create this run makes its order with, or null when an earlier round made it. */
export function orderCreateKey({ purchaseOrder: order }: Pick<EffectsPlan, 'purchaseOrder'>) {
  return order && !order.prior ? orderStepKey(order.draftId, 'create_order') : null
}

/** The step that makes a lot's line, or null for one with no line or whose line is there. */
export function lineCreateKey(plan: EffectsPlan, stockKey: string) {
  const line = orderLotOf(plan, stockKey)?.line
  return line && line.row === null ? orderStepKey(stockKey, 'create_order_line') : null
}

/** The step that issues the plan's order, or null when it needs none. */
export function issueKey(plan: EffectsPlan) {
  return plan.effects.find(({ kind }) => kind === 'issue_order')?.operationKey ?? null
}

/** The steps of its order a stock line needs: each makes a record it names, or lets it be received. */
export function orderNeeds(plan: EffectsPlan, line: Pick<EffectsStockOperation, 'operationKey'>) {
  const lot = orderLotOf(plan, line.operationKey)
  if (!lot) {
    return []
  }
  const { supplierPart } = lot
  const needs = [
    orderCreateKey(plan),
    supplierPart && 'operationKey' in supplierPart ? supplierPart.operationKey : null,
    lineCreateKey(plan, line.operationKey),
    isReceivedLot(plan, line.operationKey) ? issueKey(plan) : null,
  ]
  return needs.filter((need) => need !== null)
}

/** A step that moves the order to another status, rather than making a record. */
export function isOrderAction(kind: string): kind is 'issue_order' | 'complete_order' {
  return kind === 'issue_order' || kind === 'complete_order'
}

/** A create whose record carries a key of the app's own, so InvenTree can be asked for it. */
export function isKeyedCreate(kind: string): kind is 'create_order' | 'create_order_line' {
  return kind === 'create_order' || kind === 'create_order_line'
}

/** Nothing more can go on an order InvenTree shows as one of these. */
export const hasEnded = ({ status }: Pick<HeldOrder, 'status'>) =>
  status === 'cancelled' || status === 'lost' || status === 'returned'

/** What InvenTree's order has that isn't what was asked for, or null when nothing is. */
export function orderDifference(
  order: HeldOrder,
  asked: { supplier: string | null; number: string | null; date: string | null },
): 'supplier' | 'order number' | 'date' | null {
  if (order.supplier === null || order.supplier !== asked.supplier) {
    return 'supplier'
  }
  if (order.number !== asked.number) {
    return 'order number'
  }
  // Without a date of its own, an order takes the day it was made.
  return asked.date !== null && order.date !== asked.date ? 'date' : null
}

export interface AskedLine {
  supplierPart: string | null
  quantity: string
  price: string | null
  currency: string | null
}

/** What InvenTree's line has that isn't what was asked for, or null when nothing is. */
export function lineDifference(
  line: HeldLine,
  { supplierPart, quantity, price, currency }: AskedLine,
): 'quantity' | 'price' | 'supplier part' | null {
  if (supplierPart === null || line.supplierPart !== supplierPart) {
    return 'supplier part'
  }
  if (!sameDecimal(line.quantity, quantity)) {
    return 'quantity'
  }
  const samePrice =
    price === null || line.price === null
      ? price === line.price
      : sameDecimal(line.price, price) && line.currency === currency
  return samePrice ? null : 'price'
}

export const isLineReceived = ({ received }: Pick<HeldLine, 'received'>) =>
  !sameDecimal(received, '0')
