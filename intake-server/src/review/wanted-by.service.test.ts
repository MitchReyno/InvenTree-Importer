import { assert, describe, test } from 'vitest'
import { DRAFTS, cataloguePlan } from '#test/support/catalogue-plan.ts'
import { EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import { supplierPartAddition } from '#test/support/existing-part-changes.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderLot, orderOf, orderPlan, PLANNED_SUPPLIER_PART } from '#test/support/order-plan.ts'
import {
  everyPartStep,
  IMAGE,
  LOT_A,
  LOT_B,
  OTHER_IMAGE,
  OTHER_SHEET,
  PART_SUBJECT,
  SHEET,
  twoLotPlan,
} from '#test/support/two-lot-plans.ts'
import type { Planned, StepKind } from './same-change.ts'
import { everyLotOf, saidSince, wantedBy, type Choices } from './wanted-by.service.ts'

const AT = new Date('2026-01-02T10:00:00.000Z')
const LATER = new Date(AT.getTime() + 60_000)
const ACME = { draft_id: DRAFTS.acme.draftId, kind: 'manufacturer' as const }
const SUPPLIER = {
  observation_id: id(72),
  target_context_id: id(3),
  model: 'company' as const,
  pk: '72',
}
const field = (lot: string, name: string) => `${lot}:${EXISTING_PART}:${name}`

type Company = Choices['companies'][number]
const chose = (lotId: string, role: Company['role'], choice: Company['choice']): Company => ({
  lotId,
  partPk: EXISTING_PART,
  role,
  choice,
})

/** Lot A chose all `everyPartStep` has. Lot B chose something else for each. */
function choices(fields: Partial<Choices> = {}): Choices {
  const named = ['201', '202', 'manufacturer', 'supplier']
  return {
    targets: new Map([LOT_A, LOT_B].map((lot) => [lot, EXISTING_PART])),
    times: new Map([LOT_A, LOT_B].flatMap((lot) => named.map((name) => [field(lot, name), AT]))),
    values: new Map([
      [field(LOT_A, '201'), '4.7 kΩ'],
      [field(LOT_A, '202'), '5 V'],
      [field(LOT_B, '201'), '4.7kΩ'],
      [field(LOT_B, '202'), '3.3 V'],
    ]),
    companies: [
      chose(LOT_A, 'manufacturer', { company: ACME, number: 'MPN-1' }),
      chose(LOT_A, 'supplier', { company: SUPPLIER, number: 'SKU-1' }),
      chose(LOT_B, 'manufacturer', { company: ACME, number: 'MPN-2' }),
      chose(LOT_B, 'supplier', { company: { ...SUPPLIER, pk: '73' }, number: 'SKU-1' }),
    ],
    images: new Map([
      [LOT_A, IMAGE.versionId],
      [LOT_B, OTHER_IMAGE.versionId],
    ]),
    files: new Map([[PART_SUBJECT, SHEET.versionId]]),
    ...fields,
  }
}

const NONE = new Map<string, string[]>()

function keyOf({ plan }: Planned, kind: StepKind) {
  const steps = [
    ...plan.effects,
    ...plan.operations.map((line) => ({ ...line, kind: 'create_stock' })),
  ]
  const step = steps.find((item) => item.kind === kind)
  assert.isDefined(step, kind)
  return step!.operationKey
}

function wanting(planned: Planned, kind: StepKind, given = choices(), successors = NONE) {
  const lots = wantedBy(planned, keyOf(planned, kind), given, successors)
  // A lot is there once for each step it needs a record for.
  return lots && [...new Set(lots.map(({ lotId }) => lotId))]
}

const partSteps = everyPartStep()
const newRecords: Planned = {
  plan: newRecordsPlan({ version: 5, details: { notes: 'Reel' }, stockTags: ['reel'] }).plan,
  states: [],
}
const catalogue: Planned = { plan: cataloguePlan().plan, states: [] }
const [NEW_PART_LOT, OTHER_LOT] = [id(101), id(102)]
const order = orderOf({ lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)] })
order.create = { ...order.create!, note: 'Bought for the bench' }
order.autoComplete = true
order.finishes = true
const ordered: Planned = { plan: orderPlan(order).plan, states: [] }

