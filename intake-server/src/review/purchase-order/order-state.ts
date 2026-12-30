import type { ManualIssueDto } from '@invimport/contracts'
import type { OrderPlanStatus } from '#/execution/effects/purchase-order-plan.ts'
import type { HeldOrder } from '#/inventory/order-reads.ts'
import { isOrderNumber } from '#/inventory/order-requests.ts'
import type { OrderAsk, OrderReading, ReadOrder, RequestedLot } from './order-facts.ts'
import { receivedLine } from './order-lines.ts'
import { lineName, listed, orderName, quoted, refusal } from './order-messages.ts'

export const NEW_ORDER_ADVICE =
  'To start a new one, turn Create a purchase order off and on in Batch settings. To go on without one, leave it off.'

/** Whether InvenTree already has the batch's order as the batch describes it. */
function foundOrderDiffers({ spec, supplierPk }: OrderAsk, order: HeldOrder, byTag: boolean) {
  if (order.supplier === null || order.supplier !== supplierPk) {
    return 'supplier'
  }
  if (!byTag) {
    return null
  }
  if (order.number !== spec.number) {
    return 'order number'
  }
  return spec.date !== null && order.date !== spec.date ? 'date' : null
}

/** Nothing more can go on an order InvenTree shows as one of these. */
export const hasEnded = ({ status }: Pick<HeldOrder, 'status'>) =>
  status === 'cancelled' || status === 'lost' || status === 'returned'

/** Why the round can't use the order the batch already has. */
function heldOrderIssues(ask: OrderAsk, order: HeldOrder, byTag: boolean): ManualIssueDto[] {
  const name = orderName(order)
  const about = { existing_order: { pk: order.pk, label: name } }
  if (hasEnded(order)) {
    const ended = refusal(
      'order_ended',
      `${name}, this batch’s order, is ${order.status} in InvenTree. ${NEW_ORDER_ADVICE}`,
    )
    return [{ ...ended, ...about }]
  }
  const differs = foundOrderDiffers(ask, order, byTag)
  if (differs) {
    const text = `${name}, this batch’s order in InvenTree, has another ${differs}. Make the two agree, in InvenTree or in Batch settings, then prepare again.`
    return [{ ...refusal('order_differs', text), ...about }]
  }
  if (order.status === 'on_hold') {
    const text = `${name}, this batch’s order, is on hold in InvenTree. Take it off hold there, then prepare again.`
    return [{ ...refusal('order_not_open', text), ...about }]
  }
  return []
}

/** What stops the batch's first order. */
function newOrderIssues(
  { spec, supplierLabel }: OrderAsk,
  { settings, sameNumber }: OrderReading,
): ManualIssueDto[] {
  const issues: ManualIssueDto[] = []
  if (spec.number !== null && !isOrderNumber(spec.number)) {
    issues.push(
      refusal(
        'order_number_unusable',
        `InvenTree won’t keep the order number ${quoted(spec.number)}. It takes 64 characters, with nothing that reads as HTML. Change it in Batch settings.`,
      ),
    )
  }
  if (settings?.needsResponsible) {
    issues.push(
      refusal(
        'order_needs_responsible',
        'InvenTree requires a responsible person on every purchase order, and Bench Intake can’t name one. Turn that setting off in InvenTree, or turn the order off in Batch settings.',
      ),
    )
  }
  const held = sameNumber.find(
    (order) => order.number?.toLowerCase() === spec.number?.toLowerCase() && !hasEnded(order),
  )
  if (spec.number !== null && held) {
    const text = `InvenTree already has order ${quoted(spec.number)} from ${quoted(supplierLabel)}, as ${orderName(held)}. Change the order number, or turn the order off in Batch settings.`
    issues.push({
      ...refusal('order_exists', text),
      existing_order: { pk: held.pk, label: orderName(held) },
    })
  }
  return issues
}

/** Why the round can't use or make the batch's order, or nothing when it can. */
export function orderIssues(ask: OrderAsk, reading: OrderReading) {
  const { current } = reading
  switch (current.state) {
    case 'held':
      return heldOrderIssues(ask, current.order, current.byTag)
    case 'deleted':
      return [
        refusal('order_ended', `This batch’s order is no longer in InvenTree. ${NEW_ORDER_ADVICE}`),
      ]
    case 'several':
      return [
        refusal(
          'order_not_unique',
          `InvenTree has more than one order with this batch’s tag: ${listed(current.references)}. Remove the tag from the copy there, then prepare again.`,
        ),
      ]
    case 'none':
      return newOrderIssues(ask, reading)
  }
}

/** A line someone received may already have made the lot's stock, whatever is asked for now. */
export function receivedIssues(lots: readonly RequestedLot[], { current, others }: OrderReading) {
  const orders: ReadOrder[] = [...(current.state === 'held' ? [current] : []), ...others]
  return lots.flatMap(({ lotId, key, earlierKeys }) => {
    const found = receivedLine(orders, [key, ...earlierKeys])
    if (!found) {
      return []
    }
    const { order, line } = found
    const whose = line.reference === key ? 'this lot' : 'a lot this one came from'
    const text = `Something was received in InvenTree on ${orderName(order)} for ${whose} (${lineName(line)}), so its stock may already be there. Check in InvenTree, then exclude the lot here if it is.`
    return [
      {
        ...refusal('order_line_received', text, lotId),
        existing_order: { pk: order.pk, label: orderName(order) },
      },
    ]
  })
}

export const orderStatus = ({ current }: OrderReading): OrderPlanStatus =>
  current.state === 'held' ? (current.order.status as OrderPlanStatus) : 'new'
