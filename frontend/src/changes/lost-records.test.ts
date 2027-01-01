import { describe, expect, it } from 'vitest'
import type { ManualRunDto, SupportedEffectResultDto } from '@invimport/contracts'
import {
  KEYS,
  LOT,
  PARAMETER_KEY,
  PART_KEY,
  MANUFACTURER_PART_KEY,
  SUPPLIER_PART_KEY,
  catalogueBatch,
  catalogueRun,
  madeBefore,
} from '#/components/changes/fixtures/catalogue-round'
import { lostRecord, typedRecord } from './lost-records'

const made = catalogueRun({ ...madeBefore(PARAMETER_KEY) })

const lostFor = (effect: SupportedEffectResultDto, run: ManualRunDto = made) =>
  lostRecord(effect, run, catalogueBatch, run.supported_effects!)

const lost = (key: string) =>
  lostFor(made.supported_effects!.find((effect) => effect.operation_key === key)!)

/** The fixture's Part value, as another kind of effect on that Part. */
const onPart = (changes: Partial<SupportedEffectResultDto>) => ({
  ...made.supported_effects!.find((effect) => effect.operation_key === PARAMETER_KEY)!,
  ...changes,
})

describe('what to look for in InvenTree', () => {
  it('names each kind of record by what was sent', () => {
    expect(lost(KEYS.memory)!.look).toBe('the category “Memory”')
    expect(lost(KEYS.gradeLink)!.look).toBe('the template link “Grade in EPROM”')
    expect(lost(KEYS.maker)!.look).toBe('the company “SEEQ”')
    expect(lost(PART_KEY)!.look).toBe('the Part “27C256 EPROM”')
    expect(lost(PARAMETER_KEY)!.look).toBe(
      'the parameter “Access time” with the value “150 ns” on Part “27C256 EPROM” (#611)',
    )
    expect(lost(MANUFACTURER_PART_KEY)!.look).toBe(
      'the manufacturer part “DQ27C256-15” of Part “27C256 EPROM” (#611)',
    )
    expect(lost(SUPPLIER_PART_KEY)!.look).toBe(
      'the supplier part “DS-27C256” of Part “27C256 EPROM” (#611)',
    )
    expect(lost(LOT)!.look).toBe('a stock item of 27C256 EPROM in Drawer 43, quantity 12')
  })

  it('says where InvenTree may put stock its lot gives no location', () => {
    const stock = made.supported_effects!.find((effect) => effect.operation_key === LOT)!
    const operations = made.operations.map((line) => ({
      ...line,
      location_label: 'No location',
      unplaced: { location_pk: null },
    }))
    expect(lostFor(stock, { ...made, operations })!.look).toBe(
      'a stock item of 27C256 EPROM in the Part’s default location, or with none, quantity 12',
    )
  })

  it('names an uploaded file by the start of its name and what it is on', () => {
    const upload = { artifact_key: 'a1' }
    expect(lostFor(onPart({ kind: 'part_attachment', inputs: upload }))!.look).toBe(
      'a file whose name starts with “bench-a1” on Part “27C256 EPROM” (#611)',
    )
    expect(
      lostFor(
        onPart({ kind: 'datasheet_fill', part_subject_id: LOT, inputs: { ...upload, part: '9' } }),
      )!.look,
    ).toBe('a file whose name starts with “bench-a1” on Part #9')
    const photo = onPart({ kind: 'stock_attachment', inputs: { artifact: 'a1' } })
    expect(lostFor({ ...photo, stock_item: '7101' })).toEqual({
      noun: 'attachment',
      look: 'a file whose name starts with “bench-a1” on stock item #7101',
      listPath: 'api/attachment/?model_type=stockitem&model_id=7101',
    })
  })

  it('names a stock note by its title and item, with InvenTree’s list of that item’s notes', () => {
    const note = onPart({ kind: 'stock_note', inputs: { title: 'Import notes' } })
    expect(lostFor({ ...note, stock_item: '7101' })).toEqual({
      noun: 'note',
      look: 'the note “Import notes” on stock item #7101',
      listPath: 'api/note/?model_type=stockitem&model_id=7101',
    })
  })

  it('names an order, its line and its note by what each was sent with', () => {
    const order = onPart({
      operation_key: 'o1',
      kind: 'create_order',
      inputs: { supplier: '72', supplier_reference: 'SO-1', description: 'Two bags' },
    })
    expect(lostFor(order)).toEqual({
      noun: 'purchase order',
      look: 'a purchase order with the supplier’s number “SO-1” described as “Two bags”',
      listPath: null,
    })
    const line = onPart({
      kind: 'create_order_line',
      inputs: { order_operation_key: 'o1', part: '5001', quantity: '10' },
    })
    expect(lostFor(line)).toMatchObject({
      look: 'a line of 10 on the purchase order',
      listPath: null,
    })
    const settled = {
      ...made,
      supported_effects: [{ ...order, certainty: 'confirmed' as const, remote_pks: ['12'] }],
    }
    expect(lostFor(line, settled)).toMatchObject({
      look: 'a line of 10 on purchase order #12',
      listPath: 'api/order/po-line/?order=12',
    })
    const note = onPart({ kind: 'order_note', inputs: { order: '12', title: 'Order notes' } })
    expect(lostFor(note)).toMatchObject({
      look: 'the note “Order notes” on purchase order #12',
      listPath: 'api/note/?model_type=purchaseorder&model_id=12',
    })
  })

  it('names a manufacturer part’s file by its own step, on that part', () => {
    const file = (inputs: SupportedEffectResultDto['inputs'], run = made) =>
      lostFor(onPart({ operation_key: 'k1', kind: 'manufacturer_datasheet', inputs }), run)

    const look = 'a file whose name starts with “bench-k1” on the manufacturer part'

    expect(file({ manufacturer_part: '88' })).toEqual({
      noun: 'attachment',
      look: `${look} #88`,
      listPath: 'api/attachment/?model_type=manufacturerpart&model_id=88',
    })
    const added = { manufacturer_part_operation_key: MANUFACTURER_PART_KEY }
    const run = catalogueRun({
      ...madeBefore(PARAMETER_KEY),
      [MANUFACTURER_PART_KEY]: { certainty: 'confirmed', remote_pks: ['8101'] },
    })
    expect(file(added, run)!.look).toBe(`${look} “DQ27C256-15 · SEEQ” #8101`)
    expect(file(added)).toMatchObject({ look: `${look} “DQ27C256-15 · SEEQ”`, listPath: null })
  })

  it('says a Part it can’t name or number is the one it is for', () => {
    const unknown = onPart({
      kind: 'manufacturer',
      part_subject_id: LOT,
      inputs: { MPN: 'RC0603' },
    })
    expect(lostFor(unknown)!.look).toBe('the manufacturer part “RC0603” of the Part it is for')
  })

  it('links InvenTree’s own list for a record whose page shows no ID', () => {
    expect(lost(KEYS.accessTime)!.listPath).toBe('api/parameter/template/?search=Access%20time')
    expect(lost(KEYS.gradeLink)!.listPath).toBe('api/part/category/parameters/?category=602')
    expect(lost(PARAMETER_KEY)!.listPath).toBe('api/parameter/?model_type=part&model_id=611')
    expect(lost(PART_KEY)!.listPath).toBeNull()
  })

  it('has nothing to look for when the write names the record it changes', () => {
    expect(lostFor(onPart({ kind: 'part_image' }))).toBeNull()
  })
})

