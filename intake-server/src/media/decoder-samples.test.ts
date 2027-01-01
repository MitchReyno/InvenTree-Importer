import { assert, describe, test } from 'vitest'
import { completeSummary } from '#test/support/decoder-samples.ts'

describe('a decode summary', () => {
  const EXPECTED = {
    photo: {
      state: 'ready' as const,
      pages: [
        {
          width: 480,
          height: 360,
          renditions: [{ size: 'thumb' as const, width: 320, height: 240 }],
        },
      ],
      renditions: {
        state: 'ready' as const,
        sizes: [{ size: 'thumb' as const, width: 320, height: 240 }],
      },
      view: { state: 'ready' as const, view: [1024, 683], thumb: [480, 320] },
    },
    pdf: {
      state: 'ready' as const,
      pages: [{ width: 80, height: 60, renditions: [] }],
      renditions: { state: 'ready' as const, sizes: [] },
      view: { state: 'ready' as const, view: [240, 160], thumb: [240, 160] },
    },
  }

  test('is complete for a ready decode, renditions and view, including no renditions', () => {
    assert.strictEqual(completeSummary(EXPECTED.photo), true)
    assert.strictEqual(completeSummary(EXPECTED.pdf), true)
  })

  test('is incomplete when the decode, its renditions or its view did not succeed', () => {
    assert.strictEqual(
      completeSummary({ state: 'failed', pages: [], renditions: null, view: null }),
      false,
    )
    assert.strictEqual(completeSummary({ ...EXPECTED.photo, pages: [] }), false)
    assert.strictEqual(
      completeSummary({ ...EXPECTED.photo, renditions: { state: 'failed' } }),
      false,
    )
    assert.strictEqual(completeSummary({ ...EXPECTED.photo, view: { state: 'failed' } }), false)
  })
})
