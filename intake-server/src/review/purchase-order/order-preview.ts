import type { ManualOrderLotDto, ManualOrderPlanDto } from '@invimport/contracts'
import type { LotPlan } from './lot-plan.ts'
import type { OrderAsk, OrderInput } from './order-facts.ts'
import { lineName, message, orderName, quoted, warning } from './order-messages.ts'
import { orderWarnings, type LineLeft } from './order-warnings.ts'
import type { OrderWarning } from './order-messages.ts'

/** The page lists at most this many lines or warnings of an order, which can hold more. */
const MAX_LISTED = 100

/** What the round comes to, once nothing stops it. */
export interface RoundPlan {
  lots: readonly LotPlan[]
  warnings: readonly OrderWarning[]
  /** The order's lines that this round doesn't receive. */
  left: readonly LineLeft[]
  finishes: { offered: boolean; chosen: boolean }
  closesItself: boolean
}

function lotPreview(
  { lot, part, line }: LotPlan,
  receiving: OrderAsk['receiving'],
  complete: boolean,
): ManualOrderLotDto {
  if (!line || !part) {
    const because = complete ? 'order_complete' : 'no_supplier_part'
    return { lot_id: lot.lotId, added: 'linked', line: null, no_line_because: because }
  }
  const { row, quantity, packSize, price, currency } = line
  return {
    lot_id: lot.lotId,
    added: receiving === 'receive' ? 'received' : 'linked',
    line: {
      state: row === null ? 'new' : 'exists',
      supplier_part: {
        pk: 'pk' in part.target ? part.target.pk : null,
        number: part.sku,
        placeholder: Boolean(part.placeholder),
      },
      packs: quantity,
      pack_size: packSize,
      price: price === null ? null : { amount: price, currency: currency! },
    },
  }
}

const otherSupplier = (lotId: string, { supplierLabel }: OrderAsk) =>
  warning(
    'order_other_supplier',
    `This lot isn’t down as bought from ${quoted(supplierLabel)}, so it isn’t on the order. If it was, set its supplier in Capture, then prepare again.`,
    lotId,
  )

/** The batch's order as InvenTree has it, whether or not this round adds to it. */
function existingOrder({ draftId }: OrderAsk, { request, reading }: OrderInput) {
  const { current, others } = reading
  if (current.state === 'held') {
    return current.order
  }
  const made = request.made.filter((order) => order.draftId === draftId).map(({ pk }) => pk)
  return others.find(({ order }) => made.includes(order.pk))?.order ?? null
}

/** What the operator approves of the order, with every value it sends. */
export function orderPreview(
  ask: OrderAsk,
  input: OrderInput,
  round: RoundPlan,
): ManualOrderPlanDto {
  const { spec, supplierLabel, description, currency, note, receiving } = ask
  const existing = existingOrder(ask, input)
  const offOrder = input.request.lots.filter((lot) => !lot.onOrder)
  const warnings = [
    ...(round.lots.length ? orderWarnings(ask, input, round) : []),
    ...offOrder.map(({ lotId }) => otherSupplier(lotId, ask)),
    ...round.warnings,
  ]

  const lotOf = (lotId: string): ManualOrderLotDto => {
    const planned = round.lots.find(({ lot }) => lot.lotId === lotId)
    return planned
      ? lotPreview(planned, receiving, existing?.status === 'complete')
      : { lot_id: lotId, added: 'off_order', line: null }
  }

  return {
    existing: existing && { pk: existing.pk, label: orderName(existing) },
    supplier_label: supplierLabel,
    number: spec.number,
    purchase_date: spec.date,
    description,
    currency,
    note,
    receiving,
    lots: input.request.lots.map(({ lotId }) => lotOf(lotId)),
    finishes: {
      ...round.finishes,
      outstanding: round.left.slice(0, MAX_LISTED).map(({ line }) => message(lineName(line))),
    },
    warnings: warnings.slice(0, MAX_LISTED),
  }
}
