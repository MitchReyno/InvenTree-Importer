import { isPlaceholderSku } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import { id, pk } from '#/execution/plan.ts'
import { exactProduct, exactQuotient } from '#/inventory/exact-decimals.ts'
import { ORDER_NOTE_TITLE, noteHtml, noteWouldChange } from '#/inventory/note-html.ts'
import {
  isCurrency,
  isLinePrice,
  isLineQuantity,
  isOrderDescription,
  isOrderNumber,
  orderLineKey,
  orderTag,
  realDay,
} from '#/inventory/order-requests.ts'
import {
  catalogueTarget,
  referenceInput,
  type CatalogueRef,
  type CatalogueTarget,
} from './catalogue-plan.ts'
import { logicalEffectKey, planRecord, recordPrior, type RecordPrior } from './effects-keys.ts'
import type {
  CompanyBinding,
  EffectOperation,
  EffectsStockOperation,
  PartBinding,
} from './effects-plan.ts'

/** What a round does with its order, which the `/5` manifests say nothing of. */
const PURCHASE_ORDER_MANIFEST = Object.freeze({
  version: 'bench-purchase-order/1',
  orderFoundBy: 'own_tag',
  lineFoundBy: 'own_reference',
  linesMerged: false,
  linesPricedByServer: false,
  // For a received lot these replace the sealed manifest's stock attribution, tags and notes.
  receivedStockAttribution: 'receive_reply_or_barcode_scan',
  receivedStockTagsAndNotes: 'after_the_receive',
  linkedStock: 'create_names_order_and_supplier_part',
  completion: 'chosen_and_never_incomplete',
})

export function orderManifestDigest() {
  return sha256(canonical(PURCHASE_ORDER_MANIFEST)).toString('hex')
}

/** What nobody can change once the order is made, so a later round must still ask for the same. */
export interface OrderSpec {
  supplier: CatalogueRef
  number: string | null
  date: string | null
}

/** `new` while InvenTree has no such order; otherwise what preparation read. */
const STATUSES = ['new', 'pending', 'placed', 'complete'] as const
export type OrderPlanStatus = (typeof STATUSES)[number]

export interface OrderLine {
  /** The line an earlier round made, or null for one this round makes. */
  row: string | null
  /** In packs, with the price of one. */
  quantity: string
  packSize: string
  price: string | null
  currency: string | null
}

export interface OrderLot {
  stockOperationKey: string
  /** What the lot was bought as; null for one with no supplier part, which gets no line. */
  supplierPart: CatalogueTarget | null
  line: OrderLine | null
  /** The supplier part's packaging, which InvenTree gives a received lot that names none. */
  packaging: string | null
}

export interface PurchaseOrderPlan {
  manifestDigest: string
  draftId: string
  spec: OrderSpec
  specDigest: string
  /** The round that made the order. An order found by its tag has none, and this round takes it. */
  prior: RecordPrior | null
  status: OrderPlanStatus
  /** What only a create sends; null once a round made the order. */
  create: { description: string; currency: string | null; note: string | null } | null
  receiving: 'receive' | 'link'
  /** Whether InvenTree completed orders by itself at preparation, checked again before a receive. */
  autoComplete: boolean
  finishes: boolean
  /** New Parts given a made-up number, so their lots can have lines. */
  placeholders: { subjectId: string; sku: string }[]
  /** The lots on this order, in the plan's stock order. One of another supplier isn't here. */
  lots: OrderLot[]
}

const ORDER_STEP_KINDS = [
  'create_order',
  'order_note',
  'create_order_line',
  'issue_order',
  'complete_order',
] as const
export type OrderStepKind = (typeof ORDER_STEP_KINDS)[number]

/** Steps derived from the order; they do not count against the catalogue effect budget. */
export function isOrderStepKind(kind: string): kind is OrderStepKind {
  return (ORDER_STEP_KINDS as readonly string[]).includes(kind)
}

