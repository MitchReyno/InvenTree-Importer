import { placeholderSku } from '@invimport/contracts'
import {
  logicalEffectKey,
  partSpecDigest,
  type EffectsStockOperation,
  type RecordPrior,
} from '#/execution/effects/effects-plan.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import {
  orderManifestDigest,
  orderSpecDigest,
  placeholderKey,
  type OrderLot,
  type OrderSpec,
  type PurchaseOrderPlan,
} from '#/execution/effects/purchase-order-plan.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { EXISTING_PART, id, part, SCOPE, SOURCE } from './effects-run-plan.ts'
import { supplierPartAddition } from './existing-part-changes.ts'

export const ORDER_DRAFT = id(820)
/** The supplier `part` gives its supplier part, and the Part's one there. */
export const ORDER_SUPPLIER = '72'
export const HELD_SUPPLIER_PART = '5001'
export const MADE_ORDER: RecordPrior = { runId: id(901), intentId: id(902), pk: '12' }

/** The order of a plan, new and received unless `fields` says otherwise. */
export function orderOf(fields: Partial<PurchaseOrderPlan> = {}): PurchaseOrderPlan {
  const spec: OrderSpec = fields.spec ?? {
    supplier: { pk: ORDER_SUPPLIER },
    number: 'SO-1',
    date: '2026-12-01',
  }
  const create = { description: 'Bench Intake: Two bags', currency: 'AUD', note: null }
  return {
    manifestDigest: orderManifestDigest(),
    draftId: ORDER_DRAFT,
    specDigest: orderSpecDigest(spec),
    prior: null,
    status: 'new',
    create: fields.prior ? null : create,
    receiving: 'receive',
    autoComplete: false,
    finishes: false,
    placeholders: [],
    lots: [],
    ...fields,
    spec,
  }
}

const line = (fields: Partial<OrderLot['line'] & object> = {}): OrderLot['line'] => ({
  row: null,
  quantity: '2.5',
  packSize: '1',
  price: null,
  currency: null,
  ...fields,
})

/** One lot of an order, on the supplier part InvenTree has. */
export function orderLot(n: number, fields: Partial<OrderLot> = {}): OrderLot {
  const supplierPart = { pk: HELD_SUPPLIER_PART }
  return { stockOperationKey: id(100 + n), supplierPart, line: line(), packaging: null, ...fields }
}

orderLot.line = line

/** The supplier part this plan makes for its new Part. */
export const PLANNED_SUPPLIER_PART = {
  operationKey: logicalEffectKey(id(401), 'supplier'),
}

/** A plan of a line on its new Part and one on a Part InvenTree has, with this order. */
export function orderPlan(
  purchaseOrder: PurchaseOrderPlan | undefined,
  lines: Partial<EffectsStockOperation> = {},
  input: Partial<StageEffectsPlanInput> = {},
) {
  const { spec } = part(id(401), 'New Part', null)
  const createPart = logicalEffectKey(id(401), 'create_part')
  const operation = (n: number, on: Pick<EffectsStockOperation, 'part' | 'partOperationKey'>) => ({
    ...on,
    operationKey: id(100 + n),
    contributionKey: id(200 + n),
    location: '61',
    locationOperationKey: null,
    quantity: '2.5',
    barcode: contributionBarcode(SOURCE, id(200 + n)),
    ...lines,
  })
  return buildRealServerPlan(
    {
      ...SCOPE,
      parts: [{ subjectId: id(401), spec, specDigest: partSpecDigest(spec), prior: null }],
      partAttachments: [],
      locations: [],
      companies: [],
      operations: [
        operation(1, { part: null, partOperationKey: createPart }),
        operation(2, { part: EXISTING_PART, partOperationKey: null }),
      ],
      evidence: [],
      attachments: [],
      partImages: [],
      gapsFills: [],
      ...(purchaseOrder ? { purchaseOrder } : {}),
      ...input,
    },
    'owned-fake-effects/5',
  )
}

/**
 * A plan of two lots of one Part, new or one InvenTree has, where only the first was bought from
 * the order's supplier and has a made-up supplier part there.
 */
export function placeholderPlan(on: 'new' | 'existing') {
  const isNew = on === 'new'
  const sku = placeholderSku((isNew ? 'a' : 'b').repeat(64))
  const added = supplierPartAddition({ partSubjectId: id(401), supplier: ORDER_SUPPLIER, sku })
  const operationKey = isNew ? placeholderKey(id(401)) : existingPartChangeKey(added)
  const lots = [orderLot(1, { supplierPart: { operationKey } })]
  const order = orderOf({ lots, placeholders: isNew ? [{ subjectId: id(401), sku }] : [] })
  const { plan } = orderPlan(
    order,
    isNew
      ? { part: null, partOperationKey: logicalEffectKey(id(401), 'create_part') }
      : { part: EXISTING_PART, partOperationKey: null },
    isNew ? {} : { parts: [], existingPartChanges: [added] },
  )
  return { plan, operationKey, bought: lots[0]!.stockOperationKey }
}
