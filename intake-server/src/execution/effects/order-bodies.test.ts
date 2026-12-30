import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { id } from '#test/support/effects-run-plan.ts'
import {
  HELD_SUPPLIER_PART,
  MADE_ORDER,
  ORDER_DRAFT,
  ORDER_SUPPLIER,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
import {
  linkedStockBody,
  orderCreateBody,
  orderLinePk,
  orderPk,
  orderSupplierPk,
  receivedStockBody,
  receiveWire,
} from './order-bodies.ts'
import { orderStepKey } from './purchase-order-plan.ts'
import { keyHash } from './stock-scan.ts'

useSystemClock()

const LOT = id(102)
const ORDER = orderStepKey(ORDER_DRAFT, 'create_order')
const LINE = orderStepKey(LOT, 'create_order_line')
const MADE: Record<string, string> = {
  [ORDER]: '61',
  [LINE]: '84',
  [PLANNED_SUPPLIER_PART.operationKey]: '30',
}
const made = (key: string) => MADE[key] ?? null
const nothing = () => null

const NOTE = { description: 'Bench Intake: Bags', currency: 'AUD', note: 'Two <bags>' }
const PRICE = { purchase_price: '0.35', purchase_price_currency: 'AUD' }

function planned(
  order: Parameters<typeof orderOf>[0] = {},
  lines: Parameters<typeof orderPlan>[1] = {},
) {
  const { plan } = orderPlan(orderOf({ lots: [orderLot(2)], ...order }), lines)
  const step = (key: string) => plan.effects.find(({ operationKey }) => operationKey === key)!
  const stock = plan.operations.find(({ operationKey }) => operationKey === LOT)!
  return { plan, step, stock }
}

describe('order-bodies', () => {
  test('an order is made with the app’s tag, supplier, number and date', () => {
    const { plan, step } = planned()
    const { tags, ...body } = orderCreateBody(plan, step(ORDER), made)!
    assert.deepEqual(body, {
      supplier: ORDER_SUPPLIER,
      supplier_reference: 'SO-1',
      creation_date: '2026-12-01',
      order_currency: 'AUD',
      description: 'Bench Intake: Two bags',
    })
    assert.lengthOf(tags as string[], 1)
    assert.match((tags as string[])[0]!, /^bench-order-/)
  })

  test('its note waits for the order, and keeps the operator’s text as text', () => {
    const { plan, step } = planned({ create: NOTE })
    const note = step(orderStepKey(ORDER_DRAFT, 'order_note'))
    assert.isNull(orderCreateBody(plan, note, nothing))
    const body = orderCreateBody(plan, note, made)!
    assert.include(body, { model_type: 'purchaseorder', model_id: '61' })
    assert.include(body.content as string, 'Two &lt;bags&gt;')
  })

  test('a line waits for its order, and InvenTree neither merges nor prices it', () => {
    const { plan, step } = planned()
    assert.isNull(orderCreateBody(plan, step(LINE), nothing))
    assert.deepInclude(orderCreateBody(plan, step(LINE), made)!, {
      order: '61',
      part: HELD_SUPPLIER_PART,
      quantity: '2.5',
      merge_items: false,
      auto_pricing: false,
    })
  })

  test('a round names the order and line an earlier one made', () => {
    const lots = [orderLot(2, { line: orderLot.line({ row: '44' }) })]
    const { plan } = planned({ prior: MADE_ORDER, status: 'placed', lots })
    assert.strictEqual(orderPk(plan, nothing), MADE_ORDER.pk)
    assert.strictEqual(orderLinePk(plan, LOT, nothing), '44')
    assert.strictEqual(orderSupplierPk(plan, nothing), ORDER_SUPPLIER)
    const fresh = planned().plan
    assert.isNull(orderPk(fresh, nothing))
    assert.strictEqual(orderLinePk(fresh, LOT, made), '84')
  })

  test('linked stock names its order, and its supplier part in pieces when it has one', () => {
    const { plan, stock } = planned()
    const body = { part: '144', quantity: '2.5' }
    assert.isNull(linkedStockBody(plan, stock, body, nothing))
    assert.deepEqual(linkedStockBody(plan, stock, body, made), {
      ...body,
      purchase_order: '61',
      supplier_part: HELD_SUPPLIER_PART,
      use_pack_size: false,
    })
    const bare = planned({ lots: [orderLot(2, { supplierPart: null, line: null })] })
    assert.deepEqual(linkedStockBody(bare.plan, bare.stock, body, made), {
      ...body,
      purchase_order: '61',
    })
  })

  test('linked stock waits for a supplier part this run makes', () => {
    const { plan } = planned({ lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART })] })
    const [stock] = plan.operations
    const body = { part: '8101', quantity: '2.5' }
    const orderOnly = (key: string) => (key === ORDER ? '61' : null)
    assert.isNull(linkedStockBody(plan, stock!, body, orderOnly))
    assert.include(linkedStockBody(plan, stock!, body, made)!, { supplier_part: '30' })
  })

  test('a received item takes its line’s price, but never a price of nothing', () => {
    const { plan, stock } = planned({ lots: [orderLot(2, { packaging: 'Tube' })] })
    const priced = (price: string) =>
      receivedStockBody(plan, stock, { ...PRICE, purchase_price: price, part: '144' }, made)
    assert.deepEqual(priced('0.35'), {
      part: '144',
      packaging: 'Tube',
      ...PRICE,
      purchase_order: '61',
      supplier_part: HELD_SUPPLIER_PART,
      barcode_hash: keyHash(stock.barcode),
    })
    const free = priced('0')!
    assert.isNull(free.purchase_price)
    assert.notProperty(free, 'purchase_price_currency')
    assert.isNull(receivedStockBody(plan, stock, {}, nothing))
  })

  test('a receive asks for the whole line in packs, with the lot’s key and its own details', () => {
    const packs = orderLot(2, { line: orderLot.line({ quantity: '0.25', packSize: '10' }) })
    const at = { line: '84', location: '61' }
    const items = (lines: Parameters<typeof orderPlan>[1] = {}) => {
      const { plan, stock } = planned({ lots: [packs] }, lines)
      return (JSON.parse(receiveWire(plan, stock, at)) as { items: unknown[] }).items
    }
    const { barcode } = planned().stock
    const plain = { line_item: '84', quantity: '0.25', location: '61', barcode }
    assert.deepEqual(items(), [plain])
    const details = { status: '50', batch: 'B-1', packaging: 'Reel' }
    assert.deepEqual(items({ details }), [
      { ...plain, status: 50, batch_code: 'B-1', packaging: 'Reel' },
    ])
  })
})
