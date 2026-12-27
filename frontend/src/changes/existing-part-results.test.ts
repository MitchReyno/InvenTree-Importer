import { describe, expect, it } from 'vitest'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import {
  KEYS,
  MADE,
  partBatch,
  partRun,
  type Results,
} from '#/components/changes/fixtures/existing-part-round'
import {
  changeConflict,
  changeMade,
  changeUnknown,
  changedPart,
  isPartChange,
  neededPart,
} from './existing-part-results'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>
type Found = SupportedEffectResultDto['existing_record']

const effectsOf = (results: Results) => partRun(results).supported_effects!

function effectOf(key: 'tolerance' | 'manufacturerPart' | 'supplierPart', results: Results = {}) {
  return effectsOf(results).find((item) => item.operation_key === KEYS[key])!
}

const said = (
  key: 'tolerance' | 'manufacturerPart' | 'supplierPart',
  conflict: Conflict,
  found?: Found,
) => changeConflict(effectOf(key, { [key]: { conflict, existing_record: found } }))

describe('why a change to an existing Part was refused', () => {
  it('names the value InvenTree holds and the one it was to replace', () => {
    const changed = (found?: Found) => said('tolerance', 'existing_value_changed', found)

    expect(changed({ pk: '3001', value: '2%' })).toBe(
      'the parameter held “2%” in InvenTree (parameter #3001), not the “5%” it was to replace',
    )
    expect(changed({ pk: '3001', value: '' })).toBe(
      'the parameter was empty in InvenTree (parameter #3001), and no longer held the “5%” it was to replace',
    )
    // `existingRecord` (intake-server) gives null for a value too long to send.
    expect(changed({ pk: '3001', value: null })).toBe(
      'the parameter no longer held the “5%” it was to replace (parameter #3001)',
    )
    expect(changed()).toBe('the parameter no longer held the “5%” it was to replace')
  })

  it('names the company part the Part already had', () => {
    const maker = (found?: Found) => said('manufacturerPart', 'manufacturer_part_present', found)

    expect(maker({ pk: '8001', value: 'RC-OTHER' })).toBe(
      'the Part already had the manufacturer part “RC-OTHER” from this company (#8001)',
    )
    expect(maker({ pk: '8001', value: 'RC0603' })).toBe(
      'the Part already had this manufacturer part (#8001)',
    )
    expect(maker({ pk: '8001', value: null })).toBe(
      'the Part already had a manufacturer part from this company (#8001)',
    )
    expect(maker()).toBe('the Part already had a manufacturer part from this company')
    expect(said('supplierPart', 'supplier_part_present', { pk: '8002', value: 'S-1' })).toBe(
      'the Part already had the supplier part “S-1” from this company (#8002)',
    )
  })

  it('blames the parameter, or the company in its own role', () => {
    expect(said('tolerance', 'parameter_missing')).toBe(
      'the parameter it was to change is gone from InvenTree, or now has another template',
    )
    expect(said('manufacturerPart', 'company_role_missing')).toBe(
      'the company was no longer a manufacturer in InvenTree',
    )
    expect(said('supplierPart', 'company_role_missing')).toBe(
      'the company was no longer a supplier in InvenTree',
    )
  })

  it('leaves every other conflict, and every other kind, its own words', () => {
    expect(said('tolerance', 'part_locked')).toBeNull()
    const fill = {
      ...effectOf('tolerance', { tolerance: { conflict: 'parameter_missing' } }),
      kind: 'parameter_fill' as const,
    }
    expect(changeConflict(fill)).toBeNull()
    expect(isPartChange(fill)).toBe(false)
  })
})

it('says what a confirmed change did', () => {
  expect(changeMade(effectOf('tolerance', MADE))).toBe('Changed from “5%” to “1%”')
  expect(changeMade(effectOf('manufacturerPart', MADE))).toBe(
    'Added to the Part as manufacturer part #8101',
  )
  expect(changeMade(effectOf('supplierPart', MADE))).toBe(
    'Added to the Part as supplier part #8201',
  )
})

it('says what a change without a result may have done, and offers no check while it may be sent', () => {
  const value = 'It isn’t known whether the value changed from “5%” to “1%”.'
  expect(changeUnknown(effectOf('tolerance'), true)).toBe(value)
  expect(changeUnknown(effectOf('tolerance'), false)).toBe(
    `${value} An inspection reads what the parameter holds now, so entering “1%” yourself in InvenTree settles this too. This round never sends it again.`,
  )
  expect(changeUnknown(effectOf('supplierPart'), false)).toBe(
    'This supplier part may have been added to the Part. This round never sends it again.',
  )
})

it('names the Part a change is on, by its number when the batch hasn’t read it', () => {
  expect(changedPart(effectOf('tolerance'), partBatch)).toEqual({ pk: '144', name: 'RES-0144' })
  expect(changedPart(effectOf('tolerance'), { ...partBatch, observations: [] })).toEqual({
    pk: '144',
    name: 'Part 144',
  })
  const [maker] = partRun({}, { drafted: true }).supported_effects!
  expect(changedPart(maker, partBatch)).toBeUndefined()
})

it('a supplier part or file needs the manufacturer part of its own round, then a book its pages', () => {
  const effects = effectsOf({})
  expect(neededPart(effectOf('supplierPart'), effects)?.operation_key).toBe(KEYS.manufacturerPart)
  expect(neededPart(effectOf('manufacturerPart'), effects)).toBeUndefined()

  const needs = (results: Results, key: 'pages' | 'book') => {
    const all = partRun(results, { files: true }).supported_effects!
    return neededPart(
      all.find((item) => item.operation_key === KEYS[key])!,
      all,
    )?.operation_key
  }

  expect(needs({}, 'pages')).toBe(KEYS.manufacturerPart)
  expect(needs({}, 'book')).toBe(KEYS.manufacturerPart)
  expect(needs({ manufacturerPart: MADE.manufacturerPart }, 'book')).toBe(KEYS.pages)
  expect(needs(MADE, 'book')).toBeUndefined()

  const linked = { ...effectOf('supplierPart'), dependencies: [] }
  expect(neededPart(linked, effects)).toBeUndefined()
})
