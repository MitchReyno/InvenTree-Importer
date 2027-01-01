import type { BoughtAsDto, CapturePurchaseOrderDto } from '@invimport/contracts'
import type { RecordPrior } from '#/execution/effects/effects-keys.ts'
import type {
  CompanyBinding,
  EffectsStockOperation,
  PartBinding,
} from '#/execution/effects/effects-plan.ts'
import type { ExistingPartChange } from '#/execution/effects/existing-part-changes.ts'
import type { OrderSpec } from '#/execution/effects/purchase-order-plan.ts'
import type {
  HeldLine,
  HeldOrder,
  HeldSupplierPart,
  OrderPartFlags,
  OrderSettings,
} from '#/inventory/order-reads.ts'

// What an order is planned from. Preparation keeps these, and approval plans from them again.

/** The order the batch asks for, as Capture and earlier rounds have it. */
export interface OrderAsk {
  draftId: string
  spec: OrderSpec
  supplierLabel: string
  /** Null while only this plan makes the supplier. */
  supplierPk: string | null
  description: string
  currency: string | null
  note: string | null
  receiving: CapturePurchaseOrderDto['receiving']
  missingSku: CapturePurchaseOrderDto['missing_sku']
  prior: RecordPrior | null
}

export interface RequestedLot {
  lotId: string
  label: string
  /** False for a lot not known to be bought from the order's supplier. */
  onOrder: boolean
  /** The Part InvenTree has, or null for one this plan makes. */
  part: string | null
  partSubjectId: string
  /** The reference of the lot's own line, then those of the lots it was split or merged from. */
  key: string
  earlierKeys: string[]
}

export interface OrderRequest {
  /** Null when the setting is off, which leaves only the check for a line someone received. */
  ask: OrderAsk | null
  /** Every order this batch made, by the PK it got. */
  made: { draftId: string; pk: string }[]
  /** The selected lots, in the plan's order. */
  lots: RequestedLot[]
}

/** A lot this round doesn't add. Kept apart, since it changes only what preparation says. */
export interface OtherLot {
  lotId: string
  label: string
  key: string
  /** `remaining` for one still to be added to the order. */
  state: 'remaining' | 'gone' | 'added'
}

/** The part numbers a lot has for the order's supplier, by who gave them. */
export interface LotNumbers {
  confirmed: string[]
  read: string[]
  /** What the operator said the lot was bought as, while that still counts. */
  chosen?: BoughtAsDto
}

export interface ReadOrder {
  order: HeldOrder
  lines: HeldLine[]
}

export type CurrentOrder =
  | ({ state: 'held'; byTag: boolean } & ReadOrder)
  | { state: 'none' }
  | { state: 'deleted' }
  | { state: 'several'; references: string[] }

export interface ReadPart extends Omit<OrderPartFlags, 'pk'> {
  /** Its supplier parts from the order's supplier. */
  supplierParts: HeldSupplierPart[]
}

/** What InvenTree showed. Nothing here was assumed: a read that failed stops the preparation. */
export interface OrderReading {
  /** Null, with `current` as `none`, when no lot goes on an order. */
  settings: OrderSettings | null
  current: CurrentOrder
  /** The batch's other orders that InvenTree still has. */
  others: ReadOrder[]
  /** Orders of the supplier with the same number, read only before a new one. */
  sameNumber: HeldOrder[]
  parts: Record<string, ReadPart>
}

export interface OrderInput {
  request: OrderRequest
  reading: OrderReading
  /** By lot, for every lot on the order. */
  numbers: Readonly<Record<string, LotNumbers>>
  /** What the operator ticked, or undefined to decide as the page first shows it. */
  finishes: boolean | undefined
  /** The batch's lots outside this round, which only what preparation says depends on. */
  otherLots: readonly OtherLot[]
  operations: readonly EffectsStockOperation[]
  parts: readonly PartBinding[]
  changes: readonly ExistingPartChange[]
  companies: readonly CompanyBinding[]
}
