import { Sprite } from 'three'
import { expect, test } from 'vitest'
import { drawnPart } from '#/test/drawn-part'
import { INNER_GLOW_RENDER_ORDER } from '../outline-kit'
import { tubeBuilders } from './tubes'

test.each(['octalTube', 'rectifier5u4'] as const)(
  'an %s’s heater glows inside its glass',
  (type) => {
    const { glass, kit, part } = drawnPart(tubeBuilders[type])
    const glows = part.group.children.filter((child) => child instanceof Sprite)
    expect(glows.map((glow) => [glow.material, glow.renderOrder])).toEqual([
      [kit.tubeGlow, INNER_GLOW_RENDER_ORDER],
    ])
    expect(glass).toBeGreaterThan(0)
  },
)
