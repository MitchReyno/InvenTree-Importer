import { assert, describe, test } from 'vitest'
import {
  MADE_ORDER,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { cataloguePlan } from '#test/support/catalogue-plan.ts'
import { everyEffectPlan, EXISTING_PART, id, REUSED_PART } from '#test/support/effects-run-plan.ts'
import { suppliedPlan } from '#test/support/new-supplier.ts'
import { changesPlan, everyChange } from '#test/support/existing-part-changes.ts'
import { datasheetPlan, HELD_MAKER_PART } from '#test/support/manufacturer-datasheets.ts'
import { linesNeeding } from '#/execution/effects/needing-lines.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  createdEarlierFor,
  createdFor,
  lotsOfStep,
  planSteps,
  recordFileCounts,
  recordFileTargets,
  recordTarget,
  targetKey,
} from './targets.ts'

/** Each record's steps by kind, under its model and ID or its create's kind. */
function grouped(plan: EffectsPlan) {
  const steps = planSteps(plan)
  return recordFileTargets(plan).map(({ model, record, steps: own }) => {
    const by =
      'pk' in record ? record.pk : steps.find((s) => s.operationKey === record.operationKey)!.kind
    return `${model} ${by}: ${own.map(({ kind }) => kind).join(' ')}`
  })
}

const stepOf = (plan: EffectsPlan, kind: string) =>
  planSteps(plan).find((step) => step.kind === kind)!

