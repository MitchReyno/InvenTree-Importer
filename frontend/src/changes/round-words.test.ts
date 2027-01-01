import { describe, expect, it } from 'vitest'
import type { LotRoundDto } from '@invimport/contracts'
import { alreadyAdded, schemas } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import {
  onceNeeded,
  KINDS,
  REASONS,
  beforeAgain,
  canGoInByHand,
  lotRoundText,
  notAddedReason,
  placeOf,
  sentenceCase,
  whyNotMade,
  type KindTable,
  type ReasonTable,
  type StepReason,
} from './round-words'

const kinds = schemas.SupportedEffectKind.anyOf.map((item) => item.const)
const conflicts = schemas.SupportedEffectConflict.anyOf.map((item) => item.const)

describe('the word tables', () => {
  it('have a row for each kind and reason of the contract, without which they don’t compile', () => {
    expect(Object.keys(KINDS).sort()).toEqual([...kinds].sort())
    expect(Object.keys(REASONS).sort()).toEqual([...conflicts].sort())

    const { manufacturer_datasheet: _kind, ...fewerKinds } = KINDS
    const { datasheet_present: _reason, ...fewerReasons } = REASONS
    // @ts-expect-error a kind has no row
    const kindTable: KindTable = fewerKinds
    // @ts-expect-error a reason has no row
    const reasonTable: ReasonTable = fewerReasons
    const { stopsAgain: _fact, ...unanswered } = REASONS.create_not_made
    // @ts-expect-error a row doesn't say whether it stops the next round too
    const rowTable: ReasonTable = { ...REASONS, create_not_made: unanswered }
    expect([kindTable, reasonTable, rowTable]).toHaveLength(3)
  })

  it('give every kind a reason that reads as a clause, whatever stopped it', () => {
    for (const kind of kinds) {
      for (const conflict of conflicts) {
        const why = whyNotMade({ kind, conflict })
        expect(why, `${kind} ${conflict}`).not.toMatch(/undefined|null|\.$/)
        expect(beforeAgain({ kind, conflict })?.text ?? 'x', conflict).not.toMatch(/undefined/)
      }
    }
  })
})

