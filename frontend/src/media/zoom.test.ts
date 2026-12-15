import { describe, expect, test } from 'vitest'

import {
  boundedTransform,
  canMove,
  clampPosition,
  isStartPlacement,
  panDirection,
  panStep,
  requestZoom,
  settle,
  startPlacement,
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
const STAGE = { width: 500, height: 400 }
/** A landscape photo fitted to the stage's width, centred vertically at Fit. */
const LANDSCAPE = { width: 500, height: 375 }
/** A portrait photo fitted to the stage's height, centred horizontally at Fit. */
const PORTRAIT = { width: 300, height: 400 }
/** A document fitted to the stage's width, taller than the stage. */
const DOCUMENT = { width: 500, height: 1290 }

/** Design D2's rows, top to bottom: the first that matches owns the gesture. */
const OWNER_ROWS: {
  row: number
  matches: (input: WheelOwnerInput) => boolean
  owner: WheelOwner
}[] = [
  { row: 1, matches: (input) => !input.cancelable || input.altOrMeta, owner: 'native' },
  { row: 2, matches: (input) => input.ctrl, owner: 'zoom' },
  { row: 3, matches: (input) => input.canMove, owner: 'pan' },
  { row: 4, matches: () => true, owner: 'native' },
]

const INPUT_KEYS = ['cancelable', 'altOrMeta', 'ctrl', 'canMove'] as const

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

  const plain: WheelOwnerInput = { cancelable: true, altOrMeta: false, ctrl: false, canMove: true }

  test('ctrl zooms whether or not the picture can move; a plain wheel pans only where it can', () => {
    expect(wheelOwner({ ...plain, ctrl: true, canMove: false })).toBe('zoom')
    expect(wheelOwner(plain)).toBe('pan')
    expect(wheelOwner({ ...plain, canMove: false })).toBe('native')
  })

  test('an event the browser will not let us cancel, or one with alt or meta, is the browser’s', () => {
    expect(wheelOwner({ ...plain, ctrl: true, cancelable: false })).toBe('native')
    expect(wheelOwner({ ...plain, ctrl: true, altOrMeta: true })).toBe('native')
  })
})

describe('panDirection', () => {
  test('follows the deltas; shift with no sideways delta turns vertical travel sideways', () => {
    expect(panDirection(0, 40, false)).toEqual({ x: 0, y: 40 })
    expect(panDirection(0, 40, true)).toEqual({ x: 40, y: 0 })
    expect(panDirection(10, 40, true)).toEqual({ x: 10, y: 40 })
  })
})

describe('canMove', () => {
  const fit = startPlacement(STAGE, LANDSCAPE, false)

  test('a photo shown whole at Fit cannot move in any direction', () => {
    for (const direction of [
      { x: 0, y: 1 },
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: -1, y: 0 },
    ]) {
      expect(canMove(fit, STAGE, LANDSCAPE, direction)).toBe(false)
    }
  })

  test('a document at its top can move down but not up; at its bottom, the reverse', () => {
    const top = startPlacement(STAGE, DOCUMENT, true)
    expect(canMove(top, STAGE, DOCUMENT, { x: 0, y: 1 })).toBe(true)
    expect(canMove(top, STAGE, DOCUMENT, { x: 0, y: -1 })).toBe(false)
    const bottom = { scale: 1, x: 0, y: STAGE.height - DOCUMENT.height }
    expect(canMove(bottom, STAGE, DOCUMENT, { x: 0, y: 1 })).toBe(false)
    expect(canMove(bottom, STAGE, DOCUMENT, { x: 0, y: -1 })).toBe(true)
  })

  test('a diagonal can move if either part can', () => {
    const top = startPlacement(STAGE, DOCUMENT, true)
    expect(canMove(top, STAGE, DOCUMENT, { x: -1, y: 1 })).toBe(true)
  })

  test('a zoomed photo at its left edge can move right but not left', () => {
    const zoomed = { scale: 2, x: 0, y: -175 }
    expect(canMove(zoomed, STAGE, LANDSCAPE, { x: 1, y: 0 })).toBe(true)
    expect(canMove(zoomed, STAGE, LANDSCAPE, { x: -1, y: 0 })).toBe(false)
  })
})

