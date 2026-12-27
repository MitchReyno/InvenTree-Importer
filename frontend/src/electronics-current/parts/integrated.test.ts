import { expect, test } from 'vitest'
import { drawnPart } from '#/test/drawn-part'
import { fills } from '../finishes'
import { integratedBuilders } from './integrated'

/** How many times more leads a package draws than its smallest version. */
const timesSmallest = (builder: Parameters<typeof drawnPart>[0], value: number) =>
  drawnPart(builder, value).leads / drawnPart(builder, 0).leads

test('a DIP is drawn with 8, 14, 16 or 24 pins, the larger ones scaled down', () => {
  const choices = [0, 0.3, 0.5, 0.7, 0.9]
  expect(choices.map((value) => timesSmallest(integratedBuilders.dip, value) * 8)).toEqual([
    8, 8, 14, 16, 24,
  ])
  expect(choices.map((value) => drawnPart(integratedBuilders.dip, value).part.scale)).toEqual([
    1, 1, 1, 0.85, 0.85,
  ])
})

test('an SOIC is drawn with 8, 14 or 16 leads', () => {
  const choices = [0, 0.5, 0.9]
  expect(choices.map((value) => timesSmallest(integratedBuilders.soic, value) * 8)).toEqual([
    8, 14, 16,
  ])
})

test.each([
  [0.3, true],
  [0.4, false],
])('an EPROM has a window, and at %s a label over it: %s', (value, labelled) => {
  const { details, glass } = drawnPart(integratedBuilders.eprom, value)
  expect(glass).toBe(1)
  expect(details.includes(fills.label)).toBe(labelled)
})