describe('why a step made nothing', () => {
  it.each<[StepReason & { kind?: keyof typeof KINDS }, string]>([
    [
      { rejected: true, refused_fields: ['purchase_price_currency'] },
      'InvenTree refused its currency',
    ],
    [
      { rejected: true, refused_fields: ['name', 'parent'] },
      'InvenTree refused its name and parent category',
    ],
    [{ rejected: true }, 'InvenTree refused it without naming a field'],
    [
      { kind: 'create_part', rejected: true },
      'InvenTree refused it without naming a field, and may already have the same record',
    ],
    [{ kind: 'create_order_line', rejected: true }, 'InvenTree refused it without naming a field'],
    [
      { conflict: 'order_status_changed', existing_record: { pk: '12', value: 'Cancelled' } },
      'the order was “Cancelled” by then',
    ],
    [{ conflict: 'order_status_changed' }, 'the order had moved on by then'],
    [{ conflict: 'create_not_made' }, 'you said nothing was made'],
    [
      { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
      'stock item #60 may be this lot’s already',
    ],
    [
      { conflict: 'attribution_key_taken', key_owner: '60' },
      'stock item #60 already has its intake barcode',
    ],
    [{ conflict: 'attribution_key_taken' }, 'another stock item already has its intake barcode'],
    [{ kind: 'datasheet_fill', conflict: 'datasheet_present' }, 'the Part already had a datasheet'],
    [
      { kind: 'manufacturer_datasheet', conflict: 'datasheet_present' },
      'the manufacturer part already had a datasheet',
    ],
    [
      { conflict: 'supplier_part_present', existing_record: { pk: '8', value: 'TPS5430DDA' } },
      'the Part already had TPS5430DDA from this company',
    ],
    [
      {
        kind: 'add_supplier_part',
        conflict: 'supplier_part_present',
        existing_record: { pk: '8', value: 'NO-SKU-1A2B3C4D' },
      },
      'the Part already had NO-SKU-1A2B3C4D (Placeholder) from this company',
    ],
    [
      { conflict: 'manufacturer_part_present', existing_record: { pk: '8', value: null } },
      'the Part already had one from this company',
    ],
    [
      { conflict: 'existing_value_changed', existing_record: { pk: '9', value: '10%' } },
      'InvenTree had 10% by then',
    ],
    [
      { conflict: 'existing_value_changed', existing_record: { pk: '9', value: '' } },
      'InvenTree had no value by then',
    ],
    [{ conflict: 'existing_value_changed' }, 'the value had changed by then'],
    [
      { kind: 'add_supplier_part', conflict: 'company_role_missing' },
      'the company was no longer a supplier',
    ],
    [
      { kind: 'add_manufacturer_part', conflict: 'company_role_missing' },
      'the company was no longer a manufacturer',
    ],
    [{ target_deleted: true }, 'a record it needs was deleted in InvenTree'],
    [
      { ruled_out_by: { kind: 'create_part', rejected: true, refused_fields: ['name'] } },
      'its Part wasn’t made: InvenTree refused its name',
    ],
    [
      { ruled_out_by: { kind: 'create_category', conflict: 'record_kept_as_found' } },
      'its category wasn’t made: you kept what InvenTree had',
    ],
    // The Part was itself never sent, for something the round doesn't name.
    [{ ruled_out_by: { kind: 'create_part' } }, 'its Part wasn’t made'],
    [{}, 'it wasn’t sent'],
  ])('%o', ({ kind = 'create_stock', ...reason }, words) => {
    expect(whyNotMade({ ...reason, kind })).toBe(words)
  })
})

describe('what to do before preparing again', () => {
  it.each<[StepReason & { kind: keyof typeof KINDS }, string | null, string?]>([
    [
      { kind: 'create_stock', rejected: true },
      'Correct it in Records, then prepare again.',
      'Records',
    ],
    [
      { kind: 'create_company', rejected: true },
      'Correct it in Capture, then prepare again.',
      'Capture',
    ],
    [
      { kind: 'create_stock', target_deleted: true },
      'Choose another in Lots, then prepare again.',
      'Lots',
    ],
    [
      { kind: 'create_location', target_deleted: true },
      'Choose another in Capture, then prepare again.',
      'Capture',
    ],
    [
      { kind: 'manufacturer_datasheet', conflict: 'datasheet_present' },
      'Preparing again sends this only once the other datasheet is gone from InvenTree.',
    ],
    [
      { kind: 'datasheet_fill', conflict: 'datasheet_present' },
      'If it is still there, clear the PDF chosen for the Part in Lots. Then prepare again.',
      'Lots',
    ],
    [
      // Records has no value to confirm another over.
      {
        kind: 'parameter_change',
        conflict: 'existing_value_changed',
        existing_record: { pk: '9', value: ' ' },
      },
      'Clear it in Records, then prepare again.',
      'Records',
    ],
    [
      { kind: 'parameter_change', conflict: 'existing_value_changed' },
      'Confirm it again or clear it in Records, then prepare again.',
      'Records',
    ],
    // Records can't confirm a change over a parameter that is gone.
    [
      { kind: 'parameter_change', conflict: 'parameter_missing' },
      'Clear it in Records, then prepare again.',
      'Records',
    ],
    [
      { kind: 'parameter_fill', conflict: 'parameter_missing' },
      'Preparing checks InvenTree again.',
    ],
    [
      { kind: 'parameter_fill', conflict: 'parameter_present' },
      'Clear it in Records, then prepare again.',
      'Records',
    ],
    [
      { kind: 'part_image', conflict: 'image_present' },
      'Preparing again leaves the Part’s image as it is.',
    ],
    [
      { kind: 'part_image', rejected: true },
      'Correct it in Processing › Images, then prepare again.',
      'Processing › Images',
    ],
    [
      { kind: 'parameter_change', conflict: 'part_locked' },
      'Unlock the Part in InvenTree, then prepare again.',
    ],
    [
      { kind: 'create_part', conflict: 'create_not_made' },
      'Prepare the lot again to send it in a new round.',
    ],
    [{ kind: 'stock_tags', conflict: 'link_item_missing' }, null],
    [{ kind: 'create_stock' }, null],
  ])('%o', (step, text, place) => {
    const advice = beforeAgain(step)
    expect(advice?.text ?? null).toBe(text)
    expect(advice?.place).toBe(place)
  })

  it('InvenTree can take by hand what it doesn’t have already', () => {
    expect(canGoInByHand({ rejected: true })).toBe(true)
    expect(canGoInByHand({ conflict: 'create_not_made' })).toBe(true)
    expect(canGoInByHand({ conflict: 'image_present' })).toBe(false)
    expect(canGoInByHand({ conflict: 'own_record_missing' })).toBe(false)
  })
})

describe('the page a stopped step is changed on', () => {
  const stock = (...fields: string[]) =>
    placeOf({ kind: 'create_stock', rejected: true, refused_fields: fields })

  it('of a stock item is Lots for what a lot itself has, and Records for its details', () => {
    expect(['quantity', 'location', 'part'].map((field) => stock(field))).toEqual(
      Array(3).fill('Lots'),
    )
    const details = ['batch', 'packaging', 'status', 'notes', 'purchase_price_currency']
    expect(details.map((field) => stock(field))).toEqual(Array(5).fill('Records'))
    expect(stock('quantity', 'purchase_price')).toBe('Records')
    expect(stock()).toBe('Records')
  })

  it('of one whose Part is gone is where that Part is chosen', () => {
    const gone = (kind: keyof typeof KINDS) => placeOf({ kind, target_deleted: true })

    expect(gone('part_image')).toBe('Lots')
    expect(gone('datasheet_fill')).toBe('Lots')
    expect(gone('create_location')).toBe('Capture')
  })

  it('of one that names a record beside its Part says what to do for either', () => {
    const gone = (kind: keyof typeof KINDS) => beforeAgain({ kind, target_deleted: true })

    for (const kind of [
      'parameter_fill',
      'parameter_change',
      'add_manufacturer_part',
      'add_supplier_part',
    ] as const) {
      expect(gone(kind), kind).toMatchObject({
        text: 'If the Part was deleted, choose another in Lots and set this again for it. If not, clear this in Records. Then prepare again.',
        place: 'Records',
      })
    }
    expect(gone('manufacturer_datasheet')).toMatchObject({
      text: 'If the Part was deleted, choose another in Lots and set this again for it. If not, check its manufacturer part in Records. Then prepare again.',
      place: 'Records',
    })
    expect(onceNeeded({ kind: 'add_manufacturer_part', target_deleted: true })).toMatchObject({
      text: 'If the Part was deleted, choose another in Lots and set this again for it. If not, clear its manufacturer part in Records. Then prepare again.',
      place: 'Records',
    })
    for (const kind of Object.keys(KINDS) as (keyof typeof KINDS)[]) {
      expect(onceNeeded({ kind, target_deleted: true }).text, kind).not.toMatch(/clear this/)
    }
    expect(gone('datasheet_fill')?.text).toBe(
      'Choose another Part in Lots and set this again for it, then prepare again.',
    )
    expect(gone('part_image')?.text).toBe('Choose another in Lots, then prepare again.')
  })
})

describe('what became of a lot in its last round', () => {
  const round = (facts: Partial<LotRoundDto>): LotRoundDto => ({
    round_number: '2',
    run_id: testId('e', 2),
    outcome: 'not_made',
    live: false,
    ...facts,
  })

  const live = { live: true }

  it.each<[Partial<LotRoundDto>, string]>([
    [
      { ...live, outcome: 'made', stock_item: '60' },
      'Round 2 added this lot to InvenTree as stock item #60.',
    ],
    // A round from before effects plans names no item here.
    [{ ...live, outcome: 'made' }, 'Round 2 added this lot to InvenTree.'],
    [
      { ...live, outcome: 'gone', stock_item: '60' },
      'Round 2 sent this lot to InvenTree, and its stock item has been deleted there since. It isn’t added again.',
    ],
    [
      { ...live, outcome: 'gone', conflict: 'order_line_received' },
      'Round 2 sent this lot and got no answer, and then something was already received on its order line. Its stock may be in InvenTree already. It isn’t added again.',
    ],
    [
      { ...live, outcome: 'kept', stock_item: '60' },
      'You kept stock item #60 for this lot in round 2.',
    ],
    [
      { ...live, outcome: 'unknown' },
      'It isn’t known yet whether round 2 added this lot. That round shows what can settle it.',
    ],
    [{ ...live, outcome: 'waiting' }, 'Round 2 has this lot and can still add it.'],
    [
      { ...live, rejected: true },
      'Round 2 didn’t add this lot, but isn’t finished. Once it is, the lot can be prepared again.',
    ],
    [
      { rejected: true, refused_fields: ['purchase_price_currency'] },
      'Round 2 didn’t add this lot: InvenTree refused its currency. Correct it in Records, then prepare again.',
    ],
    [
      { rejected: true, refused_fields: ['quantity'] },
      'Round 2 didn’t add this lot: InvenTree refused its quantity. Correct it in Lots, then prepare again.',
    ],
    [
      { ruled_out_by: { kind: 'create_company', rejected: true } },
      'Round 2 didn’t add this lot: its supplier wasn’t made: InvenTree refused it without naming a field, and may already have the same record. Correct it in Capture, then prepare again.',
    ],
    [
      { ruled_out_by: { kind: 'create_location', target_deleted: true }, target_deleted: true },
      'Round 2 didn’t add this lot: its location wasn’t made: a record it needs was deleted in InvenTree. Choose another in Capture, then prepare again.',
    ],
    [
      { ruled_out_by: { kind: 'create_category', target_deleted: true }, target_deleted: true },
      'Round 2 didn’t add this lot: its category wasn’t made: a record it needs was deleted in InvenTree. Choose another in Records, then prepare again.',
    ],
    [
      { ruled_out_by: { kind: 'create_part', conflict: 'record_kept_as_found' } },
      'Round 2 didn’t add this lot: its Part wasn’t made: you kept what InvenTree had. Choose another for the record it needs in Lots, then prepare again.',
    ],
    // Nothing of the lot needs correcting.
    [
      { conflict: 'create_not_made' },
      'Round 2 didn’t add this lot: you said nothing was made. Correct it if you need to, then prepare again.',
    ],
    [
      { conflict: 'earlier_stock_found', existing_record: { pk: '60', value: null } },
      'Round 2 didn’t add this lot: stock item #60 may be this lot’s already. If it is this lot’s, exclude the lot. If it isn’t, add the lot again as a new one.',
    ],
  ])('%o', (facts, text) => {
    expect(lotRoundText(round(facts))).toBe(text)
  })

  it('says what to do first for whatever would stop its next round the same way', () => {
    for (const conflict of conflicts.filter((reason) => REASONS[reason].stopsAgain)) {
      const first = beforeAgain({ kind: 'create_stock', conflict })!.text
      const facts = [
        round({ conflict }),
        // The same where another step of the round ruled the lot out.
        round({ ruled_out_by: { kind: 'create_stock', conflict } }),
      ]
      for (const each of facts) {
        for (const text of [lotRoundText(each), notAddedReason(each)]) {
          expect(text.endsWith(first), conflict).toBe(true)
        }
      }
    }
  })

  it('is added only when InvenTree has, or had, its item', () => {
    const outcomes = ['made', 'gone', 'kept', 'unknown', 'waiting', 'not_made'] as const
    expect(outcomes.filter((outcome) => alreadyAdded(round({ outcome })))).toEqual([
      'made',
      'gone',
      'kept',
    ])
  })
})

it('a clause starts a sentence with a capital', () => {
  expect(sentenceCase('you said nothing was made')).toBe('You said nothing was made')
})
