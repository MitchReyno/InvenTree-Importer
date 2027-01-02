import { assert, describe, test } from 'vitest'
import {
  ORDER_DRAFT,
  orderLot,
  orderOf,
  orderPlan,
  placeholderPlan,
} from '#test/support/order-plan.ts'
import { orderStepKey } from '#/execution/effects/purchase-order-plan.ts'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { everyEffectPlan } from '#test/support/effects-run-plan.ts'
import { suppliedPlan } from '#test/support/new-supplier.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { existingPartChangeKey } from './existing-part-changes.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { linesNeeding } from './needing-lines.ts'
import { catalogueCreateKey } from './catalogue-plan.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { datasheetPlan, placedKeys } from '#test/support/manufacturer-datasheets.ts'

const lineKey = (line: EffectsPlan['operations'][number]) => line.operationKey
const lines = (plan: EffectsPlan, key: string) => linesNeeding(plan, key).map(lineKey)

describe('needing-lines', () => {
  test('a step goes with the lines of its Part, of what needs it, or its own', () => {
    const { plan, keys } = everyEffectPlan()
    const [created, reused, existing] = [
      [keys.createdStock],
      [keys.reusedStock],
      [keys.existingStock],
    ]
    for (const key of [
      keys.createdStock,
      keys.link,
      keys.stockAttachment,
      keys.createLocation,
      keys.createPart,
      keys.parameter,
      keys.supplier,
      keys.createdAttachment,
      keys.createdImage,
    ]) {
      assert.deepEqual(lines(plan, key), created)
    }
    assert.deepEqual(lines(plan, keys.reusedAttachment), reused)
    for (const key of [keys.existingImage, keys.datasheetFill, keys.parameterFill]) {
      assert.deepEqual(lines(plan, key), existing)
    }
    // Whether or not a Part uses it, as here.
    assert.deepEqual(lines(plan, keys.createCompany), plan.operations.map(lineKey))
  })

  test('a new catalogue record goes with every line its Part or change is for', () => {
    const { plan, keys } = cataloguePlan()
    for (const key of [keys.memory, keys.resistance, keys.gradeLink, keys.acme]) {
      assert.deepEqual(lines(plan, key), [keys.stock])
    }
    const changes = everyChange()
    const changed = changesPlan(changes).plan
    const line = [changed.operations[0]!.operationKey]
    for (const key of [catalogueCreateKey(DRAFTS.acme), ...changes.map(existingPartChangeKey)]) {
      assert.deepEqual(lines(changed, key), line)
    }
  })

  test('a new supplier goes with the lines whose Part names it, or every line of its batch', () => {
    const { plan, keys } = suppliedPlan()
    assert.deepEqual(lines(plan, keys.createCompany), [keys.stock])
    const batch = suppliedPlan({}).plan
    assert.deepEqual(lines(batch, keys.createCompany), [keys.stock, keys.otherStock])
  })

  test('a manufacturer part’s datasheets go with the lines of the Part it is on', () => {
    for (const on of ['new', 'added', 'held'] as const) {
      const { plan } = datasheetPlan(on)
      for (const key of placedKeys(on)) {
        assert.deepEqual(lines(plan, key), [plan.operations[0]!.operationKey], on)
      }
    }
  })

  test('an order goes with every lot on it, and a line with its own', () => {
    const { plan } = orderPlan(orderOf({ lots: [orderLot(2)], finishes: true }))
    const lot = orderLot(2).stockOperationKey
    for (const kind of ['create_order', 'issue_order', 'complete_order'] as const) {
      assert.deepEqual(lines(plan, orderStepKey(ORDER_DRAFT, kind)), [lot], kind)
    }
    assert.deepEqual(lines(plan, orderStepKey(lot, 'create_order_line')), [lot])

    // One lot is received, and the other only linked to the order.
    const linked = { ...orderLot(1), line: null, supplierPart: null }
    const both = orderPlan(orderOf({ lots: [linked, orderLot(2)], finishes: true })).plan
    for (const kind of ['issue_order', 'complete_order'] as const) {
      const keys = [linked.stockOperationKey, lot]
      assert.deepEqual(lines(both, orderStepKey(ORDER_DRAFT, kind)), keys, kind)
    }
  })

  test('a made-up supplier part goes only with the lots bought as it', () => {
    for (const on of ['new', 'existing'] as const) {
      const { plan, operationKey, bought } = placeholderPlan(on)
      assert.lengthOf(plan.operations, 2)
      assert.deepEqual(lines(plan, operationKey), [bought], on)
    }
  })
})
