import { Color, Sprite } from 'three'
import { expect, test } from 'vitest'
import { drawnPart } from '#/test/drawn-part'
import { LED_COLOURS } from '../finishes'
import { semiconductorBuilders } from './semiconductors'

test.each(['led', 'led3mm', 'ledRectangular'] as const)('a %s glows, on two leads', (type) => {
  const { leads, part } = drawnPart(semiconductorBuilders[type])
  const glow = part.group.children.find((child) => child instanceof Sprite)
  expect(glow?.material).toBe(part.led!.glow)
  expect(leads).toBe(2)
})

test('LEDs come in every colour', () => {
  const drawn = LED_COLOURS.map((_colour, index) =>
    drawnPart(semiconductorBuilders.led, index / LED_COLOURS.length).part.led!.colour.getHex(),
  )
  expect(drawn).toEqual(LED_COLOURS.map((colour) => new Color(colour).getHex()))
})

test('a 3 mm LED is the smaller one', () => {
  const [small, full] = [semiconductorBuilders.led3mm, semiconductorBuilders.led]
  expect(drawnPart(small).part.scale).toBeLessThan(drawnPart(full).part.scale)
})

test.each([
  ['diode', 2],
  ['glassDiode', 2],
  ['powerDiode', 2],
  ['bridgeRectifier', 4],
] as const)('a %s has %i leads and no light of its own', (type, count) => {
  const { leads, part } = drawnPart(semiconductorBuilders[type])
  expect(leads).toBe(count)
  expect(part.led).toBeUndefined()
})
