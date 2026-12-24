import sharp from 'sharp'
import { assert, describe, test } from 'vitest'
import {
  VIEW_MAX_STRAIGHTEN_MILLIDEGREES,
  viewLayout,
  type MediaViewRecipeDto,
} from '@invimport/contracts/media'
import { viewPixels } from './view-pixels.ts'

const WIDTH = 40
const HEIGHT = 20
const RED = [230, 30, 30]
const GREEN = [30, 200, 60]
const BLUE = [30, 60, 220]
const WHITE = [255, 255, 255]

/** A page whose left half is red and right half green, with its bottom row of pixels blue. */
async function page(channels: 3 | 4 = 3) {
  const data = Buffer.alloc(WIDTH * HEIGHT * channels)
  for (let index = 0; index < WIDTH * HEIGHT; index++) {
    const colour = index >= WIDTH * (HEIGHT - 1) ? BLUE : index % WIDTH < WIDTH / 2 ? RED : GREEN
    // Transparent, when the page has an alpha channel.
    data.set(channels === 4 ? [...colour, 0] : colour, index * channels)
  }
  const bytes = await sharp(data, { raw: { width: WIDTH, height: HEIGHT, channels } })
    .png()
    .toBuffer()
  return { bytes, width: WIDTH, height: HEIGHT }
}

/** The view of a region at full resolution, and a reader of its pixels. */
async function view(
  region: MediaViewRecipeDto['view']['region'],
  { angle = 0, from = page(), turns = 0 } = {},
) {
  const layout = viewLayout(
    {
      page_width: WIDTH,
      page_height: HEIGHT,
      view: { region, quarter_turns: turns, straighten_millidegrees: angle },
    },
    'full',
  )
  const { data, info } = await viewPixels(await from, turns, layout)
  const at = (x: number, y: number) => {
    const offset = (y * info.width + x) * 3
    return [...data.subarray(offset, offset + 3)]
  }
  return { at, info }
}
const WHOLE = { x: 0, y: 0, width: WIDTH, height: HEIGHT }

describe('view-pixels', () => {
  test('a region is cut from the page at its own size', async () => {
    const { at, info } = await view({ x: 15, y: 0, width: 10, height: 6 })

    assert.deepEqual(info, { width: 10, height: 6, channels: 3 })
    assert.deepEqual([at(0, 0), at(4, 5), at(5, 0), at(9, 5)], [RED, RED, GREEN, GREEN])
  })

  test('the page’s own edge is not blended with a background', async () => {
    const { at } = await view(WHOLE)

    assert.deepEqual([at(0, 0), at(39, 0), at(0, 19), at(39, 19)], [RED, GREEN, BLUE, BLUE])
  })

  test('a quarter turn turns the content clockwise', async () => {
    const { at, info } = await view(WHOLE, { turns: 1 })

    assert.deepEqual([info.width, info.height], [HEIGHT, WIDTH])
    // The page's bottom row becomes the left column, and its left half the top.
    assert.deepEqual([at(0, 0), at(19, 0), at(19, 39)], [BLUE, RED, GREEN])
  })

  test('straightening turns the content clockwise by the angle', async () => {
    const region = { x: 14, y: 2, width: 12, height: 14 }
    const straight = await view(region)
    const turned = await view(region, { angle: VIEW_MAX_STRAIGHTEN_MILLIDEGREES })

    // Resampling along the slanted boundary shifts the levels a little.
    const half = ([red, green]: number[]) => (red > green ? 'left' : 'right')

    // The boundary between the halves leans to the right at the top, and to the left below.
    assert.deepEqual([straight.at(6, 0), turned.at(6, 0)].map(half), ['right', 'left'])
    assert.deepEqual([straight.at(5, 13), turned.at(5, 13)].map(half), ['left', 'right'])
  })

  test('a layout of another size is resized to it', async () => {
    const layout = viewLayout(
      {
        page_width: WIDTH,
        page_height: HEIGHT,
        view: { region: WHOLE, quarter_turns: 0, straighten_millidegrees: 0 },
      },
      'full',
    )
    const { data, info } = await viewPixels(await page(), 0, { ...layout, width: 20, height: 10 })

    assert.deepEqual(info, { width: 20, height: 10, channels: 3 })
    assert.lengthOf(data, 20 * 10 * 3)
    // Pixels in the left and right halves of the fourth row.
    assert.deepEqual([[...data.subarray(192, 195)], [...data.subarray(225, 228)]], [RED, GREEN])
  })

  test('a transparent page is seen on white', async () => {
    const { at } = await view(WHOLE, { from: page(4) })

    assert.deepEqual(at(5, 5), WHITE)
  })
})
