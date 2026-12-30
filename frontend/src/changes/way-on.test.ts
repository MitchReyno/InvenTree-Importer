import { describe, expect, it } from 'vitest'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import {
  BARCODE_KEY,
  LOT,
  NOT_MADE,
  PARAMETER_KEY,
  PART_KEY,
  RULED_OUT,
  catalogueRun,
  categoryDeleted,
  kept,
  madeBefore,
  refusal,
} from '#/components/changes/fixtures/catalogue-round'
import { partRun } from '#/components/changes/fixtures/existing-part-round'
import { goneEnding, neverSentLead, openLots, sentAgain, wayOn, wayOnNow } from './way-on'

type Results = Parameters<typeof catalogueRun>[0]
type Later = Pick<SupportedEffectResultDto, 'may_prepare_again' | 'prepared_again'>

const again: Later = { may_prepare_again: true }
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

  it('is InvenTree for a value whose lots are done, once its round is over', () => {
    const refused = { ...madeBefore(PARAMETER_KEY), [PARAMETER_KEY]: refusal('data') }
    expect(wayFor(PARAMETER_KEY, refused)?.text).toBe('Add it to the Part in InvenTree instead.')
    // The round may still free the lot.
    expect(wayFor(PARAMETER_KEY, refused, {}, false)).toBeNull()
  })

  it('is nothing where InvenTree has no record to put it on, or it is a record of its own', () => {
    const partRefused = { ...madeBefore(PART_KEY), [PART_KEY]: refusal('name') }
    expect(wayFor(PARAMETER_KEY, partRefused)).toBeNull()
    expect(wayFor(PART_KEY, partRefused)).toBeNull()
    expect(wayFor(BARCODE_KEY, { ...madeBefore(LOT), [LOT]: RULED_OUT })).toBeNull()
  })

  it('is InvenTree for a stock item’s notes, while it has the item', () => {
    const [step] = catalogueRun({}).supported_effects!
    const refused = { ...step!, kind: 'stock_note' as const, rejected: true as const }
    const note = { ...refused, may_prepare_again: undefined, prepared_again: undefined }
    expect(wayOn({ ...note, stock_item: '7101' }, [], true)?.text).toBe(
      'Add it to the stock item in InvenTree instead.',
    )
    expect(wayOn(note, [], true)).toBeNull()
    expect(wayOn({ ...note, stock_item: '7101', target_deleted: true }, [], true)).toBeNull()
  })

  it('is a change to the value for one the Part has, and is nothing once nobody is needed', () => {
    const refused = { ...madeBefore(PARAMETER_KEY), [PARAMETER_KEY]: refusal('data') }
    const effects = catalogueRun(refused).supported_effects!
    const value = effects.find((item) => item.operation_key === PARAMETER_KEY)!
    const change = { ...value, kind: 'parameter_change' as const, inputs: { part: '144' } }
    expect(wayOn(change, effects, true)).toEqual({
      text: 'Change it on the Part in InvenTree instead.',
      byHand: 'part',
    })
    expect(wayOn({ ...change, needs_nobody: true }, effects, true)).toBeNull()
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

  it('can be done there by hand, once InvenTree has the order', () => {
    const note = { ...stopped, kind: 'order_note' as const, rejected: true as const }
    expect(wayOn(note, [made, note], true)).toEqual({
      text: 'Add it to the purchase order in InvenTree instead.',
      byHand: 'order',
    })
    const complete = {
      ...stopped,
      kind: 'complete_order' as const,
      conflict: 'order_left_as_is' as const,
    }
    expect(wayOn(complete, [complete], true)).toEqual({
      text: 'Complete the order in InvenTree instead.',
      byHand: 'order',
    })
    expect(wayOn(note, [{ ...made, certainty: 'none' }, note], true)).toBeNull()
  })
})

