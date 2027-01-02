import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import type { StepRecordDto, SupportedEffectResultDto } from '@invimport/contracts'
import type { LastLooks, TargetRecord } from '#/execution/effects/deleted-records.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { buildRealServerPlan } from '#/execution/effects/stage-effects-plan.ts'
import { DRAFTS } from '#test/support/catalogue-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { everyEffectPlan, EXISTING_PART, supportedState } from '#test/support/effects-run-plan.ts'
import { LATER_RUN, newRecordsRun } from '#test/support/effects-run.ts'
import {
  changesPlan,
  changesPlanInput,
  manufacturerPartAddition,
} from '#test/support/existing-part-changes.ts'
import { journalRead } from '#test/support/fake-executor.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { BOOK, datasheetPlan, ON } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  MADE_ORDER,
  orderLot,
  orderOf,
  orderPlan,
  PLANNED_SUPPLIER_PART,
} from '#test/support/order-plan.ts'
import type { Again } from './round-outcomes.service.ts'
import { roundLooks } from './last-look.service.ts'
import { goesOn, stepRecords, stuckSteps } from './step-record.service.ts'

useSystemClock()

type StepKind = SupportedEffectResultDto['kind']

const stuck = (states: readonly SupportedState[], steps = new Map<string, Again>()) =>
  stuckSteps(states, { steps, sendable: new Set() })

const PART = '900'
const ITEM = '7101'
const MAKER_PART = '88'
const ORDER = '12'
const COMPANY = '71'

/** The record each create of a plan made. */
const MADE_AS: Partial<Record<StepKind, string>> = {
  create_part: PART,
  create_stock: ITEM,
  manufacturer: MAKER_PART,
  add_manufacturer_part: MAKER_PART,
  create_manufacturer: COMPANY,
  create_order: ORDER,
}

interface Row {
  plan: EffectsPlan
  on: StepRecordDto
  record: TargetRecord
  /** The create that made the record; null when InvenTree had it and the plan names it. */
  madeBy: StepKind | null
}

const catalogue = everyEffectPlan().plan
const changes = changesPlan().plan
const datasheets = datasheetPlan('new').plan
const { plan: stock } = newRecordsPlan({
  details: { notes: 'From the blue drawer' },
  stockTags: ['reel'],
})
const { plan: order } = orderPlan(
  orderOf({
    lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)],
    create: { description: 'Two bags', currency: 'AUD', note: 'Paid by card' },
    finishes: true,
  }),
)

const onPart = (plan: EffectsPlan, pk = PART): Row => ({
  plan,
  on: { model: 'part', pk },
  record: { model: 'Part', pk },
  madeBy: pk === PART ? 'create_part' : null,
})
const onItem: Row = {
  plan: stock,
  on: { model: 'stockitem', pk: ITEM },
  record: { model: 'StockItem', pk: ITEM },
  madeBy: 'create_stock',
}
const onOrder: Row = {
  plan: order,
  on: { model: 'purchaseorder', pk: ORDER },
  record: { model: 'PurchaseOrder', pk: ORDER },
  madeBy: 'create_order',
}

/** Null for a step that makes a record of its own. */
const ROWS: Record<StepKind, Row | null> = {
  parameter: onPart(catalogue),
  manufacturer: onPart(catalogue),
  supplier: onPart(catalogue),
  part_attachment: onPart(catalogue),
  part_image: onPart(catalogue),
  datasheet_fill: onPart(catalogue, EXISTING_PART),
  parameter_fill: onPart(catalogue, EXISTING_PART),
  parameter_change: onPart(changes, EXISTING_PART),
  add_manufacturer_part: onPart(changes, EXISTING_PART),
  add_supplier_part: onPart(changes, EXISTING_PART),
  manufacturer_datasheet: {
    plan: datasheets,
    on: { model: 'manufacturerpart', pk: MAKER_PART },
    record: { model: 'ManufacturerPart', pk: MAKER_PART },
    madeBy: 'manufacturer',
  },
  link_stock_barcode: onItem,
  stock_tags: onItem,
  stock_note: onItem,
  stock_attachment: onItem,
  order_note: onOrder,
  create_order_line: onOrder,
  issue_order: onOrder,
  complete_order: onOrder,
  create_stock: null,
  create_part: null,
  create_location: null,
  create_company: null,
  create_manufacturer: null,
  create_category: null,
  create_template: null,
  create_category_link: null,
  create_order: null,
}