const INVENTREE = 'https://inventree.example.test/'

describe('the record the operator types', () => {
  it.each([
    ['42', 'create_part', '42'],
    [' #42 ', 'parameter', '42'],
    [`${INVENTREE}web/part/42/details`, 'create_part', '42'],
    [`${INVENTREE}web/part/category/42`, 'create_category', '42'],
    [`${INVENTREE}web/stock/item/42/`, 'create_stock', '42'],
    [`${INVENTREE}web/stock/location/42/`, 'create_location', '42'],
    [`${INVENTREE}web/purchasing/manufacturer/42`, 'create_manufacturer', '42'],
    [`${INVENTREE}web/purchasing/supplier-part/42`, 'supplier', '42'],
    [`${INVENTREE}web/purchasing/purchase-order/42/detail`, 'create_order', '42'],
    [`${INVENTREE}api/order/po-line/42/`, 'create_order_line', '42'],
    [`${INVENTREE}api/attachment/42/`, 'stock_attachment', '42'],
    [`${INVENTREE}api/note/42/`, 'stock_note', '42'],
  ] as const)('reads %s for %s', (typed, kind, pk) => {
    expect(typedRecord(typed, kind, INVENTREE)).toEqual({ pk })
  })

  it.each([
    ['0', 'create_part', 'Enter the ID, such as 42, or the record’s link.'],
    ['Memory', 'create_category', 'Enter the ID, such as 42, or the record’s link.'],
    [
      `${INVENTREE}web/part/42/`,
      'create_stock',
      'That link isn’t to a stock item. Enter the ID instead.',
    ],
    [
      `${INVENTREE}web/part/category/42/`,
      'create_part',
      'That link isn’t to a Part. Enter the ID instead.',
    ],
    [
      'https://other.example.test/web/part/42/',
      'create_part',
      'That link is to another address than this InvenTree. Enter the ID instead.',
    ],
  ] as const)('refuses %s for %s', (typed, kind, error) => {
    expect(typedRecord(typed, kind, INVENTREE)).toEqual({ error })
  })
})
