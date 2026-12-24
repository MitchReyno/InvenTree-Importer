import { assert, describe, test } from 'vitest'
import type { MediaViewLightDto } from '@invimport/contracts/media'
import { applyLight } from './light.ts'
import type { RawRgb } from './view-pixels.ts'

type Colour = number[]

const NONE: MediaViewLightDto = {
  white_balance: false,
  contrast_clip_permille: null,
  gamma_thousandths: null,
  sharpen: false,
}
/** A strip one pixel high, of these colours. */
const strip = (...colours: Colour[]): RawRgb => ({
  data: Buffer.from(colours.flat()),
  info: { width: colours.length, height: 1, channels: 3 },
})
/** The strip's colours once lit; the step must not refuse. */
async function lit(change: Partial<MediaViewLightDto>, ...colours: Colour[]) {
  const result = await applyLight(strip(...colours), { ...NONE, ...change })
  if (result.state !== 'lit') {
    assert.fail(result.reason)
  }
  const { data } = result.image
  const pixels = colours.map((_, index) => [...data.subarray(index * 3, index * 3 + 3)])
  return { pixels, whiteBalance: result.whiteBalance }
}
const grey = (level: number): Colour => [level, level, level]

describe('light', () => {
  test('with nothing asked for, and with gamma of 1, the image is the one it was given', async () => {
    const image = strip([10, 20, 30])

    for (const gamma_thousandths of [null, 1000]) {
      const result = await applyLight(image, { ...NONE, gamma_thousandths })
      assert.deepEqual(result, { state: 'lit', image, whiteBalance: null })
      assert.strictEqual(result.state === 'lit' && result.image, image)
    }
  })

  describe('white balance', () => {
    test('brings a slight cast to grey', async () => {
      const { pixels, whiteBalance } = await lit({ white_balance: true }, [110, 100, 90])

      assert.deepEqual(pixels, [[100, 100, 100]])
      assert.isFalse(whiteBalance?.heldBack)
    })

    test('changes no channel by more than 15%', async () => {
      // Too grey for the guard to watch, so only the bound limits it.
      const { whiteBalance } = await lit({ white_balance: true }, [200, 120, 110])

      assert.strictEqual(whiteBalance?.gains.red, 0.85)
      assert.strictEqual(whiteBalance?.gains.blue, 1.15)
    })

    test('is held back while a strong colour would turn, and refused when it always would', async () => {
      const cast = Array.from({ length: 20 }, (): Colour => [160, 130, 100])
      // Yellow, pink and green: the gains would turn each by more than 5°.
      for (const strong of [
        [120, 100, 20],
        [120, 20, 60],
        [20, 120, 60],
      ]) {
        const { whiteBalance } = await lit({ white_balance: true }, ...cast, strong)

        assert.isTrue(whiteBalance?.heldBack, String(strong))
        assert.isAbove(whiteBalance!.gains.red, 0.85)
        assert.isBelow(whiteBalance!.gains.red, 1)
      }
      // Losing one level of red turns this dark yellow by 3.75°, more than gamma leaves room for.
      assert.deepEqual(
        await applyLight(strip(...cast, [27, 27, 11]), {
          ...NONE,
          white_balance: true,
          gamma_thousandths: 900,
        }),
        { state: 'refused', reason: 'white_balance_hue_guard' },
      )
    })
  })

  describe('luminance', () => {
    test('contrast stretches the darkest and brightest to black and white', async () => {
      const { pixels } = await lit({ contrast_clip_permille: 0 }, grey(50), grey(70), grey(150))

      assert.deepEqual(pixels, [grey(0), grey(51), grey(255)])
    })

    test('contrast ignores the share it is told to clip from each end', async () => {
      const middle = Array.from({ length: 98 }, (_, index) => grey(index < 49 ? 100 : 150))
      const { pixels } = await lit({ contrast_clip_permille: 10 }, grey(0), ...middle, grey(255))

      assert.deepEqual([pixels[1], pixels[98]], [grey(0), grey(255)])
    })

    test('contrast leaves a flat image as it is', async () => {
      const { pixels } = await lit({ contrast_clip_permille: 0 }, grey(90), grey(90))

      assert.deepEqual(pixels, [grey(90), grey(90)])
    })

    test('gamma above 1 lifts the midtones, below 1 darkens them, and neither moves the ends', async () => {
      const ends = [grey(0), grey(255)]
      const lifted = await lit({ gamma_thousandths: 2000 }, ...ends, grey(64))
      const darkened = await lit({ gamma_thousandths: 500 }, ...ends, grey(128))

      assert.deepEqual(lifted.pixels, [...ends, grey(128)])
      assert.deepEqual(darkened.pixels, [...ends, grey(64)])
    })

    test('a colour keeps its channels in proportion, and none clips', async () => {
      const { pixels } = await lit({ gamma_thousandths: 2000 }, [200, 100, 0])

      // Lifting its luminance alone would take red past 255.
      assert.deepEqual(pixels, [[255, 128, 0]])
    })

    test('a colour keeps its hue whichever channels lead', async () => {
      const [high, middle, low] = [200, 100, 20]
      const orders = [
        [high, middle, low],
        [high, low, middle],
        [middle, high, low],
        [low, high, middle],
        [middle, low, high],
        [low, middle, high],
      ]
      // Each is darkened by its own amount, but the middle channel stays 4/9 of the way up.
      const { pixels } = await lit({ gamma_thousandths: 800 }, ...orders)

      pixels.forEach((pixel, index) => {
        const [bright, mid, dim] = [high, middle, low].map(
          (level) => pixel[orders[index].indexOf(level)],
        )
        assert.isTrue(bright < high && bright > mid && mid > dim, String(pixel))
        assert.closeTo((mid - dim) / (bright - dim), 4 / 9, 0.01, String(pixel))
      })
    })

    test('a dark colour is not darkened to grey', async () => {
      const { pixels } = await lit({ gamma_thousandths: 500 }, [20, 4, 0])
      const [[red, , blue]] = pixels

      assert.isAtLeast(red - blue, 12)
    })

    test('sharpening widens an edge and leaves flat areas alone', async () => {
      const edge = Array.from({ length: 40 }, (_, index) => grey(index < 20 ? 100 : 150))
      const { pixels } = await lit({ sharpen: true }, ...edge)

      assert.isBelow(pixels[19][0], 100)
      assert.isAbove(pixels[20][0], 150)
      assert.deepEqual([pixels[0], pixels[39]], [grey(100), grey(150)])
    })

    test('sharpening leaves an edge too faint to see', async () => {
      const faint = Array.from({ length: 40 }, (_, index) => grey(index < 20 ? 100 : 103))

      assert.deepEqual((await lit({ sharpen: true }, ...faint)).pixels, faint)
    })
  })
})