describe('placement', () => {
  test('a photo starts centred, and a document starts at its top', () => {
    expect(startPlacement(STAGE, PORTRAIT, false)).toEqual({ scale: 1, x: 100, y: 0 })
    expect(startPlacement(STAGE, LANDSCAPE, false)).toEqual({ scale: 1, x: 0, y: 12.5 })
    expect(startPlacement(STAGE, DOCUMENT, true)).toEqual({ scale: 1, x: 0, y: 0 })
  })

  test('a document shorter than the stage starts centred, where the library keeps it', () => {
    const stage = { width: 200, height: 460 }
    expect(startPlacement(stage, { width: 200, height: 356 }, true)).toEqual({
      scale: 1,
      x: 0,
      y: 52,
    })
  })

  test('the start placement is recognised within half a pixel, and a pan or zoom leaves it', () => {
    const start = startPlacement(STAGE, DOCUMENT, true)
    expect(isStartPlacement({ ...start, y: -0.4 }, start)).toBe(true)
    expect(isStartPlacement({ ...start, y: -120 }, start)).toBe(false)
    expect(isStartPlacement({ ...start, scale: 1.01 }, start)).toBe(false)
  })

  test('a position is centred where the picture is smaller than the stage, and bounded elsewhere', () => {
    expect(clampPosition(1, 40, -50, STAGE, PORTRAIT)).toEqual({ x: 100, y: 0 })
    expect(clampPosition(2, 20, -900, STAGE, LANDSCAPE)).toEqual({ x: 0, y: -350 })
    expect(clampPosition(2, -900, 30, STAGE, LANDSCAPE)).toEqual({ x: -500, y: 0 })
  })
})

describe('boundedTransform', () => {
  test('keeps the point under the pointer where the picture allows', () => {
    const fit = startPlacement(STAGE, LANDSCAPE, false)
    // The pointer at the photo's centre: the centre stays put.
    const centred = boundedTransform(fit, 2, { x: 250, y: 200 }, STAGE, LANDSCAPE, VIEWER)
    expect(centred).toEqual({ scale: 2, x: -250, y: -175 })
    // Near the lower right: that image point stays under the pointer.
    const marking = boundedTransform(fit, 1.5, { x: 400, y: 300 }, STAGE, LANDSCAPE, VIEWER)
    const imagePoint = { x: (400 - fit.x) / fit.scale, y: (300 - fit.y) / fit.scale }
    expect(marking.x + imagePoint.x * marking.scale).toBeCloseTo(400, 6)
    expect(marking.y + imagePoint.y * marking.scale).toBeCloseTo(300, 6)
  })

  test('never leaves the range, and stays inside the picture’s edges', () => {
    const fit = startPlacement(STAGE, LANDSCAPE, false)
    expect(boundedTransform(fit, 9, { x: 0, y: 0 }, STAGE, LANDSCAPE, VIEWER).scale).toBe(3)
    expect(boundedTransform(fit, 0.2, { x: 0, y: 0 }, STAGE, LANDSCAPE, VIEWER)).toEqual(fit)
    // Zooming at the top-left corner does not pull the photo's edge inside the stage.
    const corner = boundedTransform(fit, 2, { x: 0, y: 0 }, STAGE, LANDSCAPE, VIEWER)
    expect(corner).toEqual({ scale: 2, x: 0, y: 0 })
  })
})

describe('panStep', () => {
  test('moves a tenth of the stage, bounded by the picture’s edge', () => {
    const zoomed = { scale: 2, x: -250, y: -175 }
    expect(panStep(zoomed, { x: 0, y: 1 }, STAGE, LANDSCAPE)).toEqual({
      scale: 2,
      x: -250,
      y: -215,
    })
    expect(panStep({ ...zoomed, y: -340 }, { x: 0, y: 1 }, STAGE, LANDSCAPE).y).toBe(-350)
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

  test('two notches never cross the whole range', () => {
    expect(wheelZoom(wheelZoom(1, -100, VIEWER), -100, VIEWER)).toBeLessThan(1.5)
  })

  test('stays within the range', () => {
    expect(wheelZoom(1.1, 1000, VIEWER)).toBe(1)
    expect(wheelZoom(2.9, -1000, VIEWER)).toBe(3)
    expect(wheelZoom(3, -100, VIEWER)).toBe(3)
  })

  test('a run of one-pixel movements adds up from Fit, as a trackpad pinch sends them', () => {
    let zoom = 1
    for (let i = 0; i < 10; i += 1) {
      zoom = wheelZoom(zoom, -1, VIEWER)
    }
    // Ten pixels is 1.2^(10/100), about 1.0184: snapping is the settle's, not each event's.
    expect(zoom).toBeCloseTo(1.0184, 4)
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

describe('requestZoom', () => {
  test('rounds up to the next half step', () => {
    expect(requestZoom(1)).toBe(1)
    expect(requestZoom(1.01)).toBe(1.5)
    expect(requestZoom(1.72)).toBe(2)
    expect(requestZoom(2.5)).toBe(2.5)
  })
})
