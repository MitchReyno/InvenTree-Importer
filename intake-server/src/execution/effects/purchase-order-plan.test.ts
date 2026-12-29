import { placeholderSku } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { orderLineKey, orderTag } from '#/inventory/order-requests.ts'
import { id, part, SOURCE } from '#test/support/effects-run-plan.ts'
import { SUPPLIER, supplierBinding } from '#test/support/new-supplier.ts'
import {
  MADE_ORDER,
  ORDER_DRAFT,
  ORDER_SUPPLIER,
  PLANNED_SUPPLIER_PART,
  orderLot,
  orderOf,
  orderPlan,
} from '#test/support/order-plan.ts'
import {
  catalogueEffects,
  companyCreateKey,
  decodeEffectsPlan,
  logicalEffectKey,
  partSpecDigest,
  type EffectsPlan,
} from './effects-plan.ts'
import {
  orderStepKey,
  placeholderKey,
  type OrderStepKind,
  type PurchaseOrderPlan,
} from './purchase-order-plan.ts'

function decode(plan: unknown) {
  const bytes = Buffer.from(canonical(plan))
  return decodeEffectsPlan(bytes, sha256(bytes))
}

const LOTS = [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)]
const key = (kind: OrderStepKind, subject = ORDER_DRAFT) => orderStepKey(subject, kind)
const step = (plan: EffectsPlan, wanted: string) =>
  plan.effects.find(({ operationKey }) => operationKey === wanted)!
const orderKinds = (plan: EffectsPlan) =>
  plan.effects.map(({ kind }) => kind).filter((kind) => kind.includes('order'))

