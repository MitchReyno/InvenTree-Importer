import { GlobalFonts } from '@napi-rs/canvas'
import sharp from 'sharp'
import { assert, describe, test, vi } from 'vitest'
import {
  VIEW_MARK_LABEL_MAX_CHARACTERS,
  VIEW_MARK_UNITS,
  type MediaViewMarkDto,
} from '@invimport/contracts/media'
import { drawMarks, MARK_FONT_FAMILY, markFont } from './view-marks.ts'

const WIDTH = 400
const HEIGHT = 200
const AMBER = [0xff, 0xb0, 0x20]
const BLACK = [0, 0, 0]

/** Shares of the view, as marks are placed. */
const share = (part: number) => Math.round(part * VIEW_MARK_UNITS)
/** The middle half of the view: from (100, 50), 200 by 100. */
const MIDDLE = { x: share(0.25), y: share(0.25), width: share(0.5), height: share(0.5) }

/** Draws the marks on a black view, and reads its pixels back. */
async function drawn(...marks: MediaViewMarkDto[]) {
  const black = Buffer.alloc(WIDTH * HEIGHT * 4)
  for (let offset = 3; offset < black.length; offset += 4) {
    black[offset] = 255
  }
  const png = await drawMarks(black, { width: WIDTH, height: HEIGHT }, marks)
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [WIDTH, HEIGHT])
  const at = (x: number, y: number) => [
    ...data.subarray((y * WIDTH + x) * 3, (y * WIDTH + x) * 3 + 3),
  ]
  /** Whether anything was drawn in a rectangle. */
  const inked = (left: number, top: number, right: number, bottom: number) => {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (at(x, y).some((level) => level > 0)) {
          return true
        }
      }
    }
    return false
  }
  return { at, inked }
}

describe('view-marks', () => {
  test('the label font is registered once, under the app’s own name', (t) => {
    const register = vi.spyOn(GlobalFonts, 'registerFromPath')
    t.onTestFinished(() => register.mockRestore())

    assert.strictEqual(markFont(), MARK_FONT_FAMILY)
    assert.strictEqual(markFont(), MARK_FONT_FAMILY)
    // None when an earlier file in this process registered it: the registry is the process's own.
    assert.isAtMost(register.mock.calls.length, 1)
    assert.isTrue(GlobalFonts.has(MARK_FONT_FAMILY))
  })

  test('with no marks the view is unchanged', async () => {
    const { inked } = await drawn()

    assert.isFalse(inked(0, 0, WIDTH, HEIGHT))
  })

  test('a box is outlined, a circle fits inside it and an ellipse fills it', async () => {
    const box = await drawn({ kind: 'box', geometry: MIDDLE })
    const circle = await drawn({ kind: 'circle', geometry: MIDDLE })
    const ellipse = await drawn({ kind: 'ellipse', geometry: MIDDLE })

    // On the left edge's middle, at a corner, and in the centre.
    assert.deepEqual([box.at(100, 100), box.at(100, 50), box.at(200, 100)], [AMBER, AMBER, BLACK])
    assert.deepEqual([circle.at(150, 100), circle.at(100, 100)], [AMBER, BLACK])
    assert.deepEqual([ellipse.at(100, 100), ellipse.at(100, 50)], [AMBER, BLACK])
    assert.isFalse(box.inked(0, 0, 90, HEIGHT))
  })

  test('a highlight tints what it covers and nothing else', async () => {
    const { at, inked } = await drawn({ kind: 'highlight', geometry: MIDDLE })
    const [red, green, blue] = at(200, 100)

    assert.isTrue(red > green && green > blue && blue > 0 && red < 128)
    assert.isFalse(inked(0, 0, 99, HEIGHT))
  })

  test('an arrow runs from its tail to a head at its point', async () => {
    const { at, inked } = await drawn({
      kind: 'arrow',
      geometry: { from: { x: share(0.25), y: share(0.5) }, to: { x: share(0.75), y: share(0.5) } },
    })

    assert.deepEqual([at(150, 100), at(295, 100)], [AMBER, AMBER])
    // The head is wider than the shaft, and nothing passes its point.
    assert.isTrue(inked(285, 90, 292, 97))
    assert.isFalse(inked(120, 90, 250, 97))
    assert.isFalse(inked(302, 0, WIDTH, HEIGHT))
  })

  test('a shape’s label goes below it, or above when there is no room', async () => {
    const low = { ...MIDDLE, y: share(0.5), height: share(0.45) }
    const below = await drawn({ kind: 'box', geometry: MIDDLE, label: 'Date code' })
    const above = await drawn({ kind: 'box', geometry: low, label: 'Date code' })

    assert.isTrue(below.inked(100, 156, 180, 178))
    assert.isFalse(below.inked(0, 0, WIDTH, 45))
    assert.isTrue(above.inked(100, 72, 180, 94))
  })

  test('an arrow’s label sits at its tail, away from what it points at', async () => {
    const { inked } = await drawn({
      kind: 'arrow',
      geometry: { from: { x: share(0.25), y: share(0.5) }, to: { x: share(0.75), y: share(0.5) } },
      label: 'Pin 1',
    })

    assert.isTrue(inked(75, 91, 90, 109))
    assert.isFalse(inked(0, 114, WIDTH, HEIGHT))
    assert.isFalse(inked(302, 0, WIDTH, HEIGHT))
  })

  test('a label is centred on its point and kept inside the view', async () => {
    const label = (x: number, y: number) =>
      drawn({ kind: 'label', at: { x: share(x), y: share(y) }, label: 'Pin 1' })
    const centre = await label(0.5, 0.5)
    const corner = await label(1, 1)
    const first = await label(0, 0)

    // The pill is about 50 by 22 pixels.
    assert.isTrue(centre.inked(178, 95, 190, 105))
    assert.isTrue(centre.inked(210, 95, 222, 105))
    assert.isFalse(centre.inked(0, 0, WIDTH, 86))
    assert.isFalse(centre.inked(0, 114, WIDTH, HEIGHT))
    assert.isTrue(corner.inked(354, 180, 372, 187))
    assert.isTrue(first.inked(28, 13, 46, 20))
  })

  test('a label too long for the view is shrunk to fit it whole', async () => {
    const { inked } = await drawn({
      kind: 'label',
      at: { x: share(0.5), y: share(0.5) },
      label: 'W'.repeat(VIEW_MARK_LABEL_MAX_CHARACTERS),
    })

    assert.isTrue(inked(0, 90, 20, 110))
    assert.isTrue(inked(380, 90, 400, 110))
    // Its height shrinks with it, from about 22 pixels.
    assert.isFalse(inked(0, 0, WIDTH, 91))
    assert.isFalse(inked(0, 109, WIDTH, HEIGHT))
  })
})