describe('targets', () => {
  test('each step is told in the file of the record it writes to', () => {
    const { plan } = everyEffectPlan()

    assert.sameMembers(grouped(plan), [
      'company create_company: create_company',
      'part create_part: create_part parameter part_attachment part_image',
      'manufacturerpart manufacturer: manufacturer',
      'supplierpart supplier: supplier',
      `part ${REUSED_PART}: part_attachment`,
      `part ${EXISTING_PART}: part_image datasheet_fill parameter_fill`,
      'stockitem create_stock: link_stock_barcode stock_attachment create_stock',
      'stockitem create_stock: link_stock_barcode create_stock',
      'stockitem create_stock: link_stock_barcode create_stock',
    ])
  })

  test('a line’s tags and notes are told with its stock item', () => {
    const { plan } = newRecordsPlan({
      version: 5,
      makes: 'stock',
      stockTags: ['NOS'],
      details: { notes: 'Bent' },
    })
    for (const kind of ['stock_tags', 'stock_note']) {
      const step = stepOf(plan, kind)
      assert.deepEqual(recordTarget(plan, step), {
        model: 'stockitem',
        record: { operationKey: step.partSubjectId },
      })
      assert.deepEqual(lotsOfStep(plan, step), [step.partSubjectId])
    }
  })

  test('a change to an existing Part, and what is added beside it, have their own records', () => {
    const { plan } = changesPlan(everyChange())

    assert.includeMembers(
      grouped(plan).filter((line) => !line.startsWith('stockitem')),
      [`part ${EXISTING_PART}: parameter_change`],
    )
    assert.strictEqual(recordFileCounts(plan).manufacturerpart, 1)
    assert.strictEqual(recordFileCounts(plan).supplierpart, 1)
  })

  test('a datasheet is told with the manufacturer part it goes on', () => {
    for (const [on, record] of [
      ['held', HELD_MAKER_PART],
      ['added', 'add_manufacturer_part'],
      ['new', 'manufacturer'],
    ] as const) {
      const { plan } = datasheetPlan(on)
      const line = grouped(plan).find((item) => item.includes('manufacturer_datasheet'))
      assert.match(line!, new RegExp(`^manufacturerpart ${record}:`), on)
    }
  })

  test('a new category, template and link have no file, and the Part made in them names them', () => {
    const { plan } = cataloguePlan()
    const part = recordFileTargets(plan).find(({ model }) => model === 'part')!

    assert.isNull(recordTarget(plan, stepOf(plan, 'create_category')))
    assert.sameMembers(
      createdFor(plan, part.steps).map(({ kind }) => kind),
      [
        'create_category',
        'create_category',
        'create_template',
        'create_template',
        'create_category_link',
        'create_category_link',
        'create_category_link',
      ].filter((kind) => plan.effects.some((effect) => effect.kind === kind)),
    )
  })

  test('a new location is named by the stock put in it', () => {
    const { plan, keys } = everyEffectPlan()
    const line = planSteps(plan).find((step) => step.operationKey === keys.createdStock)!
    const other = planSteps(plan).find((step) => step.operationKey === keys.existingStock)!

    assert.deepEqual(
      createdFor(plan, [line]).map(({ kind }) => kind),
      ['create_location'],
    )
    assert.isEmpty(createdFor(plan, [other]))
  })

  test('what an earlier round made for a Part or stock is named with that round’s run', () => {
    const prior = (pk: string) => ({ runId: id(951), intentId: id(952), pk })
    const priors = { eprom: prior('811'), resistanceLink: prior('812'), acme: prior('813') }
    const { plan } = cataloguePlan({ priors })
    const [part] = plan.effects.filter(({ kind }) => kind === 'create_part')
    const stock = planSteps(plan).filter(({ kind }) => kind === 'create_stock')

    // The company has a file of its own, from the round that made it.
    assert.sameDeepMembers(createdEarlierFor(plan, [part!]), [
      { kind: 'create_category', pk: '811', name: 'EPROM', runId: id(951) },
      { kind: 'create_category_link', pk: '812', runId: id(951) },
    ])
    assert.isEmpty(createdEarlierFor(plan, stock))
  })

  test('a new category names the one an earlier round made around it', () => {
    const { plan } = cataloguePlan({
      priors: { memory: { runId: id(951), intentId: id(952), pk: '811' } },
    })
    const [part] = plan.effects.filter(({ kind }) => kind === 'create_part')

    assert.deepEqual(createdEarlierFor(plan, [part!]), [
      { kind: 'create_category', pk: '811', name: 'Memory', runId: id(951) },
    ])
  })

  test('a record’s lots are the stock lines that use it', () => {
    const { plan, keys } = everyEffectPlan()
    const lots = (key: string) =>
      lotsOfStep(
        plan,
        planSteps(plan).find((step) => step.operationKey === key)!,
      )

    assert.deepEqual(lots(keys.manufacturer), [keys.createdStock])
    assert.deepEqual(lots(keys.reusedAttachment), [keys.reusedStock])
    assert.deepEqual(lots(keys.datasheetFill), [keys.existingStock])
    assert.deepEqual(lots(keys.link), [keys.createdStock])
    assert.lengthOf(lots(keys.createCompany), 3)
    const { plan: drafted } = cataloguePlan()
    assert.lengthOf(lotsOfStep(drafted, stepOf(drafted, 'create_manufacturer')), 1)
  })

  test('the lots a file names are those that can bring its step into a later round', () => {
    const plans = [
      everyEffectPlan(),
      cataloguePlan(),
      changesPlan(everyChange()),
      suppliedPlan(),
      suppliedPlan({}),
      ...(['held', 'added', 'new'] as const).map((on) => datasheetPlan(on)),
    ]
    for (const { plan } of plans) {
      for (const step of planSteps(plan).filter((each) => recordTarget(plan, each))) {
        const needing = linesNeeding(plan, step.operationKey).map((line) => line.operationKey)
        assert.sameMembers(lotsOfStep(plan, step), needing, step.kind)
      }
    }
  })

  test('one record has one key, however its ID is known', () => {
    assert.strictEqual(targetKey({ model: 'part', record: { pk: '12' } }), 'part:12')
    assert.strictEqual(
      targetKey({ model: 'part', record: { operationKey: id(1) } }),
      `part:step:${id(1)}`,
    )
  })

  test('an order’s file tells of every step on it, whichever round made it', () => {
    const lots = [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)]
    const made = orderPlan(orderOf({ lots, finishes: true })).plan
    assert.include(
      grouped(made),
      'purchaseorder create_order: create_order create_order_line create_order_line issue_order complete_order',
    )
    const [first, second] = made.operations.map(({ operationKey }) => operationKey)
    assert.deepEqual(lotsOfStep(made, stepOf(made, 'issue_order')), [first, second])
    assert.deepEqual(lotsOfStep(made, stepOf(made, 'create_order_line')), [first])

    const later = orderPlan(orderOf({ prior: MADE_ORDER, status: 'placed', lots })).plan
    assert.include(
      grouped(later),
      `purchaseorder ${MADE_ORDER.pk}: create_order_line create_order_line`,
    )
  })
})
