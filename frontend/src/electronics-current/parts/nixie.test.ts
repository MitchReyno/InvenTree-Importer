import { expect, test } from 'vitest'
import { drawnPart } from '#/test/drawn-part'
import { NIXIE_FONT, updateDisplay } from './displays'
import { nixieBuilders } from './nixie'

const names = Object.values(NIXIE_FONT).sort()

test('a Nixie holds one wire numeral for every digit, each at its own depth', () => {
  const { part } = drawnPart(nixieBuilders.nixieTube)
  const [numerals] = part.display!.digits
  expect([...numerals.keys()].sort()).toEqual(names)
  expect(new Set([...numerals.values()].map(({ position }) => position.z)).size).toBe(10)
  expect(part.facesViewer).toBe(true)
})

test('no heavier numeral shows until the tube is lit, then only one does', () => {
  const { part } = drawnPart(nixieBuilders.nixieTube)
  const [heavy] = part.display!.emphasis!

  const shown = () => [...heavy].filter(([, mesh]) => mesh.visible).map(([name]) => name)

  expect([...heavy.keys()].sort()).toEqual(names)
  expect(shown()).toEqual([])
  updateDisplay(part.display!, 0, 0)
  expect(shown()).toEqual(['n0'])
})
