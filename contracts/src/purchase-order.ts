import { Type, type Static, type TSchema } from '@sinclair/typebox'
import { object } from './capture-primitives.ts'
import { StockAmount, StockCurrency } from './capture-stock.ts'
import { partNumber } from './identifiers.ts'
import { Id, PositivePk } from './scalars.ts'

/** InvenTree's own limit for `supplier_reference`. */
export const ORDER_NUMBER_MAX_CHARACTERS = 64

/** Whether a batch's lots are received on its order, or their stock only names it. */
export const OrderReceiving = Type.Union([Type.Literal('receive'), Type.Literal('link')])
/** What a lot with no supplier part number gets: no line, a question, or a placeholder number. */
export const OrderMissingSku = Type.Union([
  Type.Literal('link'),
  Type.Literal('ask'),
  Type.Literal('placeholder'),
])

/** Turning the order off keeps the rest. `draft_id` says which order the batch's rounds share. */
export const CapturePurchaseOrder = object({
  enabled: Type.Boolean(),
  draft_id: Id,
  receiving: OrderReceiving,
  missing_sku: OrderMissingSku,
})

const PLACEHOLDER_PREFIX = 'NO-SKU-'
const PLACEHOLDER_DIGITS = 8

/** The number a supplier part gets when nobody knows the seller's, from its Part's identity. */
export function placeholderSku(identityDigest: string) {
  const digits = identityDigest.slice(0, PLACEHOLDER_DIGITS).toUpperCase()
  if (!/^[0-9A-F]{8}$/.test(digits)) {
    throw new Error('placeholder_identity_invalid')
  }
  return `${PLACEHOLDER_PREFIX}${digits}`
}

/** Whether a supplier part's number is one the app made up, compared as any part number is. */
export function isPlaceholderSku(sku: string) {
  return /^NO-SKU-[0-9A-F]{8}$/.test(partNumber(sku))
}

/** A supplier part's number as every page shows it, saying when it isn't the supplier's own. */
export const shownSku = (sku: string) => (isPlaceholderSku(sku) ? `${sku} (Placeholder)` : sku)

const text = Type.String({ minLength: 1, maxLength: 256 })

const nullable = <T extends TSchema>(value: T) => Type.Union([Type.Null(), value])

/** Packs and pieces as plain decimals; a line's packs can be more precise than a stock quantity. */
const decimal = Type.String({ pattern: '^(0|[1-9][0-9]{0,14})(\\.[0-9]{1,10})?$' })

export const OrderRef = object({ pk: PositivePk, label: text })

/** One lot of a round with an order: its line, or why it has none. */
export const ManualOrderLot = object({
  lot_id: Id,
  /** `off_order` for a lot not known to be from the order's supplier. */
  added: Type.Union([Type.Literal('received'), Type.Literal('linked'), Type.Literal('off_order')]),
  line: nullable(
    object({
      state: Type.Union([Type.Literal('new'), Type.Literal('exists')]),
      supplier_part: object({
        pk: nullable(PositivePk),
        number: text,
        placeholder: Type.Boolean(),
      }),
      packs: decimal,
      pack_size: decimal,
      /** The price of one pack. */
      price: nullable(object({ amount: StockAmount, currency: StockCurrency })),
    }),
  ),
  no_line_because: Type.Optional(
    Type.Union([Type.Literal('no_supplier_part'), Type.Literal('order_complete')]),
  ),
})

export const ORDER_WARNINGS = [
  'order_no_number',
  'order_dated_today',
  'order_zero_price_dropped',
  'order_uses_part_packaging',
  'order_other_supplier',
  'order_lot_without_line',
  'order_closes_early',
  'order_already_complete',
  'order_line_left_over',
  'order_found',
] as const

/** The order a round makes or adds to, with every value it sends. */
export const ManualOrderPlan = object({
  /** The order InvenTree already has, from an earlier round or found by its tag. */
  existing: nullable(OrderRef),
  supplier_label: text,
  number: nullable(text),
  purchase_date: nullable(Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' })),
  description: text,
  currency: nullable(StockCurrency),
  note: nullable(Type.String({ minLength: 1, maxLength: 8192 })),
  receiving: OrderReceiving,
  lots: Type.Array(ManualOrderLot, { minItems: 1, maxItems: 10 }),
  finishes: object({
    offered: Type.Boolean(),
    chosen: Type.Boolean(),
    /** Lines nothing in this round receives, which keep the order from being finished. */
    outstanding: Type.Array(text, { maxItems: 100 }),
  }),
  warnings: Type.Array(
    object({
      code: Type.Union(ORDER_WARNINGS.map((code) => Type.Literal(code))),
      message: text,
      lot_id: nullable(Id),
    }),
    { maxItems: 100 },
  ),
})

export const purchaseOrderSchemas = { CapturePurchaseOrder, ManualOrderPlan }

export type CapturePurchaseOrderDto = Static<typeof CapturePurchaseOrder>
export type ManualOrderPlanDto = Static<typeof ManualOrderPlan>
export type ManualOrderLotDto = Static<typeof ManualOrderLot>
export type OrderWarningCode = (typeof ORDER_WARNINGS)[number]
export type OrderRefDto = Static<typeof OrderRef>