/** The create, note, issue and completion, and a line for each of the plan's ten lots. */
export const MAX_ORDER_STEPS = 14

/** Each step the order has at most once is keyed by its draft; a line is keyed by its lot. */
export function orderStepKey(subjectId: string, kind: OrderStepKind) {
  return logicalEffectKey(subjectId, kind)
}

export function placeholderKey(subjectId: string) {
  return logicalEffectKey(subjectId, 'supplier', 'order')
}

export function orderSpecDigest(spec: OrderSpec) {
  return sha256(canonical(spec)).toString('hex')
}

/** The lots whose stock a receive makes, in place of the stock create and its barcode link. */
export function receivedLots(order: PurchaseOrderPlan | undefined): ReadonlySet<string> {
  const received = order?.receiving === 'receive' ? order.lots.filter(({ line }) => line) : []
  return new Set(received.map((lot) => lot.stockOperationKey))
}

interface OrderContext {
  originalSourceKey: string
  operations: readonly EffectsStockOperation[]
  parts: readonly PartBinding[]
  companies: readonly CompanyBinding[]
}

const madeBy = (...targets: CatalogueTarget[]) =>
  targets.flatMap((target) => ('operationKey' in target ? [target.operationKey] : []))

/** The made-up supplier parts of new Parts, beside whatever the Part's own spec gives it. */
export function placeholderEffects(
  order: PurchaseOrderPlan,
  { parts, companies }: Pick<OrderContext, 'parts' | 'companies'>,
): EffectOperation[] {
  const supplier = catalogueTarget(companies, order.spec.supplier)
  return order.placeholders.map(({ subjectId, sku }) => {
    const made = parts.find((part) => part.subjectId === subjectId)?.spec.manufacturer
    return {
      operationKey: placeholderKey(subjectId),
      partSubjectId: subjectId,
      kind: 'supplier',
      dependencies: [
        logicalEffectKey(subjectId, 'create_part'),
        ...(made ? [logicalEffectKey(subjectId, 'manufacturer')] : []),
        ...madeBy(supplier),
      ],
      input: { ...referenceInput('supplier', supplier), SKU: sku },
    }
  })
}

/**
 * The order's steps, before any stock: its create and note, a line for each lot that needs one, and
 * the issue that lets them be received. The completion comes last, once every receive is confirmed.
 */
export function orderEffects(
  order: PurchaseOrderPlan,
  { originalSourceKey, operations, companies }: OrderContext,
): EffectOperation[] {
  const { draftId, spec, prior, create, status } = order
  const createKey = orderStepKey(draftId, 'create_order')
  const made: CatalogueTarget = prior ? { pk: prior.pk } : { operationKey: createKey }
  const received = receivedLots(order)

  const step = (kind: OrderStepKind, dependencies: string[], input: Record<string, string>) => ({
    operationKey: orderStepKey(draftId, kind),
    partSubjectId: draftId,
    kind,
    dependencies,
    input,
  })

  const effects: EffectOperation[] = []
  if (create) {
    const supplier = catalogueTarget(companies, spec.supplier)
    effects.push(
      step('create_order', madeBy(supplier), {
        ...referenceInput('supplier', supplier),
        description: create.description,
        ...(spec.number === null ? {} : { supplier_reference: spec.number }),
        ...(spec.date === null ? {} : { creation_date: spec.date }),
        ...(create.currency === null ? {} : { order_currency: create.currency }),
        tag: orderTag(originalSourceKey, draftId),
      }),
    )
    if (create.note !== null) {
      const content = sha256(noteHtml(create.note)).toString('hex')
      effects.push(
        step('order_note', [createKey], { title: ORDER_NOTE_TITLE, content_sha256: content }),
      )
    }
  }
  const lines = order.lots.flatMap((lot): EffectOperation[] => {
    const { line, supplierPart, stockOperationKey } = lot
    const operation = operations.find((item) => item.operationKey === stockOperationKey)
    if (!line || line.row !== null || !supplierPart || !operation) {
      return []
    }
    return [
      {
        operationKey: orderStepKey(stockOperationKey, 'create_order_line'),
        partSubjectId: stockOperationKey,
        kind: 'create_order_line',
        dependencies: madeBy(made, supplierPart),
        input: {
          ...referenceInput('order', made),
          ...referenceInput('part', supplierPart),
          reference: orderLineKey(operation.barcode),
          quantity: line.quantity,
          ...(line.price === null
            ? {}
            : { purchase_price: line.price, purchase_price_currency: line.currency! }),
        },
      },
    ]
  })
  effects.push(...lines)
  const issues = received.size > 0 && (status === 'new' || status === 'pending')
  if (issues) {
    const before = [...madeBy(made), ...lines.map((line) => line.operationKey)]
    effects.push(step('issue_order', before, referenceInput('order', made)))
  }
  if (order.finishes) {
    const before = [...(issues ? [orderStepKey(draftId, 'issue_order')] : []), ...received]
    effects.push(step('complete_order', before, referenceInput('order', made)))
  }
  return effects
}

