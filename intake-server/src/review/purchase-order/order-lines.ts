import { exactProduct, exactQuotient, sameDecimal } from '#/inventory/exact-decimals.ts'
import type { HeldLine } from '#/inventory/order-reads.ts'
import { isLinePrice, isLineQuantity } from '#/inventory/order-requests.ts'
import type { EffectsStockOperation } from '#/execution/effects/effects-plan.ts'
import type { OrderLine } from '#/execution/effects/purchase-order-plan.ts'
import type { ReadOrder } from './order-facts.ts'
import type { AvailablePart } from './supplier-part-choice.ts'

const isReceived = (line: HeldLine) => !sameDecimal(line.received, '0')

/** Not received in full, which keeps InvenTree from completing the order (`pending_line_items`). */
export const isOutstanding = (line: HeldLine) => Number(line.received) < Number(line.quantity)

/** The first line with one of these keys that someone received anything on, in any order. */
export function receivedLine(orders: readonly ReadOrder[], keys: readonly string[]) {
  for (const { order, lines } of orders) {
    const line = lines.find(
      (held) => held.reference !== null && keys.includes(held.reference) && isReceived(held),
    )
    if (line) {
      return { order, line }
    }
  }
  return null
}

/** The lot in packs, with the price of one, or null when InvenTree would round either. */
export function lineAmounts(
  operation: EffectsStockOperation,
  pack: string,
): Omit<OrderLine, 'row'> | null {
  const { purchase_price: each, purchase_price_currency: currency } = operation.details ?? {}
  const quantity = exactQuotient(operation.quantity, pack, 5)
  const price = each === undefined ? null : exactProduct(each, pack, 6)
  if (quantity === null || !isLineQuantity(quantity)) {
    return null
  }
  if (each !== undefined && (price === null || !isLinePrice(price))) {
    return null
  }
  return { quantity, packSize: pack, price, currency: currency ?? null }
}

/** What an earlier line has that the lot now doesn't, or null when they are equal. */
export function lineDifference(
  line: HeldLine,
  planned: Omit<OrderLine, 'row'>,
  part: AvailablePart,
): 'quantity' | 'price' | 'supplier part' | null {
  if (!('pk' in part.target) || line.supplierPart !== part.target.pk) {
    return 'supplier part'
  }
  if (!sameDecimal(line.quantity, planned.quantity)) {
    return 'quantity'
  }
  const { price, currency } = planned
  const samePrice =
    price === null || line.price === null
      ? price === line.price
      : sameDecimal(line.price, price) && line.currency === currency
  return samePrice ? null : 'price'
}