const kinds = Object.entries(ROWS) as [StepKind, Row | null][]

/** Every step of a plan, its creates made as `MADE_AS` says unless `left` says what became of one. */
function statesOf(
  plan: EffectsPlan,
  left: Partial<Record<string, Partial<SupportedState>>> = {},
): SupportedState[] {
  return [
    ...plan.effects,
    ...plan.operations.map(({ operationKey }) => ({
      operationKey,
      kind: 'create_stock' as const,
    })),
  ].map(({ operationKey, kind }) => {
    const pk = MADE_AS[kind]
    const made = pk ? { certainty: 'confirmed' as const, remotePks: [pk] } : {}
    return supportedState({ operationKey, kind, ...made, ...left[kind] })
  })
}

/** These records last found deleted, with none that was on them seen since. */
function deleted(...records: TargetRecord[]): LastLooks {
  const has = (target: TargetRecord | null) =>
    records.some(({ model, pk }) => model === target?.model && pk === target.pk)
  return { has, goneWith: (_, owner) => (has(owner) ? owner : null) }
}

const firstOf = (states: readonly SupportedState[], kind: StepKind) =>
  states.find((state) => state.kind === kind)!

describe('step-record.service', () => {
  test('each kind of step goes on its record, there or deleted, once its number is known', () => {
    for (const [kind, row] of kinds) {
      if (!row) {
        const own = supportedState({ kind })
        assert.isNull(goesOn(catalogue, [own], own, deleted()), kind)
        continue
      }
      const { plan, on, record, madeBy } = row
      const states = statesOf(plan)
      const step = firstOf(states, kind)
      assert.deepEqual(goesOn(plan, states, step, deleted()), on, kind)
      assert.deepEqual(goesOn(plan, states, step, deleted(record)), { ...on, deleted: true }, kind)

      if (madeBy) {
        // A lost create may have made another record than the one its reply names.
        for (const lost of [
          { certainty: 'none', remotePks: [] },
          { certainty: 'unknown' },
        ] as const) {
          const without = statesOf(plan, { [madeBy]: lost as Partial<SupportedState> })
          assert.isNull(goesOn(plan, without, firstOf(without, kind), deleted(record)), kind)
        }
      }
    }
  })

  test('a step goes on the record another round made, where its own round made none', () => {
    const lost = (kind: StepKind) => ({ [kind]: { certainty: 'none' as const, remotePks: [] } })
    const on = (plan: EffectsPlan, kind: StepKind, create: StepKind, made: [string, string][]) => {
      const states = statesOf(plan, { ...lost(create), [kind]: { rejected: true } })
      const records = stepRecords(plan, states, stuck(states), new Map(made), deleted())
      return records.get(firstOf(states, kind).operationKey)?.goes_on
    }
    const subject = catalogue.parts[0]!.subjectId
    assert.deepEqual(on(catalogue, 'part_attachment', 'create_part', [[subject, '901']]), {
      model: 'part',
      pk: '901',
    })
    assert.isUndefined(on(catalogue, 'part_attachment', 'create_part', []))
    const lot = stock.operations[0]!.operationKey
    assert.deepEqual(on(stock, 'stock_note', 'create_stock', [[lot, '7102']]), {
      model: 'stockitem',
      pk: '7102',
    })

    // An outcome that isn't known may be another record than the one the other round made.
    const unknown = statesOf(stock, {
      create_stock: { certainty: 'unknown', remotePks: [] },
      stock_note: { rejected: true },
    })
    const made = new Map([[lot, '7102']])
    assert.isEmpty(stepRecords(stock, unknown, stuck(unknown), made, deleted()))
  })

  test('an item and a manufacturer part go with their Part, which alone is found deleted', () => {
    const part: TargetRecord = { model: 'Part', pk: PART }
    for (const kind of ['link_stock_barcode', 'stock_note', 'manufacturer_datasheet'] as const) {
      const { plan, on } = ROWS[kind]!
      const states = statesOf(plan)
      const step = firstOf(states, kind)
      assert.deepEqual(goesOn(plan, states, step, deleted(part)), { ...on, deleted: true }, kind)
    }
  })

  test('a manufacturer part goes with its company, which alone is found deleted', () => {
    const drafted = manufacturerPartAddition({ company: { draftId: DRAFTS.acme.draftId } })
    const draftedDatasheet = {
      ...ON.added,
      manufacturerPart: { operationKey: existingPartChangeKey(drafted) },
      document: 'datasheet' as const,
      version: BOOK,
    }
    const { plan: onDraft } = buildRealServerPlan(
      {
        ...changesPlanInput([drafted]),
        evidence: [BOOK],
        manufacturerDatasheets: [draftedDatasheet],
      },
      'owned-fake-effects/5',
    )
    const { on } = ROWS.manufacturer_datasheet!
    const plans = { 'new Part': datasheets, 'Part it had': datasheetPlan('added').plan, onDraft }
    for (const [name, plan] of Object.entries(plans)) {
      const states = statesOf(plan)
      const step = firstOf(states, 'manufacturer_datasheet')
      const gone = deleted({ model: 'Company', pk: COMPANY })
      assert.deepEqual(goesOn(plan, states, step, gone), { ...on, deleted: true }, name)
      const another = deleted({ model: 'Company', pk: '72' })
      assert.deepEqual(goesOn(plan, states, step, another), on, name)
    }
  })

  test('an order an earlier round made is the one its steps go on', () => {
    const { plan } = orderPlan(
      orderOf({
        prior: MADE_ORDER,
        status: 'placed',
        lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART })],
        finishes: true,
      }),
    )
    const states = statesOf(plan)
    const step = firstOf(states, 'complete_order')
    assert.deepEqual(goesOn(plan, states, step, deleted()), onOrder.on)
  })

  test('only a step no round can send has one, and any round may have found it deleted', async () => {
    const run = await newRecordsRun({ makes: 'stock' })
    await run.apply()
    const client = run.client as unknown as PoolClient
    const applied = await run.states()
    const link = firstOf(applied, 'link_stock_barcode')
    const item = firstOf(applied, 'create_stock').remotePks[0]!

    const read = async (fields: Partial<SupportedState>, way?: Again, canGo = false) => {
      const states = applied.map((state) => (state === link ? { ...state, ...fields } : state))
      const again = new Map(way ? [[link.operationKey, way]] : [])
      const looks = await roundLooks(client, run.plan, states)
      const sendable = new Set(canGo ? [link.operationKey] : [])
      const unsent = stuckSteps(states, { steps: again, sendable })
      const records = stepRecords(run.plan, states, unsent, new Map(), looks)
      return Object.fromEntries(records)
    }
    const on = (fields: Partial<StepRecordDto> = {}) => ({
      [link.operationKey]: { goes_on: { model: 'stockitem', pk: item, ...fields } },
    })
    const refused = { certainty: 'none', rejected: true } as const

    assert.isEmpty(await read({}))
    assert.isEmpty(await read({ certainty: 'none' }))
    assert.isEmpty(await read({ certainty: 'unknown' }))
    assert.isEmpty(await read(refused, { may_prepare_again: true }, true))
    // Only an excluded lot could send it.
    assert.deepEqual(await read(refused, { may_prepare_again: true }), on())
    const two = { round_number: '2', run_id: null }
    assert.isEmpty(await read(refused, { prepared_again: two }))
    assert.deepEqual(await read(refused), on())
    assert.deepEqual(await read(refused, { needs_nobody: true }), on())
    assert.deepEqual(await read({ certainty: 'none', conflict: 'create_not_made' }), on())
    assert.deepEqual(await read({ certainty: 'none', ruledOutBy: 'not_made' }, {}), on())

    const stockRead = { kind: 'get_stock', pk: item }
    journalRead(run.tables, LATER_RUN.runId, stockRead, deletedReply('create_stock'))
    assert.deepEqual(await read(refused), on({ deleted: true }))
    const there = { status: 200, body: { pk: Number(item), part: 9001 } }
    journalRead(run.tables, LATER_RUN.runId, stockRead, there)
    assert.deepEqual(await read(refused), on())

    // That look had it on another Part, so it didn't go with the one it was added to.
    const part = run.plan.operations[0]!.part!
    const gone = deletedReply('create_part')
    journalRead(run.tables, LATER_RUN.runId, { kind: 'get_part', pk: part }, gone)
    assert.deepEqual(await read(refused), on())
    journalRead(run.tables, LATER_RUN.runId, { kind: 'get_part', pk: '9001' }, gone)
    assert.deepEqual(await read(refused), on({ deleted: true }))
  })
})
