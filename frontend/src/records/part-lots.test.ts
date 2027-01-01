import { describe, expect, it } from 'vitest'
import {
  LOT_1,
  LOT_2,
  confirmedTolerance,
  partRecord,
  searchedAgain,
  tolerance,
} from '#/test/existing-part'
import {
  awayNotice,
  hasChanges,
  isUndecided,
  partLotKey,
  partLots,
  waitsFor,
  type PartLot,
} from './part-lots'

const decided = (part_pk: string, name: string, lots = [LOT_1, LOT_2]) =>
  partRecord([], {
    mapped: { model: 'part', pk: part_pk },
    match_target: { decision: 'add_stock', part_pk, name, lot_ids: lots },
  })

const [first, second] = partLots(decided('144', 'RES-0144'))
const names = new Map([
  [LOT_1, 'Lot 1'],
  [LOT_2, 'Lot 2'],
])

const nameOf = (lot: string) => names.get(lot)!

describe('the lots of a Part’s record', () => {
  it('are those Match decided for, each with its own changes', () => {
    const record = partRecord([tolerance(), confirmedTolerance('5%', { lot_id: LOT_2 })])
    const [lot, ...others] = partLots(record)
    expect(others).toEqual([])
    expect(lot.changes).toEqual([tolerance()])
    expect(lot.unapplied).toBe(false)
    expect(partLots(searchedAgain())).toEqual([])
  })

  it('differ by Part, so a draft for one is never another’s', () => {
    const [other] = partLots(decided('200', 'RES-0200'))
    expect(partLotKey(other)).not.toBe(partLotKey(first))
  })
})

describe('a lot Records no longer decides for', () => {
  it('only lacks its decision while the record still has it and its Part', () => {
    expect(isUndecided(first, searchedAgain())).toBe(true)
    expect(isUndecided(first, decided('200', 'RES-0200'))).toBe(false)
    expect(isUndecided(second, { ...searchedAgain(), lot_ids: [LOT_1] })).toBe(false)
  })

  it('is worth a word when something was unsaved or confirmed', () => {
    const [proposed] = partLots(partRecord([tolerance()]))
    const [confirmed] = partLots(partRecord([confirmedTolerance()]))
    expect(hasChanges(proposed, false)).toBe(false)
    expect(hasChanges(proposed, true)).toBe(true)
    expect(hasChanges(confirmed, false)).toBe(true)
  })
})

/** Lot 1, Lot 2 or both, as last decided for RES-0144, with a confirmed change where asked. */
const kept = (lots: string[], confirmed: string[]) =>
  partLots(
    partRecord(
      confirmed.map((lot) => confirmedTolerance('5%', { lot_id: lot })),
      {
        match_target: { decision: 'add_stock', part_pk: '144', name: 'RES-0144', lot_ids: lots },
      },
    ),
  )

const left = (record = partRecord()) => ({ ...record, lot_ids: [LOT_1] })

const NO_DECISION = 'Records has no Match decision to use RES-0144 for'
const NOTHING = 'now, so nothing can be confirmed there.'
const CANNOT =
  'are kept below and can’t be confirmed now. Discard them once you no longer need them.'

describe('what is said of lots Records no longer decides for', () => {
  const one = searchedAgain()

  it.each<
    [string, { record: object; lots: string[]; confirmed?: string[]; unsaved?: string[] }, string]
  >([
    // The record still has the lot and its Part, and Match hasn't decided.
    [
      'undecided, with nothing done',
      { record: left(one), lots: [LOT_1] },
      `${NO_DECISION} Lot 1 ${NOTHING}`,
    ],
    [
      'undecided, confirmed',
      { record: left(one), lots: [LOT_1], confirmed: [LOT_1] },
      `${NO_DECISION} Lot 1 ${NOTHING} What was confirmed for Lot 1 is shown again if Match decides for RES-0144.`,
    ],
    [
      'undecided, unsaved',
      { record: left(one), lots: [LOT_1], unsaved: [LOT_1] },
      `${NO_DECISION} Lot 1 ${NOTHING} Unsaved changes for Lot 1 are kept below.`,
    ],
    [
      'both undecided, one confirmed and the other unsaved',
      { record: one, lots: [LOT_1, LOT_2], confirmed: [LOT_1], unsaved: [LOT_2] },
      `${NO_DECISION} Lot 1 and Lot 2 ${NOTHING} What was confirmed for Lot 1 is shown again if Match decides for RES-0144. Unsaved changes for Lot 2 are kept below.`,
    ],
    // Lot 2 left, and the record goes on using the Part for Lot 1.
    [
      'left, confirmed',
      { record: left(), lots: [LOT_2], confirmed: [LOT_2] },
      'This record no longer uses RES-0144 for Lot 2. What was confirmed for RES-0144 on Lot 2 isn’t applied from this record.',
    ],
    [
      'left, unsaved',
      { record: left(), lots: [LOT_2], unsaved: [LOT_2] },
      `This record no longer uses RES-0144 for Lot 2. Unsaved changes to RES-0144 for Lot 2 ${CANNOT}`,
    ],
    // The record uses another Part.
    [
      'another Part, one lot confirmed and the other unsaved',
      {
        record: decided('200', 'RES-0200'),
        lots: [LOT_1, LOT_2],
        confirmed: [LOT_1],
        unsaved: [LOT_2],
      },
      `This record no longer uses RES-0144 for Lot 1 and Lot 2. It uses RES-0200 for Lot 1 and Lot 2 now. What was confirmed for RES-0144 on Lot 1 isn’t applied from this record. Unsaved changes to RES-0144 for Lot 2 ${CANNOT}`,
    ],
    [
      'another Part, after one of its lots left',
      {
        record: left(decided('200', 'RES-0200', [LOT_1])),
        lots: [LOT_1, LOT_2],
        confirmed: [LOT_1, LOT_2],
      },
      'This record no longer uses RES-0144 for Lot 1 and Lot 2. It uses RES-0200 for Lot 1 now. What was confirmed for RES-0144 on Lot 1 and Lot 2 isn’t applied from this record.',
    ],
    // The record uses no Part, or one Match hasn't decided for.
    [
      'no Part, confirmed',
      { record: { ...left(one), mapped: undefined }, lots: [LOT_1], confirmed: [LOT_1] },
      'This record no longer uses RES-0144 for Lot 1. What was confirmed for RES-0144 on Lot 1 isn’t applied from this record.',
    ],
  ])('%s', (_, { record, lots, confirmed = [], unsaved = [] }, text) => {
    const notice = awayNotice(kept(lots, confirmed), record as ReturnType<typeof partRecord>, {
      nameOf,
      isUnsaved: ({ lotId }: PartLot) => unsaved.includes(lotId),
    })
    expect(notice).toEqual({ tone: confirmed.length || unsaved.length ? 'warn' : 'info', text })
  })
})

describe('a parameter with one confirmation', () => {
  const on = { lot_id: LOT_1, part_pk: '144', template_pk: '211' }
  const confirmed = { ...on, confirmed: { value: '1%' } }

  it('waits for the other kind to be cleared, on the same lot, Part and parameter only', () => {
    expect(waitsFor(on, [confirmed])).toBe(true)
    expect(waitsFor(on, [on])).toBe(false)
    for (const other of [{ lot_id: LOT_2 }, { part_pk: '200' }, { template_pk: '212' }]) {
      expect(waitsFor(on, [{ ...confirmed, ...other }])).toBe(false)
    }
  })

  it('never waits once confirmed, so one of the two can always be cleared', () => {
    expect(waitsFor(confirmed, [confirmed])).toBe(false)
  })
})