/** Who wants each kind of step, from a plan whose lots want different things. */
const WANTED: Record<StepKind, [Planned, string[]]> = {
  parameter_change: [partSteps, [LOT_A]],
  parameter_fill: [partSteps, [LOT_A]],
  add_manufacturer_part: [partSteps, [LOT_A]],
  add_supplier_part: [partSteps, [LOT_A]],
  part_image: [partSteps, [LOT_A]],
  // The Part has the file, whichever of its lots is asked.
  datasheet_fill: [partSteps, [LOT_A, LOT_B]],
  // By the lots that want the manufacturer part it goes on, or that it is for.
  manufacturer_datasheet: [partSteps, [LOT_A]],
  create_manufacturer: [partSteps, [LOT_A]],
  create_part: [newRecords, [NEW_PART_LOT]],
  parameter: [newRecords, [NEW_PART_LOT]],
  manufacturer: [newRecords, [NEW_PART_LOT]],
  supplier: [newRecords, [NEW_PART_LOT]],
  part_attachment: [newRecords, [NEW_PART_LOT]],
  create_location: [newRecords, [NEW_PART_LOT]],
  // The batch's supplier goes with every line.
  create_company: [newRecords, [NEW_PART_LOT, OTHER_LOT]],
  create_stock: [newRecords, [NEW_PART_LOT]],
  link_stock_barcode: [newRecords, [NEW_PART_LOT]],
  stock_tags: [newRecords, [NEW_PART_LOT]],
  stock_note: [newRecords, [NEW_PART_LOT]],
  stock_attachment: [newRecords, [NEW_PART_LOT]],
  create_category: [catalogue, [NEW_PART_LOT]],
  create_template: [catalogue, [NEW_PART_LOT]],
  create_category_link: [catalogue, [NEW_PART_LOT]],
  create_order: [ordered, [NEW_PART_LOT, OTHER_LOT]],
  create_order_line: [ordered, [NEW_PART_LOT]],
  issue_order: [ordered, [NEW_PART_LOT, OTHER_LOT]],
  complete_order: [ordered, [NEW_PART_LOT, OTHER_LOT]],
  // Needed by no lot, so it is asked for by the order's key.
  order_note: [ordered, []],
}

