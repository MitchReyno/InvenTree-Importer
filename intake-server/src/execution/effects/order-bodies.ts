import { ORDER_NOTE_TITLE, noteHtml } from '#/inventory/note-html.ts'
import { resolvedInput } from './catalogue-body.ts'
import { catalogueTarget, type CatalogueTarget, type CreatedPk } from './catalogue-plan.ts'
import type { SupportedCreateBody } from './effects-body.service.ts'
import type { EffectOperation, EffectsPlan, EffectsStockOperation } from './effects-plan.ts'
import { lineCreateKey, orderCreateKey, orderLotOf } from './order-steps.ts'
import { keyHash } from './stock-scan.ts'

const targetPk = (target: CatalogueTarget, created: CreatedPk) =>
  'pk' in target ? target.pk : created(target.operationKey)

/** The plan's order in InvenTree, or null while this run has none it may use. */
export function orderPk(plan: EffectsPlan, created: CreatedPk) {
  const made = orderCreateKey(plan)
  return made ? created(made) : (plan.purchaseOrder?.prior?.pk ?? null)
}

/** The supplier the plan's order must be from. */
export function orderSupplierPk(plan: EffectsPlan, created: CreatedPk) {
  return targetPk(catalogueTarget(plan.companies ?? [], plan.purchaseOrder!.spec.supplier), created)
}

/** The order line a lot has, which an earlier round or this one made. */
export function orderLinePk(plan: EffectsPlan, stockKey: string, created: CreatedPk) {
  const made = lineCreateKey(plan, stockKey)
  return made ? created(made) : (orderLotOf(plan, stockKey)?.line?.row ?? null)
}

/** What an order, its note or one of its lines is created with; null while a record has no PK. */
export function orderCreateBody(
  plan: EffectsPlan,
  step: EffectOperation,
  created: CreatedPk,
): SupportedCreateBody | null {
  if (step.kind === 'order_note') {
    const order = orderPk(plan, created)
    const note = plan.purchaseOrder?.create?.note
    return order && note
      ? {
          model_type: 'purchaseorder',
          model_id: order,
          title: ORDER_NOTE_TITLE,
          content: noteHtml(note),
        }
      : null
  }
  const input = resolvedInput(step.input, created)
  if (!input) {
    return null
  }
  if (step.kind === 'create_order_line') {
    return { ...input, merge_items: false, auto_pricing: false }
  }
  const { tag, ...fields } = input
  return { ...fields, tags: [tag!] }
}

/** The supplier part a lot is bought as, or null for one with none or while it isn't made. */
export function lotSupplierPartPk(plan: EffectsPlan, stockKey: string, created: CreatedPk) {
  const target = orderLotOf(plan, stockKey)?.supplierPart
  return target ? targetPk(target, created) : null
}

/**
 * What a stock create adds to name its order (`sequence_stock_create_on_order.json`). Its quantity
 * is in pieces, so InvenTree is told not to read it as packs.
 */
export function linkedStockBody(
  plan: EffectsPlan,
  { operationKey }: EffectsStockOperation,
  body: SupportedCreateBody,
  created: CreatedPk,
): SupportedCreateBody | null {
  const order = orderPk(plan, created)
  const supplierPart = lotSupplierPartPk(plan, operationKey, created)
  if (!order || (orderLotOf(plan, operationKey)?.supplierPart && !supplierPart)) {
    return null
  }
  return {
    ...body,
    purchase_order: order,
    ...(supplierPart ? { supplier_part: supplierPart, use_pack_size: false } : {}),
  }
}

/** The item a receive must make, which its reply and every later read of it are compared with. */
export function receivedStockBody(
  plan: EffectsPlan,
  { operationKey, barcode }: EffectsStockOperation,
  body: SupportedCreateBody,
  created: CreatedPk,
): SupportedCreateBody | null {
  const order = orderPk(plan, created)
  const supplierPart = lotSupplierPartPk(plan, operationKey, created)
  if (!order || !supplierPart) {
    return null
  }
  const { packaging } = orderLotOf(plan, operationKey)!
  const { purchase_price: price, purchase_price_currency: currency, ...rest } = body
  return {
    ...rest,
    ...(packaging === null ? {} : { packaging }),
    // InvenTree gives an item received on a line without a price, or with none to pay, no price.
    ...(typeof price === 'string' && Number(price) > 0
      ? { purchase_price: price, purchase_price_currency: currency! }
      : { purchase_price: null }),
    purchase_order: order,
    supplier_part: supplierPart,
    barcode_hash: keyHash(barcode),
  }
}

/** The one request that receives a lot's whole line. Its quantity is in packs. */
export function receiveWire(
  plan: EffectsPlan,
  step: EffectsStockOperation,
  { line, location }: { line: string; location: string },
) {
  const { quantity } = orderLotOf(plan, step.operationKey)!.line!
  const { status, batch, packaging } = step.details ?? {}
  const item = {
    line_item: line,
    quantity,
    location,
    barcode: step.barcode,
    ...(status === undefined ? {} : { status: Number(status) }),
    ...(batch === undefined ? {} : { batch_code: batch }),
    ...(packaging === undefined ? {} : { packaging }),
  }
  return JSON.stringify({ items: [item] })
}
