import { describe, expect, it } from 'vitest'
import type { StepRecordDto, SupportedEffectResultDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import {
  BARCODE_KEY,
  LOT,
  NOT_MADE,
  PARAMETER_KEY,
  PART_KEY,
  catalogueRun,
  categoryDeleted,
  kept,
  madeBefore,
  refusal,
} from '#/components/changes/fixtures/catalogue-round'
import { partRun } from '#/components/changes/fixtures/existing-part-round'
import { goneEnding, neverSentLead, openLots, sentAgain, wayOn, wayOnNow } from './way-on'

type Results = Parameters<typeof catalogueRun>[0]
type Later = Partial<SupportedEffectResultDto>
type StepKind = SupportedEffectResultDto['kind']

const again: Later = { may_prepare_again: true }
const PART_501: StepRecordDto = { model: 'part', pk: '501' }
const taken: Later = { ...again, prepared_again: { round_number: '3', run_id: null } }

function wayFor(key: string, results: Results, later: Later = {}, roundOver = true) {
  const effects = catalogueRun(results).supported_effects!
  const effect = effects.find((item) => item.operation_key === key)!
  return wayOn({ ...effect, ...later }, effects, roundOver)
}

describe('the one way on for a step a round never made', () => {
  it('is the later round that took it up, before any other', () => {
    expect(wayFor(LOT, { ...madeBefore(LOT), [LOT]: refusal() }, taken)).toEqual({
      text: 'Prepared again in round 3.',
      round: { round_number: '3', run_id: null },
    })
  })

  it('is what stopped it, where a lot that needs it can be prepared again', () => {
    const refused = { ...madeBefore(LOT), [LOT]: refusal('purchase_price_currency') }
    expect(wayFor(LOT, refused, again)).toMatchObject({
      text: 'Correct it in Records, then prepare again.',
      place: 'Records',
    })
    expect(wayFor(LOT, { ...madeBefore(LOT), [LOT]: NOT_MADE }, again)?.text).toMatch(
      /^Prepare the lot again/,
    )
  })

  it('goes with what it needs, or looks at that when it was kept as found', () => {
    const together = 'Preparing again sends this too, once what it needs can be made.'
    const partRefused = { ...madeBefore(PART_KEY), [PART_KEY]: refusal('name') }
    for (const key of [LOT, PARAMETER_KEY, BARCODE_KEY]) {
      expect(wayFor(key, partRefused, again)?.text, key).toBe(together)
      expect(wayFor(key, categoryDeleted(), again)?.text, key).toBe(together)
    }
    // The Part names the deleted category, so another can be chosen for it.
    expect(wayFor(PART_KEY, categoryDeleted(), again)?.text).toMatch(/^Choose another in Records/)

    const partKept = { ...madeBefore(PART_KEY), [PART_KEY]: kept('640') }
    expect(wayFor(LOT, partKept, again)).toMatchObject({
      text: 'Choose another for the record it needs in Lots, then prepare again.',
      place: 'Lots',
      at: { kind: 'create_part' },
    })
  })

  it('is the other datasheet’s going, for the pages left alone for it and the document beside them', () => {
    const { supported_effects: effects = [] } = partRun(
      { pages: { conflict: 'datasheet_present' }, book: { not_sent_because: 'not_made' } },
      { files: true },
    )
    const files = effects.filter((effect) => effect.kind === 'manufacturer_datasheet')
    expect(files).toHaveLength(2)
    for (const file of files) {
      expect(wayOn({ ...file, ...again }, effects, true)?.text).toBe(
        'Preparing again sends this only once the other datasheet is gone from InvenTree.',
      )
    }
  })

  it('is its record in InvenTree once no round can send it, and its own round is over', () => {
    const refused = { ...madeBefore(PARAMETER_KEY), [PARAMETER_KEY]: refusal('data') }
    expect(wayFor(PARAMETER_KEY, refused, { goes_on: PART_501 })).toEqual({
      text: 'Add it to the Part in InvenTree instead.',
      on: PART_501,
    })
    // The round may still free the lot.
    expect(wayFor(PARAMETER_KEY, refused, { goes_on: PART_501 }, false)).toBeNull()
  })

  it('is nothing where what ruled it out is said already, or nobody is needed', () => {
    const refused = { ...madeBefore(PARAMETER_KEY), [PARAMETER_KEY]: refusal('data') }
    const on = { goes_on: PART_501 }
    expect(wayFor(PARAMETER_KEY, refused, { ...on, needs_nobody: true })).toBeNull()
    expect(wayFor(PARAMETER_KEY, refused, { ...on, target_deleted: true })).toBeNull()
    expect(wayFor(PARAMETER_KEY, refused, { ...on, conflict: 'part_missing' })).toBeNull()
  })

  it('is nothing for a step that was made, kept, or can still be sent', () => {
    expect(wayFor(PART_KEY, madeBefore(LOT))).toBeNull()
    expect(wayFor(PARAMETER_KEY, madeBefore(PARAMETER_KEY))).toBeNull()
    expect(wayFor(PART_KEY, { ...madeBefore(PART_KEY), [PART_KEY]: kept('640') })).toBeNull()
  })
})

describe('what was for a purchase order', () => {
  const order = { ...catalogueRun({}).supported_effects![0]!, dependencies: [], inputs: {} }
  const made = { ...order, kind: 'create_order' as const, certainty: 'confirmed' as const }
  const stopped = { ...order, certainty: 'none' as const, may_prepare_again: undefined }

  it('goes on a new order once the last was kept as found, or deleted', () => {
    const line = {
      ...stopped,
      kind: 'create_order_line' as const,
      dependencies: [made.operation_key],
      ...again,
    }
    const anew = {
      text: 'Turn the order off, then on in Capture to start a new one. Then prepare again.',
      place: 'Capture',
      at: { kind: 'create_order' },
    }
    const left = { ...made, certainty: 'none' as const, conflict: 'record_kept_as_found' as const }
    const kept = { ...line, not_sent_because: 'kept_as_found' as const }
    expect(wayOn(kept, [left, kept], true)).toMatchObject(anew)
    const gone = { ...left, conflict: 'own_record_missing' as const }
    const needs = { ...line, deleted_need: made.operation_key }
    expect(wayOn(needs, [gone, needs], true)).toMatchObject(anew)
  })
})

const ITEM: StepRecordDto = { model: 'stockitem', pk: '7101' }
const MAKER_PART: StepRecordDto = { model: 'manufacturerpart', pk: '8101' }
const ORDER: StepRecordDto = { model: 'purchaseorder', pk: '12' }

const ON_PART = 'Add it to the Part in InvenTree instead.'
const TO_ITEM = 'Add it to the stock item in InvenTree instead.'
const ON_ITEM = 'Set it on the stock item in InvenTree instead.'

/** The record each kind of step goes on, and what is said to do there; null for no advice. */
const KINDS: Record<StepKind, [StepRecordDto, string] | null> = {
  parameter: [PART_501, ON_PART],
  parameter_fill: [PART_501, ON_PART],
  parameter_change: [PART_501, 'Change it on the Part in InvenTree instead.'],
  manufacturer: [PART_501, ON_PART],
  supplier: [PART_501, ON_PART],
  add_manufacturer_part: [PART_501, ON_PART],
  add_supplier_part: [PART_501, ON_PART],
  part_attachment: [PART_501, ON_PART],
  part_image: [PART_501, ON_PART],
  datasheet_fill: [PART_501, ON_PART],
  manufacturer_datasheet: [MAKER_PART, 'Add it to the manufacturer part in InvenTree instead.'],
  link_stock_barcode: [ITEM, ON_ITEM],
  stock_tags: [ITEM, ON_ITEM],
  stock_note: [ITEM, TO_ITEM],
  stock_attachment: [ITEM, TO_ITEM],
  order_note: [ORDER, 'Add it to the purchase order in InvenTree instead.'],
  complete_order: [ORDER, 'Complete the order in InvenTree instead.'],
  // Each goes with its lots, which a round sends.
  create_order_line: null,
  issue_order: null,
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

describe('a step no round can send, by its kind', () => {
  const refused = {
    ...catalogueRun({}).supported_effects![0]!,
    ...refusal(),
    dependencies: [],
    may_prepare_again: undefined,
  }
  const kinds = Object.entries(KINDS) as [StepKind, [StepRecordDto, string] | null][]

  it.each(kinds)('%s is done on its record while that is there', (kind, expected) => {
    const step = { ...refused, kind }
    // The server hasn't got the record's number.
    expect(wayOn(step, [], true)).toBeNull()
    if (!expected) {
      expect(wayOn({ ...step, goes_on: ORDER }, [], true)).toBeNull()
      return
    }
    const [on, text] = expected
    expect(wayOn({ ...step, goes_on: on }, [], true)).toEqual({ text, on })

    const gone = { ...on, deleted: true as const }
    const way = wayOn({ ...step, goes_on: gone }, [], true)
    expect(way?.on).toEqual(gone)
    expect(way?.text).toMatch(
      new RegExp(`#${on.pk} was deleted in InvenTree, so it can’t be done there either\\.$`),
    )
  })

  it('leaves an order as it is, to be completed there', () => {
    const left = { ...refused, rejected: undefined, conflict: 'order_left_as_is' as const }
    const way = wayOn({ ...left, kind: 'complete_order', goes_on: ORDER }, [], true)
    expect(way?.text).toBe('Complete the order in InvenTree instead.')
  })

  it('is nothing once the operator has answered for it', () => {
    const step = { ...refused, kind: 'stock_note' as const, goes_on: ITEM }
    const said = { answer: 'done' as const, answered_at: '2026-12-01T10:00:00.000Z' }
    const run = { operations: [], supported_effects: [step] }
    const batch = { archived: false, lots: [] }
    expect(wayOnNow(step, run, batch, new Set(), true)).not.toBeNull()
    expect(wayOnNow({ ...step, hand_record: said }, run, batch, new Set(), true)).toBeNull()
  })

  it('says the same once its batch is archived', () => {
    const step = { ...refused, kind: 'stock_note' as const, goes_on: ITEM }
    const run = { operations: [], supported_effects: [step] }
    const batch = { archived: true, lots: [] }
    expect(wayOnNow(step, run, batch, new Set(), true)).toEqual({ text: TO_ITEM, on: ITEM })
    const gone = { ...step, goes_on: { ...ITEM, deleted: true as const } }
    expect(wayOnNow(gone, run, batch, new Set(), true)?.text).toBe(
      'Stock item #7101 was deleted in InvenTree, so it can’t be done there either.',
    )
  })
})

describe('the way on for the batch as it is now', () => {
  const [A, B, C] = [1, 2, 3].map((n) => testId('b', n))
  type Batch = { archived?: boolean; claimed?: readonly string[]; retired?: readonly string[] }
  const effect = {
    ...catalogueRun({ ...madeBefore(LOT), [LOT]: refusal() }).supported_effects!.find(
      (item) => item.operation_key === LOT,
    )!,
    ...again,
  }
  const run = {
    supported_effects: [effect],
  } as unknown as Parameters<typeof wayOnNow>[1]

  const now = (...args: Parameters<typeof wayFrom>) => wayFrom(...args)?.text

  const wayFrom = (
    wanted: readonly string[],
    out: readonly string[],
    facts: object = {},
    { archived = false, claimed = [], retired = [] }: Batch = {},
  ) =>
    wayOnNow(
      { ...effect, wanted_by: [...wanted], ...facts },
      run,
      {
        archived,
        lots: [A, B, C].map((id) => ({
          id,
          label: id,
          retired: retired.includes(id),
          ...(out.includes(id)
            ? { excluded: { reason: 'Damaged', at: '2026-12-27T00:00:00Z' } }
            : {}),
        })),
      } as unknown as Parameters<typeof wayOnNow>[2],
      new Set(claimed),
      true,
    )

  it('is to prepare again only while a lot it is for can be', () => {
    const open = 'Correct it in Records, then prepare again.'
    expect(now([A], [B])).toBe(open)
    expect(now([A], [A])).toMatch(/^The only lot that could still send it is excluded/)
    expect(now([A, B], [A])).toBe(open)
    // A lot of the Part that doesn't want it doesn't count.
    expect(now([A, B], [A, B])).toMatch(/^Every lot that could still send it is excluded/)
    // While the server can't say who wants it, no lot is named.
    expect(wayFrom([], [A])).toMatchObject({ text: open })
    expect(wayFrom([], [A])).not.toHaveProperty('lot')
    expect(now([A], [], {}, { archived: true })).toBeUndefined()
  })

  it('is to look in Records at a record kept as found, which may stop the next round or not', () => {
    const keep = (kind: string, out: string[] = [], batch: Batch = {}) =>
      wayFrom(
        [A, B],
        out,
        { ...kept('9101'), kind, rejected: undefined, may_prepare_again: undefined },
        batch,
      )

    for (const kind of [
      'parameter_fill',
      'parameter_change',
      'add_manufacturer_part',
      'add_supplier_part',
    ]) {
      expect(keep(kind), kind).toEqual({
        text: 'Preparing checks InvenTree again.',
        here: 'Preparing checks InvenTree again.',
        place: 'Records',
      })
    }
    // Preparing always stops on an upload that isn't there as it was sent.
    expect(keep('datasheet_fill')?.text).toBe(
      'Clear the PDF chosen for the Part in Lots, then prepare again.',
    )
    // Nothing stops on these: a new Part's own, or a stock item, stays with its claimed lot.
    expect(keep('parameter')).toBeNull()
    expect(keep('create_stock')).toBeNull()
    // Nor where no lot of the round can be prepared.
    expect(keep('parameter_fill', [], { claimed: [A, B] })).toBeNull()
    expect(keep('parameter_fill', [B], { claimed: [A] })).toBeNull()
    expect(keep('parameter_fill', [], { archived: true })).toBeNull()
  })

  it('leaves out a lot no round can take, when it asks which are excluded', () => {
    const one = /^The only lot that could still send it is excluded/
    expect(now([A, B], [B], {}, { claimed: [A] })).toMatch(one)
    expect(now([A, B], [B], {}, { retired: [A] })).toMatch(one)
    expect(now([A, B], [], {}, { claimed: [A] })).toMatch(/^Correct it in Records/)
    // Where the two reads differ for a moment, the server's fact stands.
    expect(now([A, B], [B], {}, { claimed: [A, B] })).toMatch(/^Correct it in Records/)
  })

  it('leads to the lot left out, where it is included again', () => {
    expect(wayFrom([A], [A])).toMatchObject({ place: 'Lots', lot: { id: A } })
    expect(wayFrom([A, B], [B], {}, { claimed: [A] })).toMatchObject({ lot: { id: B } })
    expect(wayFrom([A], [B])).not.toHaveProperty('lot')
  })

  it('counts more than one lot that could still send it', () => {
    const lots = [A, B, C].map((id) => ({
      id,
      ...(id === A ? {} : { excluded: { reason: 'Damaged', at: '2026-12-27T00:00:00Z' } }),
    }))
    const batch = { archived: false, lots } as unknown as Parameters<typeof wayOnNow>[2]
    const shared = { ...effect, wanted_by: [A, B, C] }
    expect(wayOnNow(shared, run, batch, new Set([A]), true)?.text).toMatch(
      /^Every lot that could still send it is excluded/,
    )
  })

  it('still names the later round that took it, whatever became of its lot', () => {
    expect(now([A], [A], taken, { archived: true })).toBe('Prepared again in round 3.')
  })
})

describe('the lots a step can still go with', () => {
  it('are those no round has, with one left out last', () => {
    const [A, B, C, D] = [1, 2, 3, 4].map((n) => testId('b', n))
    const excluded = { reason: 'Damaged', at: '2026-12-27T00:00:00Z' }
    const lots = [{ id: A }, { id: B, excluded }, { id: C, retired: true }, { id: D }]
    const batch = { archived: false, lots } as unknown as Parameters<typeof openLots>[1]
    const effect = {
      ...catalogueRun({}).supported_effects![0]!,
      wanted_by: lots.map(({ id }) => id),
    }

    const open = (...claimed: string[]) =>
      openLots(effect, batch, new Set(claimed)).map(({ id }) => id)

    expect(open()).toEqual([A, D, B])
    expect(open(A!)).toEqual([D, B])
    expect(open(A!, D!)).toEqual([B])
  })
})

describe('what a stopped step’s own words end with', () => {
  it('speaks for this round alone of a kind a later round sends again', () => {
    expect(goneEnding({ kind: 'parameter_change' })).toBe(' This round doesn’t send it again.')
    expect(goneEnding({ kind: 'add_supplier_part' })).toBe(' This round doesn’t send it again.')
    expect(goneEnding({ kind: 'supplier' })).toBe(' It isn’t sent again.')
    expect(goneEnding({ kind: 'part_attachment' })).toBe(' It isn’t sent again.')
    expect(goneEnding({ kind: 'stock_note' })).toBe(' It isn’t sent again.')
  })

  const effect = catalogueRun({}).supported_effects![0]

  it('says nothing comes only once the round is over and no lot can send it', () => {
    expect(sentAgain(effect, true)).toBe(' It isn’t sent again.')
    expect(sentAgain(effect, false)).toBe(' This round doesn’t send it again.')
    expect(neverSentLead(effect, true)).toBe('Not sent, and never will be')
    expect(neverSentLead(effect, false)).toBe('Not sent by this round')
  })

  it('leaves it out beside a later round', () => {
    for (const later of [again, taken]) {
      expect(sentAgain({ ...effect, ...later }, true)).toBe('')
      expect(neverSentLead({ ...effect, ...later }, true)).toBe('Not sent by this round')
    }
  })
})
