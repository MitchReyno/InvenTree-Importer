import type { HeldLine } from '#/inventory/order-reads.ts'
import type { LotPlan } from './lot-plan.ts'
import type { OrderAsk, OrderInput, ReadOrder } from './order-facts.ts'
import { isOutstanding } from './order-lines.ts'
import {
  lineName,
  listed,
  orderName,
  quoted,
  warning,
  type OrderWarning,
} from './order-messages.ts'

/** A line this round doesn't receive, with the lot it was made for if no round will add it. */
export interface LineLeft {
  line: HeldLine
  strandedLot: { lotId: string; label: string } | null
}

export function linesLeft(
  { reading: { current }, otherLots, request }: OrderInput,
  received: readonly LotPlan[],
): LineLeft[] {
  if (current.state !== 'held' || current.order.status === 'complete') {
    return []
  }
  const taken = new Set(received.map(({ lot }) => lot.key))
  const stranded = [
    ...otherLots.filter(({ state }) => state === 'gone'),
    ...request.lots.filter(({ onOrder }) => !onOrder),
  ]
  return current.lines
    .filter((line) => isOutstanding(line) && !(line.reference && taken.has(line.reference)))
    .map((line) => ({
      line,
      strandedLot: stranded.find(({ key }) => key === line.reference) ?? null,
    }))
}

function newOrderWarnings({ spec }: OrderAsk) {
  const warnings: OrderWarning[] = []
  if (spec.number === null) {
    const text = 'The order will have no supplier order number, because none is set.'
    warnings.push(warning('order_no_number', text))
  }
  if (spec.date === null) {
    const text =
      'The order will have the day it is made as its date, because no purchase date is set. InvenTree can’t change it afterwards.'
    warnings.push(warning('order_dated_today', text))
  }
  return warnings
}

function heldOrderWarnings({ order }: ReadOrder, byTag: boolean, left: readonly LineLeft[]) {
  const name = orderName(order)
  const warnings: OrderWarning[] = []
  if (byTag) {
    const text = `InvenTree already has this batch’s order, as ${name}. This round uses it and makes no second one.`
    warnings.push(warning('order_found', text))
  }
  if (order.status === 'complete') {
    const text = `${name} is already complete in InvenTree. This round’s stock will name it, with no new lines and nothing received on it.`
    warnings.push(warning('order_already_complete', text))
  }
  for (const { line, strandedLot: lot } of left) {
    if (lot) {
      const text = `${name} still has a line for ${quoted(lot.label)}, which isn’t being added to it: ${lineName(line)}. Remove the line in InvenTree if it isn’t needed.`
      warnings.push(warning('order_line_left_over', text, lot.lotId))
    }
  }
  return warnings
}

/** What the operator should know of the order itself before approving. */
export function orderWarnings(
  ask: OrderAsk,
  { reading: { current }, otherLots }: OrderInput,
  { left, closesItself }: { left: readonly LineLeft[]; closesItself: boolean },
): OrderWarning[] {
  const warnings = current.state === 'none' ? newOrderWarnings(ask) : []
  if (current.state === 'held') {
    warnings.push(...heldOrderWarnings(current, current.byTag, left))
  }
  if (closesItself) {
    const remaining = otherLots.filter(({ state }) => state === 'remaining').map((lot) => lot.label)
    const lost = remaining.length ? `, so ${listed(remaining)} can’t have lines on it` : ''
    const text = `InvenTree will complete the order after this round${lost}. To keep it open, turn off “Auto Complete Purchase Orders” in InvenTree first.`
    warnings.push(warning('order_closes_early', text))
  }
  return warnings
}
