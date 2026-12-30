import type { ManualOrderPlanDto, ManualPreviewDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { orderLot, orderOf, orderPlan, MADE_ORDER } from '#test/support/order-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { placeholderKey } from '#/execution/effects/purchase-order-plan.ts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'

const FIRST = id(101)
const SECOND = id(102)
const SUBJECT = id(401)
const PLACEHOLDER = 'NO-SKU-0A1B2C3D'

type Line = NonNullable<ManualOrderPlanDto['lots'][number]['line']>

const line = (fields: Partial<Line> = {}): Line => ({
  state: 'new',
  supplier_part: { pk: '5001', number: '603-RES', placeholder: false },
  packs: '2.5',
  pack_size: '1',
  price: null,
  ...fields,
})

const orderPreview = (fields: Partial<ManualOrderPlanDto> = {}): ManualOrderPlanDto => ({
  existing: null,
  supplier_label: 'Mouser',
  number: 'SO-1',
  purchase_date: '2026-12-01',
  description: 'Bench Intake: Two bags',
  currency: 'AUD',
  note: null,
  receiving: 'receive',
  lots: [{ lot_id: SECOND, added: 'received', line: line() }],
  finishes: { offered: true, chosen: false, outstanding: [] },
  warnings: [],
  ...fields,
})

/** The nodes of a plan with this order, prepared as `shown` says, and whether they are all of it. */
function treeOf(order: Parameters<typeof orderOf>[0], shown: ManualOrderPlanDto | undefined) {
  const { plan } = orderPlan(orderOf(order))
  const lots = plan.operations.map((operation, index) => ({
    lot_id: operation.operationKey,
    lot_label: `Lot ${index + 1}`,
  }))
  const preview = { effects: lots, ...(shown ? { order_plan: shown } : {}) } as ManualPreviewDto
  const nodes = preparationTree(plan, preview, () => undefined)!
  return {
    complete: accountsForPlan(plan, nodes),
    orderNodes: nodes
      .filter(({ key }) => key.includes('order'))
      .map(({ kind, label, state, detail }) => [kind, label, state, detail]),
    nodes,
  }
}

describe('order-tree', () => {
  test('a new order holds its line, and accounts for its note, issue and completion', () => {
    const create = { description: 'Two bags', currency: 'AUD', note: 'Paid by card' }
    const { complete, orderNodes, nodes } = treeOf(
      { lots: [orderLot(2)], create, finishes: true },
      orderPreview(),
    )
    assert.deepEqual(orderNodes, [
      ['purchase_order', 'Order from Mouser', 'new', 'SO-1 · 2026-12-01 · This round finishes it'],
      ['order_line', 'Lot 2 · 603-RES', 'new', '2.5 pcs'],
    ])
    const [order, made] = nodes.filter(({ key }) => key.includes('order'))
    assert.strictEqual(made!.parent_key, order!.key)
    assert.strictEqual(made!.lot_id, SECOND)
    assert.isTrue(complete)
  })

  test('an order an earlier round made exists without the settings’ number and date, and only its new lines count', () => {
    const shown = orderPreview({
      existing: { pk: MADE_ORDER.pk, label: 'PO-0012' },
      lots: [
        { lot_id: FIRST, added: 'linked', line: null, no_line_because: 'no_supplier_part' },
        {
          lot_id: SECOND,
          added: 'received',
          line: line({
            packs: '1',
            pack_size: '2.5',
            price: { amount: '1.20', currency: 'AUD' },
          }),
        },
      ],
    })
    const second = orderLot(2, { line: orderLot.line({ quantity: '1', packSize: '2.5' }) })
    const { complete, orderNodes } = treeOf(
      {
        prior: MADE_ORDER,
        status: 'pending',
        lots: [orderLot(1, { supplierPart: null, line: null }), second],
      },
      shown,
    )
    assert.deepEqual(orderNodes, [
      ['purchase_order', 'PO-0012', 'exists', 'Mouser'],
      ['order_line', 'Lot 2 · 603-RES', 'new', '1 pack of 2.5 · 1.20 AUD a pack'],
    ])
    assert.isTrue(complete)
  })

  test('a made-up supplier part is shown beside the one its Part is given', () => {
    const { complete, orderNodes, nodes } = treeOf(
      {
        spec: { supplier: { pk: '99' }, number: null, date: null },
        placeholders: [{ subjectId: SUBJECT, sku: PLACEHOLDER }],
        lots: [orderLot(1, { supplierPart: { operationKey: placeholderKey(SUBJECT) } })],
      },
      orderPreview({ lots: [{ lot_id: FIRST, added: 'received', line: line() }] }),
    )
    assert.deepInclude(orderNodes, [
      'supplier_part',
      `${PLACEHOLDER} (Placeholder) · Mouser`,
      'new',
      'A placeholder for the supplier’s own number',
    ])
    assert.lengthOf(
      nodes.filter(({ kind }) => kind === 'supplier_part'),
      2,
    )
    assert.isTrue(complete)
  })

  test('an order the preparation didn’t describe can’t be approved', () => {
    const { complete, orderNodes } = treeOf({ lots: [orderLot(2)] }, undefined)
    assert.deepEqual(orderNodes, [])
    assert.isFalse(complete)
  })
})
