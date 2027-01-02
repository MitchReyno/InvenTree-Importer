import { assert, describe, test } from 'vitest'
import { orderLot, orderOf, orderPlan, placeholderPlan } from '#test/support/order-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { supplierPartAddition } from '#test/support/existing-part-changes.ts'
import { twoLotPlan } from '#test/support/two-lot-plans.ts'
import { nothingLeft } from './nothing-left.service.ts'
import { isOfOrder, lotsOfOrderStep, standsOnOrder, type OrderLot } from './order-step.ts'

const FREE: OrderLot = { retired: false, excluded: false, held: false }

describe('order-step', () => {
  test('an order’s own steps and a made-up supplier part are of the order, and no others', () => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(2)], finishes: true }))
    const ofOrder = plan.effects.filter((step) => isOfOrder(plan, step)).map(({ kind }) => kind)
    const kinds = ['create_order', 'create_order_line', 'issue_order', 'complete_order']
    assert.sameMembers(ofOrder, kinds)
    const stock = plan.operations[0]!.operationKey
    assert.isFalse(isOfOrder(plan, { kind: 'create_stock', operationKey: stock }))

    for (const on of ['new', 'existing'] as const) {
      const { plan: made, operationKey } = placeholderPlan(on)
      const kind = on === 'new' ? 'supplier' : 'add_supplier_part'
      assert.isTrue(isOfOrder(made, { kind, operationKey }), on)
    }
    const { plan: real } = twoLotPlan([supplierPartAddition()])
    const added = real.effects.find(({ kind }) => kind === 'add_supplier_part')!
    assert.isFalse(isOfOrder(real, added))
  })

  test('a line names its lot, a made-up supplier part the lots of its Part, and the order all', () => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(1), orderLot(2)], finishes: true }))
    const lots = plan.operations.map(({ operationKey }) => operationKey)
    const keyOf = (kind: string) => plan.effects.find((step) => step.kind === kind)!
    const named = (kind: string) => lotsOfOrderStep(plan, keyOf(kind).operationKey, new Map())
    assert.deepEqual(named('create_order_line'), [keyOf('create_order_line').partSubjectId])
    assert.deepEqual(named('complete_order'), lots)

    const { plan: made, operationKey, bought } = placeholderPlan('existing')
    const other = made.operations.find((line) => line.operationKey !== bought)!.operationKey
    const subjects = new Map([
      [bought, id(401)],
      [other, id(402)],
    ])
    assert.deepEqual(lotsOfOrderStep(made, operationKey, subjects), [bought])
    assert.sameMembers(lotsOfOrderStep(made, operationKey, new Map()), [bought, other])
  })

  test('a step ends only when every lot it could be for is left out, and none was split', () => {
    const ends = (lots: OrderLot[], ruledOutBy: 'kept_as_found' | 'not_made' | null = null) =>
      nothingLeft({ ruledOutBy, lots: standsOnOrder(lots, ruledOutBy), onMade: false })
    const excluded = { ...FREE, excluded: true }
    const held = { ...FREE, held: true }
    const retired = { ...excluded, retired: true }
    assert.isTrue(ends([excluded, excluded]))
    assert.isFalse(ends([excluded, FREE]))
    assert.isFalse(ends([excluded, held]))
    assert.isFalse(ends([{ ...excluded, held: true }]))
    assert.isFalse(ends([excluded, retired]))
    assert.isFalse(ends([]))

    assert.isTrue(ends([excluded, held], 'kept_as_found'))
    assert.isTrue(ends([], 'kept_as_found'))
    assert.isFalse(ends([held, FREE], 'kept_as_found'))
    assert.isFalse(ends([retired], 'kept_as_found'))
  })
})
