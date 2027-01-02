import { expect, expectTypeOf, test } from 'vitest'
import { RECORD_OPERATIONS, CHANGES, type FormChange, type HeldChange } from './kinds'
import { partDescription, partName, partTags } from './part-text'
import type { SavedValue } from './saved-value'

const DEFINITIONS = [partName('a'), partDescription('a'), partTags('a')] as SavedValue<unknown>[]

test('every kind the store sends has a value defined for it, and no other', () => {
  const held = Object.entries({ ...RECORD_OPERATIONS, ...CHANGES })
    .filter(([, answer]) => answer === 'held')
    .map(([kind]) => kind)
  expect(DEFINITIONS.map((value) => value.change([], []).operation.op).sort()).toEqual(held.sort())
})

test('a form can’t send what the store holds', () => {
  expectTypeOf<HeldChange>().not.toExtend<FormChange>()
})
