import {
  logicalEffectKey,
  partSpecDigest,
  type EffectsStockOperation,
} from '#/execution/effects/effects-plan.ts'
import type { SupplierPartAddition } from '#/execution/effects/existing-part-changes.ts'
import type { PurchaseOrderPlan } from '#/execution/effects/purchase-order-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { HeldLine, HeldOrder } from '#/inventory/order-reads.ts'
import { orderLineKey } from '#/inventory/order-requests.ts'
import type {
  CurrentOrder,
  LotNumbers,
  OrderAsk,
  OrderInput,
  OrderReading,
  OtherLot,
  RequestedLot,
} from '#/review/purchase-order/order-facts.ts'
import { HELD_SUPPLIER_PART, ORDER_DRAFT, ORDER_SUPPLIER, orderPlan } from './order-plan.ts'
import { EXISTING_PART, SOURCE, id, part } from './effects-run-plan.ts'

export const lineKey = (n: number) => orderLineKey(contributionBarcode(SOURCE, id(200 + n)))

/** The batch's lots that `orderPlan` has: 1 on its new Part, 2 on one InvenTree has. */
export function requestedLot(n: number, fields: Partial<RequestedLot> = {}): RequestedLot {
  return {
    lotId: id(100 + n),
    label: `Lot ${n}`,
    onOrder: true,
    part: n === 1 ? null : EXISTING_PART,
    partSubjectId: id(400 + n),
    key: lineKey(n),
    earlierKeys: [],
    ...fields,
  }
}

export const otherLot = (n: number, state: OtherLot['state'] = 'remaining'): OtherLot => ({
  lotId: id(100 + n),
  label: `Lot ${n}`,
  key: lineKey(n),
  state,
})

export function heldOrder(fields: Partial<HeldOrder> = {}): HeldOrder {
  return {
    pk: '12',
    reference: 'PO-0012',
    status: 'placed',
    supplier: ORDER_SUPPLIER,
    number: 'SO-1',
    date: '2026-12-01',
    ...fields,
  }
}

/** Lot n's line, equal to the lot unless `fields` says otherwise. */
export function heldLine(n: number, fields: Partial<HeldLine> = {}): HeldLine {
  return {
    pk: String(80 + n),
    reference: lineKey(n),
    supplierPart: HELD_SUPPLIER_PART,
    sku: 'SKU-9',
    quantity: '2.5',
    received: '0',
    price: null,
    currency: null,
    ...fields,
  }
}

export const held = (
  lines: HeldLine[] = [],
  order: Partial<HeldOrder> = {},
  byTag = false,
): CurrentOrder => ({ state: 'held', byTag, order: heldOrder(order), lines })

const partCreateKey = (subjectId: string) => logicalEffectKey(subjectId, 'create_part')

const PRIOR = { runId: id(901), intentId: id(902), pk: '12' }

export interface OrderRound {
  ask?: Partial<OrderAsk> | null
  lots?: RequestedLot[]
  otherLots?: OtherLot[]
  reading?: Partial<OrderReading>
  settings?: Partial<NonNullable<OrderReading['settings']>>
  /** What the Part InvenTree has is, with a supplier part unless this says otherwise. */
  existingPart?: Partial<OrderReading['parts'][string]>
  numbers?: Record<string, Partial<LotNumbers>>
  finishes?: boolean
  operation?: Partial<EffectsStockOperation>
  newPart?: Partial<ReturnType<typeof part>['spec']>
  changes?: OrderInput['changes']
}

/** The planner's input for a round of both lots, ready but for what `round` changes. */
export function orderInput(round: OrderRound = {}): OrderInput {
  const lots = round.lots ?? [requestedLot(1), requestedLot(2)]
  const current = round.reading?.current ?? { state: 'none' }
  const made = current.state !== 'none' && !(current.state === 'held' && current.byTag)
  const operations = orderPlan(undefined).plan.operations.map((item) => ({
    ...item,
    ...round.operation,
  }))
  const newPart = part(id(401), 'New Part', null)
  const spec = { ...newPart.spec, ...round.newPart }
  const ask: OrderAsk = {
    draftId: ORDER_DRAFT,
    spec: { supplier: { pk: ORDER_SUPPLIER }, number: 'SO-1', date: '2026-12-01' },
    supplierLabel: 'Mouser',
    supplierPk: ORDER_SUPPLIER,
    description: 'Bench Intake: Two bags',
    currency: 'AUD',
    note: null,
    receiving: 'receive',
    missingSku: 'link',
    prior: made ? PRIOR : null,
    ...round.ask,
  }
  return {
    request: { ask: round.ask === null ? null : ask, made: [], lots },
    reading: {
      settings: {
        autoComplete: false,
        convertsCurrency: false,
        needsResponsible: false,
        defaultCurrency: 'USD',
        ...round.settings,
      },
      others: [],
      sameNumber: [],
      parts: {
        [EXISTING_PART]: {
          virtual: false,
          purchaseable: true,
          supplierParts: [{ pk: HELD_SUPPLIER_PART, sku: 'SKU-9', pack: '1', packaging: null }],
          ...round.existingPart,
        },
      },
      ...round.reading,
      current,
    },
    numbers: Object.fromEntries(
      lots.map(({ lotId }) => [lotId, { confirmed: [], read: [], ...round.numbers?.[lotId] }]),
    ),
    finishes: round.finishes,
    otherLots: round.otherLots ?? [],
    operations: operations.filter(({ operationKey }) =>
      lots.some(({ lotId }) => lotId === operationKey),
    ),
    parts: [{ ...newPart, spec, specDigest: partSpecDigest(spec) }],
    changes: round.changes ?? [],
    companies: [],
  }
}

/** The steps of the plan with this order, which building it decodes as approval does. */
export function plannedOrderSteps(
  { parts, operations, changes }: OrderInput,
  { order, additions }: { order: PurchaseOrderPlan; additions: SupplierPartAddition[] },
) {
  const used = parts.filter(({ subjectId }) =>
    operations.some(({ partOperationKey }) => partOperationKey === partCreateKey(subjectId)),
  )
  const input = {
    parts: used,
    operations: [...operations],
    existingPartChanges: [...changes, ...additions],
  }
  return orderPlan(order, {}, input).plan.effects
}
