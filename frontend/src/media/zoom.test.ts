import { describe, expect, test } from 'vitest'
import {
  anchorScroll,
  isHorizontal,
  requestZoom,
  settle,
  stepZoom,
  wheelDelta,
  wheelOwner,
  wheelZoom,
  type WheelOwner,
  type WheelOwnerInput,
} from './zoom'

const VIEWER = { min: 1, max: 3 }
const VIEWER_LEVELS = [1, 1.5, 2, 2.5, 3]
const DIALOG_LEVELS = [1, 1.5, 2, 3, 4]

/** Design D2's rows, top to bottom: the first that matches owns the gesture. */
const OWNER_ROWS: {
  row: number
  matches: (input: WheelOwnerInput) => boolean
  owner: WheelOwner
}[] = [
  { row: 1, matches: (input) => !input.originOverStage, owner: 'native' },
  { row: 2, matches: (input) => input.altOrMeta, owner: 'native' },
  { row: 3, matches: (input) => input.ctrl, owner: 'preview' },
  { row: 4, matches: (input) => input.horizontal, owner: 'native' },
  { row: 5, matches: (input) => !input.atFloor, owner: 'preview' },
  { row: 6, matches: (input) => input.room, owner: 'native' },
  { row: 7, matches: (input) => input.forward, owner: 'preview' },
  { row: 8, matches: () => true, owner: 'native' },
]

const INPUT_KEYS = [
  'originOverStage',
  'altOrMeta',
  'ctrl',
  'horizontal',
  'forward',
  'atFloor',
  'room',
] as const

function everyInput(): WheelOwnerInput[] {
  const inputs: WheelOwnerInput[] = []
  for (let bits = 0; bits < 2 ** INPUT_KEYS.length; bits += 1) {
    const entries = INPUT_KEYS.map((key, index) => [key, Boolean(bits & (1 << index))])
    inputs.push(Object.fromEntries(entries) as unknown as WheelOwnerInput)
  }
  return inputs
}

describe('wheelOwner', () => {
  test('every combination of inputs follows the first matching row of the ownership table', () => {
    for (const input of everyInput()) {
      const row = OWNER_ROWS.find((candidate) => candidate.matches(input))
      expect({ input, owner: wheelOwner(input) }).toEqual({ input, owner: row?.owner })
    }
  })

  const plain: WheelOwnerInput = {
    originOverStage: true,
    altOrMeta: false,
    ctrl: false,
    horizontal: false,
    forward: true,
    atFloor: true,
    room: false,
  }

  test('a pinch over the stage zooms at either end, never the page', () => {
    expect(wheelOwner({ ...plain, ctrl: true, forward: false })).toBe('preview')
    expect(wheelOwner({ ...plain, ctrl: true, atFloor: false })).toBe('preview')
  })

  test('at Fit, a tall document scrolls first, then forward zooms and backward scrolls the page', () => {
    expect(wheelOwner({ ...plain, forward: false, room: true })).toBe('native')
    expect(wheelOwner({ ...plain, forward: true, room: true })).toBe('native')
    expect(wheelOwner({ ...plain, forward: true })).toBe('preview')
    expect(wheelOwner({ ...plain, forward: false })).toBe('native')
  })

  test('above Fit the wheel zooms both ways, and a sideways swipe scrolls', () => {
    expect(wheelOwner({ ...plain, atFloor: false, forward: false, room: true })).toBe('preview')
    expect(wheelOwner({ ...plain, atFloor: false, horizontal: true })).toBe('native')
  })

  test('a gesture that started elsewhere, or with alt or meta, stays native', () => {
    expect(wheelOwner({ ...plain, originOverStage: false, ctrl: true })).toBe('native')
    expect(wheelOwner({ ...plain, altOrMeta: true, ctrl: true })).toBe('native')
  })
})

