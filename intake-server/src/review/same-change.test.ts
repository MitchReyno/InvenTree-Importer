import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { logicalEffectKey, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { EXISTING_PART, id, supportedState } from '#test/support/effects-run-plan.ts'
import {
  manufacturerPartAddition,
  parameterChange,
  suppliedBy,
  supplierPartAddition,
} from '#test/support/existing-part-changes.ts'
import { cataloguePlan, DRAFTS } from '#test/support/catalogue-plan.ts'
import {
  BOOK,
  datasheetPlan,
  HELD_MAKER_PART,
  ON,
  PAGES,
  placed,
} from '#test/support/manufacturer-datasheets.ts'
import { orderLot, orderOf, orderPlan, placeholderPlan } from '#test/support/order-plan.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  imageOf,
  NEW_MAKER,
  OTHER_IMAGE,
  OTHER_SHEET,
  SHEET,
  sheetFill,
  twoLotPlan,
  valueFill,
} from '#test/support/two-lot-plans.ts'
import {
  madeBy,
  plannedWrite,
  plannedWrites,
  sameChange,
  type Planned,
  type StepKind,
} from './same-change.ts'

/** What a plan's first step of `kind` writes. */
function write(planned: Planned, kind: StepKind) {
  const step = planned.plan.effects.find((effect) => effect.kind === kind)!
  const written = plannedWrite(planned, step)
  assert.isNotNull(written, kind)
  return written!
}

/** The number of a record a plan's new Part names, which these plans all have. */
const pkOf = (reference: object) => ('pk' in reference ? String(reference.pk) : '')

const held = { ...ON.held, document: 'datasheet' as const }

/** A step, then others of the same Part that write something else or somewhere else. */
const PLANS: Partial<Record<StepKind, [Planned, ...Planned[]]>> = {
  parameter_change: [
    twoLotPlan([parameterChange({ value: '1%' })]),
    twoLotPlan([parameterChange({ value: '1 %' })]),
    twoLotPlan([parameterChange({ value: '1%', template: '203' })]),
    twoLotPlan([parameterChange({ value: '1%', part: '145' })], {
      operations: twoLotPlan().plan.operations.map((line) => ({ ...line, part: '145' })),
    }),
  ],
  parameter_fill: [
    twoLotPlan([], { gapsFills: [valueFill('5 V')] }),
    twoLotPlan([], { gapsFills: [valueFill('5V')] }),
  ],
  datasheet_fill: [
    twoLotPlan([], { gapsFills: [sheetFill()] }),
    twoLotPlan([], { gapsFills: [sheetFill(OTHER_SHEET)] }),
  ],
  part_image: [
    twoLotPlan([], { partImages: [imageOf()] }),
    twoLotPlan([], { partImages: [imageOf(OTHER_IMAGE)] }),
  ],
  add_manufacturer_part: [
    twoLotPlan([manufacturerPartAddition()]),
    twoLotPlan([manufacturerPartAddition({ mpn: 'MPN-2' })]),
    twoLotPlan([manufacturerPartAddition({ company: { pk: '73' } })]),
    twoLotPlan([NEW_MAKER]),
  ],
  add_supplier_part: [
    twoLotPlan([supplierPartAddition()]),
    twoLotPlan([supplierPartAddition({ sku: 'SKU-2' })]),
    twoLotPlan([supplierPartAddition({ supplier: '73' })]),
    twoLotPlan([supplierPartAddition({ manufacturerPart: { pk: '88' } })]),
    twoLotPlan([NEW_MAKER, suppliedBy(NEW_MAKER)]),
  ],
  manufacturer_datasheet: [
    twoLotPlan([], { manufacturerDatasheets: [{ ...held, version: SHEET }] }),
    twoLotPlan([], { manufacturerDatasheets: [{ ...held, version: OTHER_SHEET }] }),
    twoLotPlan([], {
      manufacturerDatasheets: [{ ...held, version: SHEET, manufacturerPart: { pk: '89' } }],
    }),
  ],
}

