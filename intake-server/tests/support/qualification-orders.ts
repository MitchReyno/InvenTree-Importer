import { randomUUID } from 'node:crypto'
import { placeholderSku } from '@invimport/contracts'
import type { QualificationInventree } from './qualification-inventree.ts'

type Fields = Record<string, any>

/** One write of an order's round: what it makes in InvenTree, and the ID the run shows for it. */
interface OrderStep {
  operation_key: string
  kind: string
  send: () => unknown
}

export interface OrderRound {
  /** The batch's settings as last saved, with its order. */
  settings: Fields
  part: string
  /** The round's lots, each with its count and what puts its photo on its stock. */
  lots: { id: string; quantity: number; photo: (stock: unknown) => unknown }[]
  finishes: boolean
}

const AUTO_COMPLETE = 'PURCHASEORDER_AUTO_COMPLETE'

const supplierOf = ({ intent }: Fields): string => intent.supplier.selection.reference.pk

const supplierPart = (server: QualificationInventree, part: string, supplier: string) =>
  server
    .table('company/part')
    .find((row) => String(row.part) === part && String(row.supplier) === supplier)

/** What preparation says of a batch's order (`purchase-order/lot-supplier-part.ts`, `order-warnings.ts`). */
export function orderPreparation(server: QualificationInventree, settings: Fields, part: string) {
  const asks = settings.intent.purchase_order.missing_sku === 'ask'
  if (asks && !supplierPart(server, part, supplierOf(settings))) {
    return { blocked: 'order_sku_required' }
  }
  const warnings = server.settings.get(AUTO_COMPLETE) ? [{ code: 'order_closes_early' }] : []
  return { plan: { warnings } }
}

/** The batch's order, found as the app finds it: by what only this batch gave it. */
export const heldOrder = (server: QualificationInventree, { intent }: Fields) =>
  server.table('order/po').find((row) => row.supplier_reference === intent.order.reference.value)

/** The writes of a round, in the order `purchase-order-plan.ts` has them. */
export function orderSteps(
  server: QualificationInventree,
  { settings, part, lots, finishes }: OrderRound,
): OrderStep[] {
  const { intent, notes } = settings
  const { receiving, missing_sku: missing } = intent.purchase_order
  const supplier = supplierOf(settings)
  const steps: OrderStep[] = []

  const step = (kind: string, send: () => unknown) => {
    steps.push({ operation_key: randomUUID(), kind, send })
  }
  const order = () => heldOrder(server, settings)!

  const moved = (status: number) => () => {
    order().status = status
    return order().pk
  }

  if (!heldOrder(server, settings)) {
    step(
      'create_order',
      () =>
        server.add('order/po', {
          supplier: Number(supplier),
          supplier_reference: intent.order.reference.value,
          status: 10,
        }).pk,
    )
    step('order_note', () => {
      const content = `<p>${notes.order.replaceAll('&', '&amp;')}</p>`
      return server.add('note', { model_type: 'purchaseorder', model_id: order().pk, content }).pk
    })
  }
  const held = supplierPart(server, part, supplier)
  if (!held && missing === 'placeholder') {
    const row = {
      part: Number(part),
      supplier: Number(supplier),
      SKU: placeholderSku('ab'.repeat(32)),
    }
    step('add_supplier_part', () => server.add('company/part', row).pk)
  }
  const lined = Boolean(held) || missing === 'placeholder'
  const lines = new Map<string, Fields>()
  if (lined) {
    for (const { id, quantity } of lots) {
      step('create_order_line', () => {
        const line = server.add('order/po-line', { order: order().pk, quantity, received: 0 })
        lines.set(id, line)
        return line.pk
      })
    }
  }
  const receives = lined && receiving === 'receive'
  if (receives && heldOrder(server, settings)?.status !== 20) {
    step('issue_order', moved(20))
  }
  for (const { id, quantity, photo } of lots) {
    let stock: unknown
    step('create_stock', () => {
      const fields = {
        part: Number(part),
        purchase_order: order().pk,
        barcode_hash: 'a'.repeat(32),
      }
      stock = server.add('stock', { ...fields, quantity }).pk
      if (receives) {
        lines.get(id)!.received = quantity
        if (server.settings.get(AUTO_COMPLETE)) {
          order().status = 30
        }
      }
      return stock
    })
    if (!receives) {
      step('link_stock_barcode', () => stock)
    }
    step('stock_attachment', () => photo(stock))
  }
  if (finishes) {
    step('complete_order', moved(30))
  }
  return steps
}