describe('the way on for the batch as it is now', () => {
  const PART = testId('b', 9)
  const [A, B, C] = [1, 2, 3].map((n) => testId('b', n))
  type Batch = { archived?: boolean; claimed?: readonly string[]; retired?: readonly string[] }
  const effect = {
    ...catalogueRun({ ...madeBefore(LOT), [LOT]: refusal() }).supported_effects!.find(
      (item) => item.operation_key === LOT,
    )!,
    ...again,
  }
  const run = {
    operations: [A, B].map((lot_id) => ({ lot_id })),
    supported_effects: [effect],
  } as unknown as Parameters<typeof wayOnNow>[1]

  const now = (...args: Parameters<typeof wayFrom>) => wayFrom(...args)?.text

  const wayFrom = (
    subject: string,
    out: readonly string[],
    facts: object = {},
    { archived = false, claimed = [], retired = [] }: Batch = {},
  ) =>
    wayOnNow(
      { ...effect, part_subject_id: subject, ...facts },
      run,
      {
        archived,
        lots: [A, B, C].map((id) => ({
          id,
          label: id,
          part_subject_id: PART,
          retired: retired.includes(id),
          ...(out.includes(id)
            ? { excluded: { reason: 'Damaged', at: '2026-12-27T00:00:00Z' } }
            : {}),
        })),
      } as unknown as Parameters<typeof wayOnNow>[2],
      new Set(claimed),
      true,
    )

  it('is for the lots that confirm a change, which is then cleared where they show it', () => {
    const change = { ...effect, kind: 'parameter_change', wanted_by: [A] }
    // B shares the Part and is left out, but never asked for the value.
    expect(now(PART, [B], change, { claimed: [A] })).not.toMatch(/include/)
    const byHand = { ...change, may_prepare_again: undefined }
    expect(wayFrom(PART, [B], byHand, { claimed: [A] })).toMatchObject({
      text: expect.stringMatching(/ in InvenTree instead\. Then clear it in Records\.$/),
      clear: true,
    })
    const split = wayFrom(PART, [], byHand, { retired: [A] })
    expect(split?.text).toMatch(/ in InvenTree instead\.$/)
    expect(split).not.toHaveProperty('clear')
  })

  it('is to prepare again only while a lot it is for can be', () => {
    const open = 'Correct it in Records, then prepare again.'
    expect(now(A, [B])).toBe(open)
    expect(now(A, [A])).toMatch(/^Its lot is excluded/)
    expect(now(PART, [A])).toBe(open)
    // A lot of the Part that this round never had doesn't count.
    expect(now(PART, [A, B])).toMatch(/^Every lot it was for is excluded/)
    // A shared record goes with any lot of the round.
    expect(now(testId('b', 77), [A])).toBe(open)
    expect(now(A, [], {}, { archived: true })).toBeUndefined()
  })

  it('is to look in Records at a record kept as found, which may stop the next round or not', () => {
    const keep = (kind: string, out: string[] = [], batch: Batch = {}) =>
      wayFrom(
        PART,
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
    expect(now(PART, [B], {}, { claimed: [A] })).toMatch(one)
    expect(now(testId('b', 77), [B], {}, { claimed: [A] })).toMatch(one)
    expect(now(PART, [B], {}, { retired: [A] })).toMatch(one)
    expect(now(PART, [], {}, { claimed: [A] })).toMatch(/^Correct it in Records/)
    // Where the two reads differ for a moment, the server's fact stands.
    expect(now(PART, [B], {}, { claimed: [A, B] })).toMatch(/^Correct it in Records/)
  })

  it('leads to the lot left out, where it is included again', () => {
    expect(wayFrom(A, [A])).toMatchObject({ place: 'Lots', lot: { id: A } })
    expect(wayFrom(PART, [B], {}, { claimed: [A] })).toMatchObject({ lot: { id: B } })
    expect(wayFrom(A, [B])).not.toHaveProperty('lot')
  })

  it('counts more than one lot that could still send it', () => {
    const three = { ...run, operations: [A, B, C].map((lot_id) => ({ lot_id })) } as typeof run
    const lots = [A, B, C].map((id) => ({
      id,
      part_subject_id: PART,
      ...(id === A ? {} : { excluded: { reason: 'Damaged', at: '2026-12-27T00:00:00Z' } }),
    }))
    const batch = { archived: false, lots } as unknown as Parameters<typeof wayOnNow>[2]
    const shared = { ...effect, part_subject_id: PART }
    expect(wayOnNow(shared, three, batch, new Set([A]), true)?.text).toMatch(
      /^Every lot that could still send it is excluded/,
    )
  })

  it('still names the later round that took it, whatever became of its lot', () => {
    expect(now(A, [A], taken, { archived: true })).toBe('Prepared again in round 3.')
  })
})

describe('the lots a step can still go with', () => {
  it('are those no round has, with one left out last', () => {
    const [A, B, C, D] = [1, 2, 3, 4].map((n) => testId('b', n))
    const effect = { ...catalogueRun({}).supported_effects![0]!, part_subject_id: testId('b', 9) }
    const excluded = { reason: 'Damaged', at: '2026-12-27T00:00:00Z' }
    const lots = [{ id: A }, { id: B, excluded }, { id: C, retired: true }, { id: D }]
    const batch = { archived: false, lots } as unknown as Parameters<typeof openLots>[2]
    const run = { operations: lots.map(({ id }) => ({ lot_id: id })) } as unknown as Parameters<
      typeof openLots
    >[1]

    const open = (...claimed: string[]) =>
      openLots(effect, run, batch, new Set(claimed)).map(({ id }) => id)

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
