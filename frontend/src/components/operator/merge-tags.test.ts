import { expect, test } from 'vitest'
import { mergeTags } from './merge-tags'

test('tags InvenTree takes as one merge, whatever their letters', () => {
  expect(mergeTags(['É', 'SMD'], ['é', 'smd', 'Reel'])).toEqual(['É', 'SMD', 'Reel'])
  // Greek mu and the micro sign are one tag; the ohm sign and Greek omega are two.
  expect(mergeTags(['10\u03bcF', '10\u03a9'], ['10\u00b5F', '10\u2126'])).toEqual([
    '10\u03bcF',
    '10\u03a9',
    '10\u2126',
  ])
})

test('an added tag keeps the spelling already there, and new tags follow in order', () => {
  expect(mergeTags(['Resistor'], ['resistor', '0603', '0603'])).toEqual(['Resistor', '0603'])
  expect(mergeTags([], [])).toEqual([])
})
