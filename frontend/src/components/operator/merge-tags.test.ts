import { expect, test } from 'vitest'
import { mergeTags } from './merge-tags'

test('accented tags stay distinct while ASCII aliases merge, matching the inventory policy', () => {
  expect(mergeTags(['É', 'SMD'], ['é', 'smd', 'Reel'])).toEqual(['É', 'SMD', 'é', 'Reel'])
})

test('an added tag keeps the spelling already there, and new tags follow in order', () => {
  expect(mergeTags(['Resistor'], ['resistor', '0603', '0603'])).toEqual(['Resistor', '0603'])
  expect(mergeTags([], [])).toEqual([])
})