describe('same-change', () => {
  const confirmed = ({ operationKey }: { operationKey: string }, pk: string) =>
    supportedState({ operationKey, certainty: 'confirmed', remotePks: [pk] })

  test('a record made in a round between is the same one before and after it', () => {
    const { plan } = newRecordsPlan()
    const { subjectId } = plan.parts[0]!
    const create = plan.effects.find(({ kind }) => kind === 'create_part')!
    const between = { plan, states: [confirmed(create, '900')] }
    const later = structuredClone(plan)
    later.parts[0]!.prior = { pk: '900' } as never
    later.partAttachments[0]!.part = '900'
    const file = (from: EffectsPlan, made: Planned['made']) =>
      plannedWrite(
        { plan: from, states: [], made },
        {
          kind: 'part_attachment',
          operationKey: partTransferKey(from.partAttachments[0]!),
        },
      )!
    const made = madeBy([between], new Map())
    assert.strictEqual(made.get(subjectId), '900')
    assert.isTrue(sameChange(file(plan, made), file(later, made)))
    assert.isFalse(sameChange(file(plan, new Map([[subjectId, '901']])), file(later, made)))

    // A manufacturer part that round added is only a number in the next.
    const adds = twoLotPlan([manufacturerPartAddition()], {
      manufacturerDatasheets: [{ ...ON.added, document: 'datasheet', version: SHEET }],
    })
    const has = twoLotPlan([], { manufacturerDatasheets: [{ ...held, version: SHEET }] })
    const step = adds.plan.effects.find(({ kind }) => kind === 'add_manufacturer_part')!
    const pk = 'pk' in held.manufacturerPart ? held.manufacturerPart.pk : ''
    const added = madeBy([{ plan: adds.plan, states: [confirmed(step, pk)] }], new Map())
    const sheet = (planned: Planned) => write({ ...planned, made: added }, 'manufacturer_datasheet')
    assert.isTrue(sameChange(sheet(adds), sheet(has)))
    assert.isFalse(sameChange(write(adds, 'manufacturer_datasheet'), sheet(has)))
  })

  test('the manufacturer part made with a new Part is the one a later round finds there', () => {
    const states: Planned['states'] = []
    const { plan } = datasheetPlan('new')
    const steps = ['create_part', 'manufacturer'].map((kind) =>
      plan.effects.find((effect) => effect.kind === kind)!,
    )
    const between = [confirmed(steps[0]!, EXISTING_PART), confirmed(steps[1]!, HELD_MAKER_PART)]
    const made = madeBy([{ plan, states: between }], new Map())
    const sheet = (from: EffectsPlan, known: Planned['made']) =>
      write({ plan: from, states, made: known }, 'manufacturer_datasheet')
    const later = sheet(datasheetPlan('held').plan, made)
    assert.isTrue(sameChange(sheet(plan, made), later))
    assert.isFalse(sameChange(sheet(plan, new Map()), later))

    // Made with another number since, it isn't known to be the one this step was for.
    const renamed = structuredClone(plan)
    renamed.parts[0]!.spec.manufacturer!.mpn = 'MPN-2'
    assert.isFalse(sameChange(sheet(renamed, made), later))
  })

  test('a manufacturer part added once its Part was made is the one the Part was to have', () => {
    const { plan } = datasheetPlan('new')
    const create = plan.effects.find(({ kind }) => kind === 'create_part')!
    const { company, mpn } = plan.parts[0]!.spec.manufacturer!
    assert(!('draft_id' in company))
    const add = manufacturerPartAddition({ company: { pk: company.pk }, mpn })
    const manufacturerPart = { operationKey: existingPartChangeKey(add) }
    const later = twoLotPlan([add], {
      manufacturerDatasheets: placed('added').map((sheet) => ({ ...sheet, manufacturerPart })),
      evidence: [BOOK, PAGES],
    })
    const between = { plan, states: [confirmed(create, EXISTING_PART)] }
    const adding = later.plan.effects.find(({ kind }) => kind === 'add_manufacturer_part')!

    const isSame = (rounds: Pick<Planned, 'plan' | 'states'>[]) => {
      const made = madeBy(rounds, new Map())
      const [first, last] = [plan, later.plan].map((from) =>
        write({ plan: from, states: [], made }, 'manufacturer_datasheet'),
      )
      return sameChange(first!, last!)
    }

    assert.isFalse(isSame([]))
    assert.isTrue(isSame([between]))
    // Rounds are read lot by lot, so a later one can come first.
    const last = { plan: later.plan, states: [confirmed(adding, HELD_MAKER_PART)] }
    assert.isTrue(isSame([last, between]))
  })

  test('a new Part’s value for a template made since is the same value', () => {
    const { plan } = cataloguePlan()
    const later = structuredClone(plan)
    const { draftId } = DRAFTS.grade
    const index = later.parts[0]!.spec.parameters.findIndex(
      ({ template }) => 'draft_id' in template && template.draft_id === draftId,
    )
    later.parts[0]!.spec.parameters[index]!.template = { pk: '900' } as never
    const subject = later.parts[0]!.subjectId
    const value = (from: EffectsPlan, template: string, made: Planned['made']) =>
      plannedWrite(
        { plan: from, states: [], made },
        { kind: 'parameter', operationKey: logicalEffectKey(subject, 'parameter', template) },
      )!
    const made = new Map([[draftId, '900']])
    assert.isTrue(sameChange(value(plan, draftId, made), value(later, '900', made)))
    assert.isFalse(sameChange(value(plan, draftId, new Map()), value(later, '900', made)))
    const other = value(plan, DRAFTS.resistance.draftId, made)
    assert.isFalse(sameChange(value(plan, draftId, made), other))
  })

  test('a new Part’s step is the one a later round has for that Part once it is made', () => {
    const { plan } = newRecordsPlan()
    const made = new Map([[plan.parts[0]!.subjectId, EXISTING_PART]])
    const { template, value } = plan.parts[0]!.spec.parameters[0]!
    const first = (kind: StepKind) => write({ plan, states: [], made }, kind)
    const change = (text: string) =>
      write(
        twoLotPlan([parameterChange({ template: pkOf(template), value: text })]),
        'parameter_change',
      )
    assert.isTrue(sameChange(first('parameter'), change(value)))
    assert.isFalse(sameChange(first('parameter'), change('10 k')))
    const unmade = write({ plan, states: [], made: new Map() }, 'parameter')
    assert.isFalse(sameChange(unmade, change(value)))

    const { manufacturer, supplier } = plan.parts[0]!.spec
    const makerPk = pkOf(manufacturer!.company)
    const add = (mpn: string) => manufacturerPartAddition({ company: { pk: makerPk }, mpn })
    const maker = (mpn: string) => write(twoLotPlan([add(mpn)]), 'add_manufacturer_part')
    assert.isTrue(sameChange(first('manufacturer'), maker(manufacturer!.mpn)))
    assert.isFalse(sameChange(first('manufacturer'), maker('MPN-X')))

    // Of the manufacturer part the Part was to have, of none, and of another.
    const supplierPk = pkOf(supplier!.company)
    const supplied = (fields: object, before: ReturnType<typeof add>[] = []) =>
      write(
        twoLotPlan([
          ...before,
          supplierPartAddition({ supplier: supplierPk, sku: supplier!.sku, ...fields }),
        ]),
        'add_supplier_part',
      )
    const own = add(manufacturer!.mpn)
    const toOwn = { manufacturerPart: { operationKey: existingPartChangeKey(own) } }
    assert.isFalse(sameChange(first('supplier'), supplied({ manufacturerPart: null })))
    assert.isTrue(sameChange(first('supplier'), supplied(toOwn, [own])))
    assert.isFalse(sameChange(first('supplier'), supplied({ manufacturerPart: { pk: '999' } })))
    assert.isFalse(sameChange(first('supplier'), supplied({ ...toOwn, sku: 'SKU-X' }, [own])))

    // The same file fills the datasheet.
    const sent = newRecordsPlan().plan
    sent.partAttachments[0]!.version = SHEET
    const file = plannedWrite(
      { plan: sent, states: [], made },
      { kind: 'part_attachment', operationKey: partTransferKey(sent.partAttachments[0]!) },
    )!
    const filled = (version = SHEET) =>
      write(twoLotPlan([], { gapsFills: [sheetFill(version)] }), 'datasheet_fill')
    assert.isTrue(sameChange(file, filled()))
    assert.isTrue(sameChange(filled(), file))
    assert.isFalse(sameChange(file, filled(OTHER_SHEET)))
  })

  test('a made-up supplier part is the same one while its Part is new and once it is made', () => {
    const of = (on: 'new' | 'existing', made: Planned['made'] = new Map()) => {
      const { plan, operationKey } = placeholderPlan(on)
      const kind = on === 'new' ? 'supplier' : 'add_supplier_part'
      return plannedWrite({ plan, states: [], made }, { kind, operationKey })!
    }
    const made = new Map([[id(401), EXISTING_PART]])
    assert.isTrue(sameChange(of('new'), of('new')))
    assert.isTrue(sameChange(of('new', made), of('existing')))
    assert.isTrue(sameChange(of('existing'), of('existing')))
    assert.isFalse(sameChange(of('new'), of('existing')))
    // A number the supplier gave is another change.
    const real = twoLotPlan([supplierPartAddition()])
    assert.isFalse(sameChange(of('existing'), write(real, 'add_supplier_part')))
  })

  for (const [kind, [step, ...others]] of Object.entries(PLANS)) {
    test(`a ${kind} is the same change only when it writes the same thing to the same place`, () => {
      const one = write(step, kind as StepKind)
      assert.isTrue(sameChange(one, write(structuredClone(step), kind as StepKind)))
      for (const other of others) {
        assert.isFalse(sameChange(one, write(other, kind as StepKind)))
      }
    })
  }

  test('another upload of one file is the same file, except as the image of a Part', () => {
    const twice = (version: typeof SHEET, of: (version: typeof SHEET) => object) =>
      [version, { ...version, versionId: testId('f', 8), originalVersionId: testId('f', 8) }].map(
        (file) => twoLotPlan([], { ...of(file), evidence: [file] }),
      ) as [Planned, Planned]
    const fills = twice(SHEET, (version) => ({ gapsFills: [sheetFill(version)] }))
    const sheets = twice(SHEET, (version) => ({ manufacturerDatasheets: [{ ...held, version }] }))
    const images = twice(OTHER_IMAGE, (version) => ({ partImages: [imageOf(version)] }))
    const same = (kind: StepKind, [first, again]: [Planned, Planned]) =>
      sameChange(write(first, kind), write(again, kind))
    assert.isTrue(same('datasheet_fill', fills))
    assert.isTrue(same('manufacturer_datasheet', sheets))
    assert.isFalse(same('part_image', images))

    // A new Part's attachment, and a lot's, in a plan that has both.
    const { plan } = newRecordsPlan()
    const again = structuredClone(plan)
    again.partAttachments[0]!.version.versionId = testId('f', 8)
    again.attachments[0]!.versionId = testId('f', 8)
    const filed = (from: EffectsPlan) => {
      const planned = { plan: from, states: [], made: new Map() }
      return [
        plannedWrite(planned, {
          kind: 'part_attachment',
          operationKey: partTransferKey(from.partAttachments[0]!),
        })!,
        plannedWrite(planned, {
          kind: 'stock_attachment',
          operationKey: stockAttachmentKey(from.attachments[0]!.artifactKey),
        })!,
      ]
    }
    const second = filed(again)
    for (const [index, file] of filed(plan).entries()) {
      assert.isTrue(sameChange(file, second[index]!))
    }
  })

  test('filling a value and changing it to that are the same change', () => {
    const value = '4.7 kΩ'
    const fill = twoLotPlan([], { gapsFills: [{ ...valueFill(value), template: '201' } as never] })
    const change = twoLotPlan([parameterChange({ value })])
    assert.isTrue(sameChange(write(fill, 'parameter_fill'), write(change, 'parameter_change')))
  })

  test('a drafted company is the one InvenTree has, once its step made it', () => {
    const planned = twoLotPlan([NEW_MAKER])
    const create = planned.plan.effects.find(({ kind }) => kind === 'create_manufacturer')!
    const step = supportedState({
      operationKey: create.operationKey,
      certainty: 'confirmed',
      remotePks: ['71'],
    })
    const later = write(twoLotPlan([manufacturerPartAddition()]), 'add_manufacturer_part')
    assert.isFalse(sameChange(write(planned, 'add_manufacturer_part'), later))
    const known = write({ ...planned, states: [step] }, 'add_manufacturer_part')
    assert.isTrue(sameChange(known, later))
    assert.isTrue(sameChange(known, write(planned, 'add_manufacturer_part')))
    assert.deepEqual(known.on[1], { pk: '71', draft: DRAFTS.acme.draftId })
    // Another round may have been the one that made it.
    const made = new Map([[DRAFTS.acme.draftId, '71']])
    assert.isTrue(sameChange(write({ ...planned, made }, 'add_manufacturer_part'), later))
  })

  test('a lot’s own steps and a draft’s record are the same by their key alone', () => {
    const { plan, keys } = newRecordsPlan()
    const planned = { plan, states: [], made: new Map() }
    const byKey = (kind: StepKind, operationKey: string) =>
      plannedWrite(planned, { kind, operationKey })!
    const stock = byKey('create_stock', keys.stock)
    assert.isTrue(sameChange(stock, byKey('create_stock', keys.stock)))
    assert.isFalse(sameChange(stock, byKey('create_stock', keys.newStock)))
    const file = byKey('part_attachment', keys.file)
    assert.isTrue(plannedWrites(planned).some((item) => sameChange(file, item)))
    assert.strictEqual(plannedWrites(planned).length, plan.effects.length + plan.operations.length)
  })

  test('a lot’s line on another order is another change', () => {
    const line = (draftId?: string) => {
      const order = orderOf({ lots: [orderLot(2)], ...(draftId ? { draftId } : {}) })
      return write(
        { plan: orderPlan(order).plan, states: [], made: new Map() },
        'create_order_line',
      )
    }
    assert.isTrue(sameChange(line(), line()))
    assert.isFalse(sameChange(line(), line(testId('f', 9))))
  })

  test('a step its plan doesn’t hold is no change', () => {
    const planned = twoLotPlan()
    for (const kind of Object.keys(PLANS) as StepKind[]) {
      assert.isNull(plannedWrite(planned, { kind, operationKey: 'unknown' }))
    }
    for (const kind of ['part_attachment', 'stock_attachment'] as const) {
      assert.isNull(plannedWrite(planned, { kind, operationKey: 'unknown' }))
    }
  })
})
