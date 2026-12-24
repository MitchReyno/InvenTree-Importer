import { describe, expect, it } from 'vitest'
import {
  LOT_1,
  LOT_2,
  confirmedTolerance,
  partRecord,
  searchedAgain,
  tolerance,
} from '#/test/existing-part'
import { awayText, hasChanges, isUndecided, partLotKey, partLots } from './part-lots'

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

  it('is said without a reason the record doesn’t give', () => {
    const said = (unsaved: boolean, lot_ids = [LOT_1, LOT_2]) =>
      awayText([first, second], { ...searchedAgain(), lot_ids }, { nameOf, unsaved })

    expect(said(false)).toBe(
      'Records has no Match decision to use RES-0144 for Lot 1 and Lot 2 now, so nothing can be confirmed there. What was confirmed before is shown again if Match decides for RES-0144.',
    )
    expect(said(true)).toMatch(/Unsaved changes are kept below\.$/)
    expect(said(false, [LOT_1])).toMatch(/for this lot now/)
  })

  it('names the Part used now, and whose the changes were', () => {
    const [confirmed] = partLots(partRecord([confirmedTolerance()]))

    const said = (unsaved: boolean, record = decided('200', 'RES-0200')) =>
      awayText([confirmed], record, { nameOf, unsaved })

    expect(said(true)).toBe(
      'This record no longer uses RES-0144 for Lot 1. It uses RES-0200 now. What was confirmed for RES-0144 isn’t applied. The unsaved changes below are for RES-0144 and can’t be confirmed. Discard them once you no longer need them.',
    )
    const left = { ...searchedAgain(), lot_ids: [LOT_2] }
    expect(awayText([first], left, { nameOf, unsaved: false })).toBe(
      'This record no longer uses RES-0144 for this lot.',
    )
  })
})