describe('purchase-order-plan', () => {
  test('a new order is made with its lines and issued before anything is received', () => {
    const { plan } = orderPlan(orderOf({ lots: LOTS, finishes: true }))
    assert.deepEqual(orderKinds(plan), [
      'create_order',
      'create_order_line',
      'create_order_line',
      'issue_order',
      'complete_order',
    ])
    assert.deepEqual(step(plan, key('create_order')), {
      operationKey: key('create_order'),
      partSubjectId: ORDER_DRAFT,
      kind: 'create_order',
      dependencies: [],
      input: {
        supplier: ORDER_SUPPLIER,
        description: 'Bench Intake: Two bags',
        supplier_reference: 'SO-1',
        creation_date: '2026-12-01',
        order_currency: 'AUD',
        tag: orderTag(SOURCE, ORDER_DRAFT),
      },
    })
    const lineKeys = [1, 2].map((n) => key('create_order_line', id(100 + n)))
    assert.deepEqual(step(plan, lineKeys[0]!), {
      operationKey: lineKeys[0]!,
      partSubjectId: id(101),
      kind: 'create_order_line',
      dependencies: [key('create_order'), PLANNED_SUPPLIER_PART.operationKey],
      input: {
        order_operation_key: key('create_order'),
        part_operation_key: PLANNED_SUPPLIER_PART.operationKey,
        reference: orderLineKey(`bi1:${SOURCE}:${id(201)}`),
        quantity: '2.5',
      },
    })
    assert.deepEqual(step(plan, key('issue_order')).dependencies, [
      key('create_order'),
      ...lineKeys,
    ])
    assert.deepEqual(step(plan, key('complete_order')).dependencies, [
      key('issue_order'),
      id(101),
      id(102),
    ])
    assert.deepEqual(decode(plan), plan)
  })

  test('a received lot has no barcode link, and its tags and note follow the receive', () => {
    const details = { notes: 'Bent lead' }
    const held = { details, tags: ['surplus'] }
    const { plan } = orderPlan(orderOf({ lots: LOTS }), held)
    const steps = plan.effects.filter(({ partSubjectId }) => partSubjectId === id(101))
    assert.deepEqual(
      steps.map(({ kind, dependencies }) => [kind, dependencies]),
      [
        ['create_order_line', [key('create_order'), PLANNED_SUPPLIER_PART.operationKey]],
        ['stock_tags', [id(101)]],
        ['stock_note', [id(101)]],
      ],
    )
    const linked = orderPlan(orderOf({ lots: LOTS, receiving: 'link' }), held).plan
    assert.include(
      linked.effects.map(({ kind }) => kind),
      'link_stock_barcode',
    )
    assert.notInclude(orderKinds(linked), 'issue_order')
  })

  test('a later round adds lines to the order, and uses one that is there', () => {
    const lots = [LOTS[0]!, orderLot(2, { line: orderLot.line({ row: '31' }) })]
    const order = orderOf({ prior: MADE_ORDER, status: 'placed', lots })
    const { plan } = orderPlan(order)
    assert.deepEqual(orderKinds(plan), ['create_order_line'])
    const added = step(plan, key('create_order_line', id(101)))
    assert.strictEqual(added.input.order, MADE_ORDER.pk)
    assert.deepEqual(added.dependencies, [PLANNED_SUPPLIER_PART.operationKey])
    // An earlier round that only linked left it pending.
    const pending = orderPlan({ ...order, status: 'pending' }).plan
    assert.deepEqual(orderKinds(pending), ['create_order_line', 'issue_order'])
  })

  test('a complete order takes no line, issue or note', () => {
    const lots = [1, 2].map((n) => orderLot(n, { line: null }))
    const { plan } = orderPlan(orderOf({ prior: MADE_ORDER, status: 'complete', lots }))
    assert.isEmpty(orderKinds(plan))
    assert.strictEqual(plan.effects.filter(({ kind }) => kind === 'link_stock_barcode').length, 2)
  })

  test('the amounts are per pack, and must follow from the lot', () => {
    const details = { purchase_price: '0.02', purchase_price_currency: 'AUD' }
    const packed = orderLot.line({ quantity: '0.05', packSize: '50', price: '1', currency: 'AUD' })
    const lots = [1, 2].map((n) =>
      orderLot(n, { line: packed, ...(n === 1 ? { supplierPart: PLANNED_SUPPLIER_PART } : {}) }),
    )
    const { plan } = orderPlan(orderOf({ lots }), { details })
    assert.deepInclude(step(plan, key('create_order_line', id(102))).input, {
      quantity: '0.05',
      purchase_price: '1',
      purchase_price_currency: 'AUD',
    })
    for (const wrong of [{ quantity: '2.5' }, { price: '0.02' }, { currency: 'USD' }]) {
      const line = { ...packed!, ...wrong }
      assert.throws(
        () => orderPlan(orderOf({ lots: [lots[0]!, { ...lots[1]!, line }] }), { details }),
        'invalid_purchase_order',
      )
    }
  })

  test('a made-up number gives a new Part a supplier part of the order’s own new supplier', () => {
    const { spec } = part(id(401), 'New Part', null)
    const bare = { ...spec, supplier: null }
    const parts = [
      { subjectId: id(401), spec: bare, specDigest: partSpecDigest(bare), prior: null },
    ]
    const sku = placeholderSku(sha256(id(401)).toString('hex'))
    const lots = [orderLot(1, { supplierPart: { operationKey: placeholderKey(id(401)) } })]
    const order = orderOf({
      spec: { supplier: { draftId: SUPPLIER.draftId }, number: null, date: null },
      placeholders: [{ subjectId: id(401), sku }],
      lots,
    })
    const companies = [supplierBinding()]
    const { plan } = orderPlan(order, {}, { parts, companies })
    const create = companyCreateKey(SUPPLIER.draftId)
    assert.deepEqual(step(plan, placeholderKey(id(401))), {
      operationKey: placeholderKey(id(401)),
      partSubjectId: id(401),
      kind: 'supplier',
      dependencies: [
        logicalEffectKey(id(401), 'create_part'),
        logicalEffectKey(id(401), 'manufacturer'),
        create,
      ],
      input: { supplier_operation_key: create, SKU: sku },
    })
    assert.deepEqual(step(plan, key('create_order')).dependencies, [create])
    const unused = { ...order, lots: [orderLot(2)] }
    assert.throws(() => orderPlan(unused, {}, { parts, companies }), 'invalid_purchase_order')
  })

  test('its steps don’t count against the catalogue budget', () => {
    const { plan } = orderPlan(orderOf({ lots: LOTS }))
    assert.isTrue(catalogueEffects(plan).every(({ kind }) => !kind.includes('order')))
  })

  test('a plan without an order keeps the bytes it had', () => {
    const { plan, digest } = orderPlan(undefined)
    assert.notProperty(plan, 'purchaseOrder')
    assert.strictEqual(
      digest.toString('hex'),
      '0da6bb493b8b6fb05ecb4e3f8b42d3012eaa974085490526efaebf0aa6332ebb',
    )
  })

  const refusals: [string, (order: PurchaseOrderPlan) => Partial<PurchaseOrderPlan>][] = [
    ['another manifest', () => ({ manifestDigest: 'a'.repeat(64) })],
    ['a changed number', ({ spec }) => ({ spec: { ...spec, number: 'SO-2' } })],
    ['a made order that is new', () => ({ prior: MADE_ORDER, create: null })],
    ['a made order with values to create', () => ({ prior: MADE_ORDER, status: 'placed' })],
    ['a line on a complete order', () => ({ status: 'complete' })],
    [
      'a line it has before it is made',
      () => ({ lots: [orderLot(2, { line: orderLot.line({ row: '31' }) })] }),
    ],
    ['no lot', () => ({ lots: [] })],
    ['a lot twice', () => ({ lots: [LOTS[1]!, LOTS[1]!] })],
    ['lots out of order', () => ({ lots: [LOTS[1]!, LOTS[0]!] })],
    ['a lot the plan doesn’t have', () => ({ lots: [orderLot(3)] })],
    [
      'another Part’s supplier part',
      () => ({ lots: [orderLot(2, { supplierPart: PLANNED_SUPPLIER_PART })] }),
    ],
    [
      'another supplier’s supplier part',
      ({ lots }) => {
        const spec = { supplier: { pk: '73' }, number: null, date: null }
        return { ...orderOf({ spec }), lots }
      },
    ],
    ['finishing with nothing received', () => ({ receiving: 'link', finishes: true })],
    [
      'packaging for a linked lot',
      () => ({ receiving: 'link', lots: [orderLot(2, { packaging: 'Reel' })] }),
    ],
    [
      'a made-up number for a Part not made',
      () => ({ placeholders: [{ subjectId: id(499), sku: 'NO-SKU-0000000A' }] }),
    ],
  ]
  for (const [name, change] of refusals) {
    test(`an order is refused with ${name}`, () => {
      const order = orderOf({ lots: LOTS })
      assert.throws(
        () => orderPlan({ ...order, ...change(order) }),
        /invalid_purchase_order|invalid_effects_plan/,
      )
    })
  }

  test('receiving needs a location, which linking doesn’t', () => {
    const lots = orderOf({ lots: LOTS })
    assert.throws(() => orderPlan(lots, { location: null }), 'invalid_purchase_order')
    orderPlan({ ...lots, receiving: 'link' }, { location: null })
  })
})