describe('wanted-by.service', () => {
  for (const [kind, [planned, lots]] of Object.entries(WANTED)) {
    test(`a ${kind} is wanted by the lots that asked for it, and no other`, () => {
      assert.deepEqual(wanting(planned, kind as StepKind) ?? [], lots)
    })
  }

  test('a value, company part or file is no longer wanted once cleared or replaced', () => {
    const cleared = choices({
      values: new Map([[field(LOT_A, '201'), null]]),
      companies: [],
      images: new Map([[LOT_A, null]]),
      files: new Map([[PART_SUBJECT, null]]),
    })
    const replaced = choices({
      values: new Map([[field(LOT_A, '201'), '4.7 kΩ ']]),
      companies: [chose(LOT_A, 'manufacturer', { company: ACME, number: 'MPN-3' })],
      images: new Map([[LOT_A, OTHER_IMAGE.versionId]]),
      files: new Map([[PART_SUBJECT, OTHER_SHEET.versionId]]),
    })
    const kinds = [
      'parameter_change',
      'add_manufacturer_part',
      'part_image',
      'datasheet_fill',
    ] as const
    for (const kind of kinds) {
      assert.deepEqual(wanting(partSteps, kind, cleared), [], kind)
      assert.deepEqual(wanting(partSteps, kind, replaced), [], kind)
    }
    // What the manufacturer part was needed for goes with it.
    assert.deepEqual(wanting(partSteps, 'create_manufacturer', cleared), [])
    assert.deepEqual(wanting(partSteps, 'manufacturer_datasheet', cleared), [])
  })

  test('nobody is known to want it while no choice is recorded', () => {
    const none = new Map()
    const unread = choices({ times: none, values: none, companies: [], images: none, files: none })
    for (const kind of [
      'parameter_change',
      'add_supplier_part',
      'part_image',
      'datasheet_fill',
    ] as const) {
      assert.isNull(wanting(partSteps, kind, unread), kind)
    }
  })

  test('a lot moved to another Part wants nothing of this one, and one with no Part still does', () => {
    const moved = choices({ targets: new Map([[LOT_A, '145']]), companies: [] })
    const without = choices({ targets: new Map(), companies: [] })
    for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
      assert.notInclude(wanting(partSteps, kind, moved)!, LOT_A)
      assert.include(wanting(partSteps, kind, without)!, LOT_A)
    }
  })

  test('the lots one was split or merged into want what it did, unless they chose otherwise', () => {
    const [first, second, last] = [id(111), id(112), id(113)]
    const successors = new Map([
      [LOT_A, [first, second]],
      [second, [last]],
    ])
    const given = choices()
    assert.deepEqual(wanting(partSteps, 'parameter_change', given, successors), [first, last])
    const other = choices({ values: new Map([...given.values, [field(first, '201'), '1 kΩ']]) })
    assert.deepEqual(wanting(partSteps, 'parameter_change', other, successors), [last])
    // Lot B never wanted it, so nor does what it was split into.
    assert.deepEqual(wanting(partSteps, 'parameter_change', given, new Map([[LOT_B, [first]]])), [
      LOT_A,
    ])
    // Merged with a lot that chose otherwise, it still carries what the first wanted.
    const merged = new Map([LOT_A, LOT_B].map((lot) => [lot, [last]]))
    assert.deepEqual(wanting(partSteps, 'parameter_change', given, merged), [last])
    const lots = everyLotOf(partSteps, keyOf(partSteps, 'parameter_change'), successors)
    assert.sameMembers(lots, [LOT_A, LOT_B, first, second, last])
  })

  test('a lot split again hands on what it chose since, not what it was split from', () => {
    const [half, last] = [id(111), id(112)]
    const successors = new Map([
      [LOT_A, [half]],
      [half, [last]],
    ])
    const given = choices()
    const after = (fields: Partial<Choices>) =>
      wanting(partSteps, 'parameter_change', choices(fields), successors)
    const replaced = new Map([...given.values, [field(half, '201'), '1 kΩ']])
    assert.deepEqual(after({ values: replaced }), [])
    const back = new Map([...replaced, [field(last, '201'), '4.7 kΩ']])
    assert.deepEqual(after({ values: back }), [last])
    const moved = new Map([...given.targets, [half, '145']])
    assert.deepEqual(after({ targets: moved }), [])
  })

  test('a lot split from one that wanted it wants nothing of this Part on another', () => {
    const [stays, moves] = [id(111), id(112)]
    const successors = new Map([[LOT_A, [stays, moves]]])
    const given = choices()
    const moved = choices({ targets: new Map([...given.targets, [moves, '145']]) })
    for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
      assert.deepEqual(wanting(partSteps, kind, moved, successors), [stays], kind)
    }
  })

  test('the batch’s supplier is wanted by every lot, whatever company part named it', () => {
    const supplierDraft = newRecords.plan.companies[0]!.draftId
    const planned = twoLotPlan([supplierPartAddition({ supplier: { draftId: supplierDraft } })], {
      companies: newRecords.plan.companies,
    })
    assert.deepEqual(wanting(planned, 'add_supplier_part', choices({ companies: [] })), [])
    assert.deepEqual(wanting(planned, 'create_company', choices({ companies: [] })), [LOT_A, LOT_B])
  })

  test('only a value or company part says when it was chosen', () => {
    const since = (kind: StepKind, given: Choices) =>
      saidSince(wantedBy(partSteps, keyOf(partSteps, kind), given, NONE)![0]!, given, AT)
    const again = choices({
      times: new Map(['201', 'manufacturer'].map((name) => [field(LOT_A, name), LATER])),
    })
    for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
      assert.isFalse(since(kind, choices()))
      assert.isTrue(since(kind, again))
    }
    assert.isFalse(since('part_image', again))
  })
})
