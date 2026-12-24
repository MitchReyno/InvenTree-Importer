import { expect, test } from 'vitest'
import { drawnPart } from '#/test/drawn-part'
import { fills, RESISTOR_CODE_FILLS } from '../finishes'
import { passiveBuilders } from './passives'

test('a carbon film resistor has four bands, the last its tolerance', () => {
  const { bodies, details, leads, part } = drawnPart(passiveBuilders.resistor, 0.5)
  expect(bodies).toEqual([fills.resistorBeige])
  expect(details).toHaveLength(4)
  expect(details.at(-1)).toBe(fills.gold)
  expect(leads).toBe(2)
  expect(part.layFlat).toBe(true)
})

test('a metal film resistor has five bands and a one per cent tolerance', () => {
  const { bodies, details } = drawnPart(passiveBuilders.resistor, 0.1)
  expect(bodies).toEqual([fills.resistorBlue])
  expect(details).toHaveLength(5)
  expect(details.at(-1)).toBe(RESISTOR_CODE_FILLS[1])
})

test('some carbon film resistors are ten per cent, with a silver band', () => {
  expect(drawnPart(passiveBuilders.resistor, 0.9).details.at(-1)).toBe(fills.silver)
})

test.each([0, 0.5, 0.999])('a resistor’s first digit is never zero (%s)', (value) => {
  expect(drawnPart(passiveBuilders.resistor, value).details[0]).not.toBe(RESISTOR_CODE_FILLS[0])
})

test('a small resistor is the same part, smaller', () => {
  const small = drawnPart(passiveBuilders.resistorSmall, 0.5)
  const full = drawnPart(passiveBuilders.resistor, 0.5)
  expect(small.details).toEqual(full.details)
  expect(small.part.scale).toBeLessThan(full.part.scale)
})