describe('isHorizontal', () => {
  test('the dominant axis decides, a tie is vertical, and shift means sideways', () => {
    expect(isHorizontal(30, 10, false)).toBe(true)
    expect(isHorizontal(10, 30, false)).toBe(false)
    expect(isHorizontal(20, 20, false)).toBe(false)
    expect(isHorizontal(0, 40, true)).toBe(true)
  })
})

describe('wheelDelta', () => {
  test('lines and pages become pixels', () => {
    expect(wheelDelta(-100, 0, 500)).toBe(-100)
    expect(wheelDelta(3, 1, 500)).toBe(48)
    expect(wheelDelta(1, 2, 500)).toBe(500)
  })
})

describe('wheelZoom', () => {
  test('one forward mouse notch zooms in by about a fifth, and backward undoes it', () => {
    const zoomed = wheelZoom(1.5, -100, VIEWER)
    expect(zoomed).toBeCloseTo(1.8, 2)
    expect(wheelZoom(zoomed, 100, VIEWER)).toBeCloseTo(1.5, 5)
  })

  test('stays within range and settles at the ends', () => {
    expect(wheelZoom(1.1, 1000, VIEWER)).toBe(1)
    expect(wheelZoom(2.9, -1000, VIEWER)).toBe(3)
    expect(wheelZoom(3, -100, VIEWER)).toBe(3)
  })
})

describe('settle', () => {
  test('a zoom within half a percentage point of an end becomes that end', () => {
    expect(settle(1.003, VIEWER)).toBe(1)
    expect(settle(2.996, VIEWER)).toBe(3)
    expect(settle(1.006, VIEWER)).toBe(1.006)
    expect(settle(0.9, VIEWER)).toBe(1)
    expect(settle(3.4, VIEWER)).toBe(3)
  })
})

describe('stepZoom', () => {
  test('steps to the next fixed level from any zoom', () => {
    expect(stepZoom(1.72, VIEWER_LEVELS, 1)).toBe(2)
    expect(stepZoom(1.72, VIEWER_LEVELS, -1)).toBe(1.5)
    expect(stepZoom(2, VIEWER_LEVELS, 1)).toBe(2.5)
    expect(stepZoom(2, DIALOG_LEVELS, 1)).toBe(3)
    expect(stepZoom(1.72, DIALOG_LEVELS, -1)).toBe(1.5)
  })

  test('stays at the ends', () => {
    expect(stepZoom(3, VIEWER_LEVELS, 1)).toBe(3)
    expect(stepZoom(1, VIEWER_LEVELS, -1)).toBe(1)
  })
})

describe('anchorScroll', () => {
  test('keeps the same image point under the pointer once the content overflows', () => {
    // 400 px content now 800 px wide in a 500 px stage; the pointer was at 75 % of it, 300 px in.
    expect(
      anchorScroll({
        fraction: 0.75,
        pointer: 300,
        contentStart: 0,
        contentSize: 800,
        maxScroll: 300,
      }),
    ).toBe(300)
  })

  test('content still smaller than the stage stays centred', () => {
    expect(
      anchorScroll({
        fraction: 0.75,
        pointer: 300,
        contentStart: 50,
        contentSize: 400,
        maxScroll: 0,
      }),
    ).toBe(0)
  })

  test('clamps to the scroll range', () => {
    expect(
      anchorScroll({
        fraction: 0,
        pointer: 400,
        contentStart: 0,
        contentSize: 900,
        maxScroll: 400,
      }),
    ).toBe(0)
    expect(
      anchorScroll({ fraction: 1, pointer: 0, contentStart: 0, contentSize: 900, maxScroll: 400 }),
    ).toBe(400)
  })
})

describe('requestZoom', () => {
  test('rounds up to the next half step', () => {
    expect(requestZoom(1)).toBe(1)
    expect(requestZoom(1.01)).toBe(1.5)
    expect(requestZoom(1.72)).toBe(2)
    expect(requestZoom(2.5)).toBe(2.5)
  })
})