function invalid(): never {
  throw new Error('invalid_purchase_order')
}

function required(held: boolean): asserts held {
  if (!held) {
    invalid()
  }
}

function decodeSupplier(value: unknown): CatalogueRef {
  if (value && typeof value === 'object' && 'pk' in value) {
    pk(planRecord(value, ['pk']).pk)
  } else {
    id(planRecord(value, ['draftId']).draftId)
  }
  return value as CatalogueRef
}

const textOrNull = (value: unknown, holds: (text: unknown) => boolean) =>
  value === null || holds(value)

function decodeSpec(value: unknown) {
  const spec = planRecord(value, ['supplier', 'number', 'date'])
  decodeSupplier(spec.supplier)
  required(textOrNull(spec.number, isOrderNumber) && textOrNull(spec.date, realDay))
  return spec as unknown as OrderSpec
}

function decodeCreate(value: unknown) {
  const create = planRecord(value, ['description', 'currency', 'note'])
  const { description, currency, note } = create
  required(isOrderDescription(description) && textOrNull(currency, isCurrency))
  required(
    textOrNull(note, (text) => typeof text === 'string' && text !== '' && !noteWouldChange(text)),
  )
}

/** The amounts follow from the lot and its pack, so a line can't ask for anything else. */
function decodeLine(value: unknown, operation: EffectsStockOperation) {
  const line = planRecord(value, ['row', 'quantity', 'packSize', 'price', 'currency'])
  const { row, quantity, packSize, price, currency } = line
  if (row !== null) {
    pk(row)
  }
  required(typeof packSize === 'string' && isLineQuantity(quantity))
  required(textOrNull(price, isLinePrice))
  const { purchase_price: each, purchase_price_currency: of } = operation.details ?? {}
  required(
    quantity === exactQuotient(operation.quantity, packSize, 5) &&
      price === (each === undefined ? null : exactProduct(each, packSize, 6)) &&
      currency === (of ?? null),
  )
}

/** The plan's step that makes the supplier part a lot is to be bought as, for its own Part. */
function madeForLot(
  key: string,
  operation: EffectsStockOperation,
  supplier: CatalogueTarget,
  effects: readonly EffectOperation[],
) {
  const step = effects.find((effect) => effect.operationKey === key)
  if (!step || (step.kind !== 'supplier' && step.kind !== 'add_supplier_part')) {
    return false
  }
  const onPart =
    step.kind === 'supplier'
      ? operation.partOperationKey === logicalEffectKey(step.partSubjectId, 'create_part')
      : operation.part !== null && operation.part === step.input.part
  const [[field, value]] = Object.entries(referenceInput('supplier', supplier))
  return onPart && step.input[field!] === value
}

