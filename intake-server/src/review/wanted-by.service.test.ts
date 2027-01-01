import { placeholderSku, type CompanyPartChoiceDto } from '@invimport/contracts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { assert, describe, test } from 'vitest'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import type { ChosenFile } from '#/media/reads.service.ts'
import { DRAFTS, cataloguePlan } from '#test/support/catalogue-plan.ts'
import { EXISTING_PART, id } from '#test/support/effects-run-plan.ts'
import {
  manufacturerPartAddition,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { BOOK, PAGES } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { orderLot, orderOf, orderPlan, PLANNED_SUPPLIER_PART } from '#test/support/order-plan.ts'
import {
  everyPartStep,
  heldSheets,
  IMAGE,
  LOT_A,
  LOT_B,
  NEW_MAKER,
  OTHER_IMAGE,
  OTHER_SHEET,
  PART_SUBJECT,
  SHEET,
  twoLotPlan,
} from '#test/support/two-lot-plans.ts'
import { plannedWrite, type Planned, type StepKind } from './same-change.ts'
import {
  everyLotOf,
  saidSince,
  surelySends,
  wantedBy,
  wouldSend,
  type Choices,
} from './wanted-by.service.ts'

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

type Role = 'manufacturer' | 'supplier'
type Company = [string, CompanyPartChoiceDto | null]
const chose = (lot: string, role: Role, choice: CompanyPartChoiceDto | null): Company => [
  field(lot, role),
  choice,
]

/** Lot A chose all `everyPartStep` has. Lot B chose something else for each. */
function choices(fields: Partial<Choices> = {}): Choices {
  const named = ['201', '202', 'manufacturer', 'supplier']
  return {
    parts: new Map([LOT_A, LOT_B].map((lot) => [lot, EXISTING_PART])),
    times: new Map([LOT_A, LOT_B].flatMap((lot) => named.map((name) => [field(lot, name), AT]))),
    values: new Map([
      [field(LOT_A, '201'), '4.7 kΩ'],
      [field(LOT_A, '202'), '5 V'],
      [field(LOT_B, '201'), '4.7kΩ'],
      [field(LOT_B, '202'), '3.3 V'],
    ]),
    companies: new Map([
      chose(LOT_A, 'manufacturer', { company: ACME, number: 'MPN-1' }),
      chose(LOT_A, 'supplier', { company: SUPPLIER, number: 'SKU-1' }),
      chose(LOT_B, 'manufacturer', { company: ACME, number: 'MPN-2' }),
      chose(LOT_B, 'supplier', { company: { ...SUPPLIER, pk: '73' }, number: 'SKU-1' }),
    ]),
    images: new Map([
      [LOT_A, { part: IMAGE.versionId, stock: [] }],
      [LOT_B, { part: OTHER_IMAGE.versionId, stock: [] }],
    ]),
    subjects: new Map([LOT_A, LOT_B].map((lot) => [lot, PART_SUBJECT])),
    files: new Map([[PART_SUBJECT, chosenFile(SHEET.blobDigest)], ...newFiles()]),
    ...fields,
  }
}

const chosenFile = (digest: string, cutFrom: string | null = null): ChosenFile => ({
  digest,
  cutFrom,
})

/** The files `newRecords` sends to its new Part and to the lot. */
function newFiles(): [string, ChosenFile][] {
  const { partAttachments, attachments } = newRecords.plan
  const ofParts = partAttachments.map(
    (file) => [file.partSubjectId, chosenFile(file.version.blobDigest)] as [string, ChosenFile],
  )
  const ofLots = attachments.map(
    (file) => [file.stockOperationKey, chosenFile(file.blobDigest)] as [string, ChosenFile],
  )
  return [...ofParts, ...ofLots]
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
  plan: newRecordsPlan({ details: { notes: 'Reel' }, stockTags: ['reel'] }).plan,
  states: [],
  made: new Map(),
}
const catalogue: Planned = { plan: cataloguePlan().plan, states: [], made: new Map() }
const [NEW_PART_LOT, OTHER_LOT] = [id(101), id(102)]
const order = orderOf({ lots: [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)] })
order.create = { ...order.create!, note: 'Bought for the bench' }
order.autoComplete = true
order.finishes = true
const ordered: Planned = { plan: orderPlan(order).plan, states: [], made: new Map() }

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
      companies: new Map([chose(LOT_A, 'manufacturer', null)]),
      images: new Map([[LOT_A, { part: null, stock: [] }]]),
      files: new Map([[PART_SUBJECT, null]]),
    })
    const replaced = choices({
      values: new Map([[field(LOT_A, '201'), '4.7 kΩ ']]),
      companies: new Map([chose(LOT_A, 'manufacturer', { company: ACME, number: 'MPN-3' })]),
      images: new Map([[LOT_A, { part: OTHER_IMAGE.versionId, stock: [] }]]),
      files: new Map([[PART_SUBJECT, chosenFile(OTHER_SHEET.blobDigest)]]),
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
    const unread = choices({
      times: none,
      values: none,
      companies: none,
      images: none,
      files: none,
    })
    for (const kind of [
      'parameter_change',
      'add_supplier_part',
      'part_image',
      'datasheet_fill',
    ] as const) {
      assert.isNull(wanting(partSteps, kind, unread), kind)
    }
  })

  // Every state of a lot's Part against every state of its last choice for this one.
  const PARTS = { this: EXISTING_PART, another: '145', 'a new': null, no: undefined }
  const LAST = { chosen: 'wants', cleared: 'declines', replaced: 'declines' } as const
  for (const [use, part] of Object.entries(PARTS)) {
    for (const [last, says] of Object.entries(LAST)) {
      test(`on ${use} Part, a lot whose last choice was ${last} is read by both`, () => {
        const value = { chosen: '4.7 kΩ', cleared: null, replaced: '1 kΩ' }[last]!
        const maker = (number: string) => ({ company: ACME, number })
        const choice = { chosen: maker('MPN-1'), cleared: null, replaced: maker('MPN-3') }[last]!
        const given = (lot: string) =>
          choices({
            parts: new Map(part === undefined ? [] : [[lot, part]]),
            values: new Map([[field(lot, '201'), value]]),
            companies: new Map([chose(lot, 'manufacturer', choice)]),
          })
        const isWanted = says === 'wants' && (use === 'this' || use === 'no')
        for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
          assert.deepEqual(wanting(partSteps, kind, given(LOT_A)), isWanted ? [LOT_A] : [], kind)
        }
        // A lot split from one that wanted it says the same for itself.
        const half = id(111)
        const split = given(half)
        const before = choices()
        const both = choices({
          parts: new Map([[LOT_A, EXISTING_PART], ...split.parts]),
          values: new Map([...before.values, ...split.values]),
          companies: new Map([...before.companies, ...split.companies]),
        })
        const successors = new Map([[LOT_A, [half]]])
        for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
          assert.deepEqual(wanting(partSteps, kind, both, successors), isWanted ? [half] : [], kind)
        }
      })
    }
  }

  // Every kind of file against every state of what was chosen, for a lot and for its split half.
  const NEW_PART = newRecords.plan.parts[0]!.subjectId
  const photo = newRecords.plan.attachments[0]!
  const held = heldSheets()
  const byFile = (of: string) => (digest: string | null) => ({
    files: new Map([
      [of, digest && chosenFile(digest, digest === PAGES.blobDigest ? BOOK.blobDigest : null)],
    ]) as Choices['files'],
  })
  const FILES: [string, Planned, string, string, (chosen: string | null) => Partial<Choices>][] = [
    ['datasheet_fill', partSteps, LOT_A, SHEET.blobDigest, byFile(PART_SUBJECT)],
    ['part_attachment', newRecords, NEW_PART_LOT, photo.blobDigest, byFile(NEW_PART)],
    ['stock_attachment', newRecords, NEW_PART_LOT, photo.blobDigest, byFile(NEW_PART_LOT)],
    [
      'stock_attachment',
      newRecords,
      NEW_PART_LOT,
      photo.blobDigest,
      (digest) => ({
        files: new Map(),
        images: new Map([[NEW_PART_LOT, { part: null, stock: digest ? ['a', digest] : [] }]]),
      }),
    ],
    [
      'part_image',
      partSteps,
      LOT_A,
      IMAGE.versionId,
      (part) => ({ images: new Map([[LOT_A, { part, stock: [] }]]) }),
    ],
    ['manufacturer_datasheet', held, LOT_A, PAGES.blobDigest, byFile(PART_SUBJECT)],
  ]
  for (const [index, [kind, planned, lot, file, given]] of FILES.entries()) {
    test(`file ${index + 1}, a ${kind}, is wanted only while it is the one chosen`, () => {
      const half = id(111)
      const split = new Map([[lot, [half]]])
      const steps = planned.plan.effects.filter((effect) => effect.kind === kind)
      assert.isNotEmpty(steps)
      for (const { operationKey } of steps) {
        const wants = (chosen: string | null, successors = NONE) =>
          wantedBy(planned, operationKey, choices(given(chosen)), successors)?.map(
            ({ lotId }) => lotId,
          )
        assert.include(wants(file) ?? [], lot)
        assert.include(wants(file, split) ?? [], half)
        for (const other of [null, 'f'.repeat(64)]) {
          assert.deepEqual(wants(other), [])
          assert.deepEqual(wants(other, split), [])
        }
        const unread = { files: new Map(), images: new Map() }
        assert.isNull(wantedBy(planned, operationKey, choices(unread), NONE))
      }
    })
  }

  test('a new Part’s step goes by what its lot chose there once it uses the made Part', () => {
    const made = new Map([[NEW_PART, EXISTING_PART]])
    const planned = { ...newRecords, made }
    const { parameters, manufacturer, supplier } = planned.plan.parts[0]!.spec
    const { template, value } = parameters[0]!
    const pkOf = (of: object) => ('pk' in of ? String(of.pk) : '')
    const company = (of: object) => ({ ...SUPPLIER, pk: pkOf(of) })
    const lot = NEW_PART_LOT
    const chosen = {
      parameter: { values: new Map([[field(lot, pkOf(template)), value]]) },
      manufacturer: {
        companies: new Map([
          chose(lot, 'manufacturer', {
            company: company(manufacturer!.company),
            number: manufacturer!.mpn,
          }),
        ]),
      },
      supplier: {
        companies: new Map([
          chose(lot, 'supplier', { company: company(supplier!.company), number: supplier!.sku }),
          chose(lot, 'manufacturer', {
            company: company(manufacturer!.company),
            number: manufacturer!.mpn,
          }),
        ]),
      },
    }
    const none = { values: new Map(), companies: new Map() }
    for (const kind of ['parameter', 'manufacturer', 'supplier'] as const) {
      const write = plannedWrite(planned, { kind, operationKey: keyOf(planned, kind) })!
      const cleared = {
        values: new Map([[field(lot, pkOf(template)), null]]),
        companies: new Map([chose(lot, 'manufacturer', null), chose(lot, 'supplier', null)]),
      }
      const read = (fields: Partial<Choices>, part: string | null = EXISTING_PART) => {
        const given = choices({
          ...none,
          ...fields,
          parts: new Map([[lot, part]]),
          subjects: new Map([[lot, NEW_PART]]),
        })
        return [wanting(planned, kind, given)!.length, wouldSend(write, lot, given, made)]
      }
      assert.deepEqual(read(chosen[kind]), [1, true], kind)
      // Having said nothing there, it still has the one the new Part was to get.
      assert.deepEqual(read({}), [1, false], kind)
      assert.deepEqual(read(cleared), [0, false], kind)
      // It may still get the new Part, or have gone to another one.
      assert.deepEqual(read(cleared, null), [1, null], kind)
      assert.deepEqual(read(cleared, '999'), [1, false], kind)
      // A half says what it chose for itself, or what the lot it came from did.
      const half = id(111)
      const split = (fields: Partial<Choices>) =>
        wanting(
          planned,
          kind,
          choices({
            ...none,
            ...fields,
            parts: new Map([lot, half].map((one) => [one, EXISTING_PART])),
          }),
          new Map([[lot, [half]]]),
        )
      assert.deepEqual(split(cleared), [], kind)
      assert.deepEqual(split({}), [half], kind)
      assert.deepEqual(split(chosen[kind]), [half], kind)
    }
    // Without the manufacturer part it was of, a round would add another supplier part.
    const supplierStep = { kind: 'supplier', operationKey: keyOf(planned, 'supplier') } as const
    const alone = choices({
      companies: new Map([
        chose(lot, 'supplier', { company: company(supplier!.company), number: supplier!.sku }),
      ]),
      parts: new Map([[lot, EXISTING_PART]]),
    })
    assert.isFalse(wouldSend(plannedWrite(planned, supplierStep)!, lot, alone, made))
    const create = plannedWrite(planned, {
      kind: 'create_part',
      operationKey: keyOf(planned, 'create_part'),
    })!
    const using = choices({ parts: new Map([[lot, EXISTING_PART]]) })
    assert.isNull(wouldSend(create, lot, using, made))
  })

  test('a round sends a supplier part only with the manufacturer part it was planned with', () => {
    const maker = { company: ACME, number: 'MPN-1' }
    const offered = (planned: Planned, kind: StepKind, lot: string, chosen: typeof maker | null) =>
      wouldSend(
        plannedWrite(planned, { kind, operationKey: keyOf(planned, kind) })!,
        lot,
        choices({
          parts: new Map([[lot, EXISTING_PART]]),
          companies: new Map([
            chose(lot, 'supplier', { company: SUPPLIER, number: 'SKU-1' }),
            chose(lot, 'manufacturer', chosen),
          ]),
        }),
        planned.made,
      )
    const parts = newRecords.plan.parts.map((item) => ({
      ...item,
      spec: {
        ...item.spec,
        manufacturer: null,
        supplier: { company: { pk: SUPPLIER.pk }, sku: 'SKU-1' },
      },
    }))
    const alone = {
      ...newRecords,
      plan: { ...newRecords.plan, parts },
      made: new Map([[NEW_PART, EXISTING_PART]]),
    } as unknown as Planned
    assert.isTrue(offered(alone, 'supplier', NEW_PART_LOT, null))
    assert.isFalse(offered(alone, 'supplier', NEW_PART_LOT, maker))
  })

  test('a round surely sends a lot what it chose itself, and the records that needs', () => {
    const sure = (planned: Planned, kind: StepKind, lot: string, given = choices()) =>
      surelySends(planned, keyOf(planned, kind), lot, given)
    for (const kind of ['parameter_change', 'add_supplier_part', 'create_manufacturer'] as const) {
      assert.isTrue(sure(partSteps, kind, LOT_A), kind)
      assert.isFalse(sure(partSteps, kind, LOT_B), kind)
    }
    // Match's answer decides a fill too, and the plan has only the number of this manufacturer part.
    assert.isFalse(sure(partSteps, 'parameter_fill', LOT_A))
    const ofHeld = twoLotPlan([supplierPartAddition({ manufacturerPart: { pk: '88' } })])
    assert.isFalse(sure(ofHeld, 'add_supplier_part', LOT_A))
    // A new Part goes with its fields or not at all, and no choice of a lot says which.
    const using = choices({ parts: new Map([[NEW_PART_LOT, EXISTING_PART]]) })
    for (const kind of ['create_part', 'parameter', 'create_stock'] as const) {
      assert.isFalse(sure(newRecords, kind, NEW_PART_LOT, using), kind)
    }
  })

  test('a lot with no Part for now still wants a change, and no round sends it', () => {
    const given = choices({ parts: new Map([[LOT_B, EXISTING_PART]]) })
    for (const kind of ['parameter_change', 'add_supplier_part', 'datasheet_fill'] as const) {
      const write = plannedWrite(partSteps, { kind, operationKey: keyOf(partSteps, kind) })!
      assert.include(wanting(partSteps, kind, given)!, LOT_A, kind)
      assert.isFalse(wouldSend(write, LOT_A, given, partSteps.made), kind)
    }
    // It can still get the new Part this one is of.
    const write = plannedWrite(newRecords, {
      kind: 'parameter',
      operationKey: keyOf(newRecords, 'parameter'),
    })!
    assert.isNull(wouldSend(write, NEW_PART_LOT, given, newRecords.made))
  })

  test('a lot that left the batch’s Part whose file was planned wants it, and sends only its own', () => {
    const other = id(112)
    const write = plannedWrite(partSteps, {
      kind: 'datasheet_fill',
      operationKey: keyOf(partSteps, 'datasheet_fill'),
    })!
    const sheet = chosenFile(SHEET.blobDigest)
    const offered = (
      subject: string,
      files: [string, ChosenFile | null][],
      part = EXISTING_PART,
    ) => {
      const given = choices({
        parts: new Map([[LOT_A, part]]),
        subjects: new Map([[LOT_A, subject]]),
        files: new Map([[PART_SUBJECT, sheet], ...files]),
      })
      const wanted = wanting(partSteps, 'datasheet_fill', given)!.includes(LOT_A)
      return [wanted, wouldSend(write, LOT_A, given, partSteps.made)]
    }
    assert.deepEqual(offered(PART_SUBJECT, []), [true, true])
    assert.deepEqual(offered(other, []), [true, false])
    assert.deepEqual(offered(other, [[other, sheet]]), [true, true])
    assert.deepEqual(offered(other, [[other, null]]), [false, false])
    assert.deepEqual(offered(PART_SUBJECT, [], '999'), [true, false])
  })

  test('a file for an added manufacturer part is wanted only with that part', () => {
    const noFile = choices({ files: new Map([[PART_SUBJECT, null]]) })
    assert.deepEqual(wanting(partSteps, 'manufacturer_datasheet', noFile), [])
    assert.deepEqual(wanting(partSteps, 'add_manufacturer_part', noFile), [LOT_A])
  })

  test('a lot wants a file for an added manufacturer part only if it chose that part too', () => {
    const of = (companies: Company[], successors = NONE) =>
      wanting(
        partSteps,
        'manufacturer_datasheet',
        choices({ companies: new Map(companies) }),
        successors,
      )
    const maker = { company: ACME, number: 'MPN-1' }
    // Both lots' Part has the file, but lot B never chose a manufacturer part.
    assert.deepEqual(of([chose(LOT_A, 'manufacturer', maker)]), [LOT_A])
    assert.deepEqual(of([chose(LOT_A, 'manufacturer', null)]), [])
    const half = id(111)
    const split = new Map([[LOT_A, [half]]])
    assert.deepEqual(of([chose(LOT_A, 'manufacturer', maker)], split), [half])
  })

  test('a datasheet for a manufacturer part InvenTree has is for the lots that chose one', () => {
    const of = (...companies: Company[]) =>
      wanting(
        held,
        'manufacturer_datasheet',
        choices({
          companies: new Map(companies),
          files: new Map([[PART_SUBJECT, chosenFile(PAGES.blobDigest, BOOK.blobDigest)]]),
        }),
      )
    const maker = { company: ACME, number: 'MPN-1' }
    assert.deepEqual(of(chose(LOT_A, 'manufacturer', maker)), [LOT_A])
    assert.deepEqual(of(chose(LOT_A, 'manufacturer', null)), [])
  })

  test('a lot moved to another Part leaves the file with the one it was for', () => {
    const second = id(406)
    const sheet = chosenFile(SHEET.blobDigest)
    const moved = (to: string | null | undefined, own: ChosenFile | null, planned = sheet) =>
      wanting(
        partSteps,
        'datasheet_fill',
        choices({
          subjects: new Map([[LOT_A, second]]),
          parts: new Map<string, string | null>(to === undefined ? [] : [[LOT_A, to]]),
          files: new Map<string, ChosenFile | null>([
            [PART_SUBJECT, planned],
            [second, own],
          ]),
        }),
      )
    for (const own of [null, chosenFile(OTHER_SHEET.blobDigest)]) {
      assert.include(moved('999', own) ?? [], LOT_A)
      assert.include(moved(null, own) ?? [], LOT_A)
      // The batch's other Part is this one in InvenTree, so its own choice counts.
      assert.notInclude(moved(EXISTING_PART, own) ?? [], LOT_A)
      assert.include(moved(undefined, own) ?? [], LOT_A)
    }
    // With no Part for now it may come back to either.
    assert.include(moved(undefined, sheet, chosenFile(OTHER_SHEET.blobDigest)) ?? [], LOT_A)
  })

  test('a file chosen for a lot and as its photo is wanted while either has it', () => {
    const digest = photo.blobDigest
    const of = (file: string | null, stock: (string | null)[]) =>
      wanting(
        newRecords,
        'stock_attachment',
        choices({
          files: new Map([[NEW_PART_LOT, file === null ? null : chosenFile(file)]]),
          images: new Map([[NEW_PART_LOT, { part: null, stock }]]),
        }),
      )
    assert.deepEqual(of(digest, [digest]), [NEW_PART_LOT])
    assert.deepEqual(of(null, [digest]), [NEW_PART_LOT])
    assert.deepEqual(of(digest, []), [NEW_PART_LOT])
    assert.deepEqual(of(null, []), [])
    // A crop that isn't made yet can be the same file.
    assert.deepEqual(of(null, [null]), [NEW_PART_LOT])
  })

  test('a new Part’s whole document is wanted with its pages and when chosen itself', () => {
    const [file] = newRecords.plan.partAttachments
    const wants = (version: typeof BOOK, comment: string | null, chosen: ChosenFile) => {
      const partAttachments = [{ ...file!, version, comment }]
      const planned = { ...newRecords, plan: { ...newRecords.plan, partAttachments } }
      const operationKey = partTransferKey(partAttachments[0]!)
      const effects = [
        {
          ...newRecords.plan.effects.find(({ kind }) => kind === 'part_attachment')!,
          operationKey,
        },
      ]
      const files = new Map([[NEW_PART, chosen]])
      const given = { ...planned, plan: { ...planned.plan, effects } } as Planned
      return Boolean(wantedBy(given, operationKey, choices({ files }), NONE)?.length)
    }
    const pages = chosenFile(PAGES.blobDigest, BOOK.blobDigest)
    const book = chosenFile(BOOK.blobDigest)
    assert.isTrue(wants(BOOK, FULL_DATASHEET_COMMENT, pages))
    assert.isTrue(wants(BOOK, FULL_DATASHEET_COMMENT, book))
    assert.isTrue(wants(BOOK, DATASHEET_COMMENT, pages))
    assert.isFalse(wants(PAGES, DATASHEET_COMMENT, book))
    // A file of no such kind goes alone, so its source isn't sent.
    assert.isFalse(wants(BOOK, null, pages))

    // A Part InvenTree has gets the pages alone, so no round sends the document once it is made.
    const sends = (version: typeof BOOK, comment: string) => {
      const partAttachments = [{ ...file!, version, comment }]
      const planned = { ...newRecords, plan: { ...newRecords.plan, partAttachments } } as Planned
      const made = new Map([[NEW_PART, EXISTING_PART]])
      const write = plannedWrite(
        { ...planned, made },
        { kind: 'part_attachment', operationKey: partTransferKey(partAttachments[0]!) },
      )!
      const given = choices({
        parts: new Map([[NEW_PART_LOT, EXISTING_PART]]),
        subjects: new Map([[NEW_PART_LOT, NEW_PART]]),
        files: new Map([[NEW_PART, pages]]),
      })
      return wouldSend(write, NEW_PART_LOT, given, made)
    }
    assert.isTrue(sends(PAGES, DATASHEET_COMMENT))
    assert.isFalse(sends(BOOK, FULL_DATASHEET_COMMENT))
  })

  test('a drafted company and the record it became are one company', () => {
    const made = new Map([[ACME.draft_id, '71']])
    const observed = { ...SUPPLIER, pk: '71' }
    const companies = new Map([
      chose(LOT_A, 'manufacturer', { company: ACME, number: 'MPN-1' }),
      chose(LOT_B, 'manufacturer', { company: observed, number: 'MPN-1' }),
    ])
    const drafted = twoLotPlan([NEW_MAKER])
    const recorded = twoLotPlan([manufacturerPartAddition({ company: { pk: '71' } })])
    for (const planned of [drafted, recorded]) {
      const lots = wanting({ ...planned, made }, 'add_manufacturer_part', choices({ companies }))
      assert.deepEqual(lots, [LOT_A, LOT_B])
    }
  })

  test('lots split and merged over and over are each followed once', () => {
    const successors = new Map<string, string[]>()
    let last = LOT_A
    for (let cycle = 0; cycle < 30; cycle += 1) {
      const [left, right, merged] = [1, 2, 3].map((n) => `${cycle}-${n}`) as [
        string,
        string,
        string,
      ]
      successors.set(last, [left, right])
      successors.set(left, [merged])
      successors.set(right, [merged])
      last = merged
    }
    assert.deepEqual(wanting(partSteps, 'parameter_change', choices(), successors), [last])
    assert.lengthOf(everyLotOf(partSteps, keyOf(partSteps, 'parameter_change'), successors), 92)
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
    const moved = new Map([...given.parts, [half, '145']])
    assert.deepEqual(after({ parts: moved }), [])
  })

  test('a lot split from one that wanted it wants nothing of this Part on another', () => {
    const [stays, moves] = [id(111), id(112)]
    const successors = new Map([[LOT_A, [stays, moves]]])
    const given = choices()
    const moved = choices({ parts: new Map([...given.parts, [moves, '145']]) })
    for (const kind of ['parameter_change', 'add_manufacturer_part'] as const) {
      assert.deepEqual(wanting(partSteps, kind, moved, successors), [stays], kind)
    }
  })

  test('a datasheet is wanted while the Part its lot is of in the batch has that file', () => {
    // Two of the batch's Parts are one in InvenTree, so their datasheet is one step.
    const second = id(406)
    const subjects = new Map([
      [LOT_A, PART_SUBJECT],
      [LOT_B, second],
    ])
    const after = (...files: [string, ChosenFile | null][]) =>
      wanting(partSteps, 'datasheet_fill', choices({ subjects, files: new Map(files) }))
    const sheet = chosenFile(SHEET.blobDigest)
    assert.deepEqual(after([PART_SUBJECT, null], [second, sheet]), [LOT_B])
    assert.deepEqual(after([PART_SUBJECT, sheet], [second, null]), [LOT_A])
    assert.deepEqual(after([PART_SUBJECT, null], [second, null]), [])
    // One that never chose a file goes by the Part the step was planned from.
    assert.deepEqual(after([PART_SUBJECT, sheet]), [LOT_A, LOT_B])
    assert.deepEqual(after([PART_SUBJECT, null]), [])
  })

  test('the batch’s supplier is wanted by every lot, whatever company part named it', () => {
    const supplierDraft = newRecords.plan.companies[0]!.draftId
    const planned = twoLotPlan([supplierPartAddition({ supplier: { draftId: supplierDraft } })], {
      companies: newRecords.plan.companies,
    })
    const cleared = new Map([chose(LOT_A, 'supplier', null)])
    assert.deepEqual(wanting(planned, 'add_supplier_part', choices({ companies: cleared })), [])
    assert.deepEqual(wanting(planned, 'create_company', choices({ companies: cleared })), [
      LOT_A,
      LOT_B,
    ])
  })

  test('a placeholder the app made up is for the lots on its order', () => {
    const unasked = choices({ companies: new Map() })
    const made = supplierPartAddition({ sku: placeholderSku('a'.repeat(64)) })
    assert.deepEqual(wanting(twoLotPlan([made]), 'add_supplier_part', unasked), [LOT_A, LOT_B])
    assert.isNull(wanting(twoLotPlan([supplierPartAddition()]), 'add_supplier_part', unasked))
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