function decodeLot(
  value: unknown,
  order: Pick<PurchaseOrderPlan, 'spec' | 'status' | 'receiving'>,
  { operations, companies }: OrderContext,
  effects: readonly EffectOperation[],
) {
  const lot = planRecord(value, ['stockOperationKey', 'supplierPart', 'line', 'packaging'])
  const operation = operations.find((item) => item.operationKey === lot.stockOperationKey)
  required(operation !== undefined)
  const { supplierPart } = lot
  if (supplierPart && typeof supplierPart === 'object' && 'pk' in supplierPart) {
    pk(planRecord(supplierPart, ['pk']).pk)
  } else if (supplierPart !== null) {
    const { operationKey } = planRecord(supplierPart, ['operationKey'])
    const supplier = catalogueTarget(companies, order.spec.supplier)
    required(madeForLot(operationKey as string, operation, supplier, effects))
  }
  if (lot.line !== null) {
    required(supplierPart !== null && order.status !== 'complete')
    decodeLine(lot.line, operation)
  }
  const received = lot.line !== null && order.receiving === 'receive'
  required(!received || operation.location !== null || Boolean(operation.locationOperationKey))
  required(
    lot.packaging === null ||
      (received && typeof lot.packaging === 'string' && !operation.details?.packaging),
  )
  return lot as unknown as OrderLot
}

const FIELDS: (keyof PurchaseOrderPlan)[] = [
  'manifestDigest',
  'draftId',
  'spec',
  'specDigest',
  'prior',
  'status',
  'create',
  'receiving',
  'autoComplete',
  'finishes',
  'placeholders',
  'lots',
]

function decodePlaceholders(value: unknown, parts: readonly PartBinding[]) {
  required(Array.isArray(value) && value.length <= parts.length)
  const seen = new Set<unknown>()
  for (const item of value as unknown[]) {
    const { subjectId, sku } = planRecord(item, ['subjectId', 'sku'])
    const part = parts.find((binding) => binding.subjectId === subjectId)
    required(part !== undefined && part.prior === null && !seen.has(subjectId))
    required(typeof sku === 'string' && isPlaceholderSku(sku))
    seen.add(subjectId)
  }
}

/** The shape and the made-up supplier parts, whose steps the lots are then checked against. */
export function decodeOrderShape(value: unknown, parts: readonly PartBinding[]) {
  const order = planRecord(value, FIELDS) as unknown as PurchaseOrderPlan
  id(order.draftId)
  const spec = decodeSpec(order.spec)
  const prior = recordPrior(order.prior)
  required(order.manifestDigest === orderManifestDigest())
  required(order.specDigest === orderSpecDigest(spec))
  required(STATUSES.includes(order.status) && (prior === null || order.status !== 'new'))
  required((order.create === null) === (prior !== null))
  if (order.create !== null) {
    decodeCreate(order.create)
  }
  required(order.receiving === 'receive' || order.receiving === 'link')
  required(typeof order.autoComplete === 'boolean' && typeof order.finishes === 'boolean')
  decodePlaceholders(order.placeholders, parts)
  return order
}

/** Refuses an order whose lots, lines or supplier parts are not what the plan's own lots give. */
export function checkOrderLots(
  order: PurchaseOrderPlan,
  context: OrderContext,
  effects: readonly EffectOperation[],
) {
  required(Array.isArray(order.lots) && order.lots.length > 0)
  const lots = order.lots.map((lot) => decodeLot(lot, order, context, effects))
  const named = lots.map((lot) => lot.stockOperationKey)
  const inPlan = context.operations.map((item) => item.operationKey)
  required(canonical(named) === canonical(inPlan.filter((key) => named.includes(key))))
  required(order.status !== 'new' || lots.every(({ line }) => !line?.row))
  required(!order.finishes || receivedLots(order).size > 0)
  const used = new Set(
    lots.flatMap(({ supplierPart }) => (supplierPart ? madeBy(supplierPart) : [])),
  )
  required(order.placeholders.every(({ subjectId }) => used.has(placeholderKey(subjectId))))
}
