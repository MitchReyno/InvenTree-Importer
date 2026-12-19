import { assert, describe, test } from 'vitest'
import { summariseSources } from './sources-summary.ts'

const photo = { kind: 'photo', label: 'Reel label' } as const
const otherPhoto = { kind: 'photo', label: 'Reel side' } as const
const page = { kind: 'web_page', label: 'Datasheet' } as const
const reading = { kind: 'observation', label: 'Label reading' } as const
const answer = { kind: 'answer', label: 'Quantity answer' } as const

describe('summariseSources', () => {
  test('no sources', () => {
    assert.deepStrictEqual(summariseSources({ sources: [] }), {
      count: 0,
      kinds: [],
      sources: [],
      conflict: false,
      alternatives: [],
      differing: [],
      conflicting: 0,
    })
  })

  test('sources counted by kind, in the display order', () => {
    const summary = summariseSources({ sources: [page, photo, answer, reading, otherPhoto] })
    assert.strictEqual(summary.count, 5)
    assert.deepStrictEqual(summary.kinds, [
      { kind: 'photo', count: 2 },
      { kind: 'observation', count: 1 },
      { kind: 'answer', count: 1 },
      { kind: 'web_page', count: 1 },
    ])
    assert.deepStrictEqual(summary.sources, [page, photo, answer, reading, otherPhoto])
    assert.strictEqual(summary.conflict, false)
  })

  test('a declared alternative is a conflict, kept with its sources', () => {
    const alternative = { value: '12 MHz', sources: [photo] }
    const summary = summariseSources({ sources: [page], alternatives: [alternative] })
    assert.strictEqual(summary.conflict, true)
    assert.deepStrictEqual(summary.alternatives, [alternative])
    assert.deepStrictEqual(summary.differing, [])
    assert.strictEqual(summary.conflicting, 2)
    const none = summariseSources({ sources: [page], alternatives: [] })
    assert.strictEqual(none.conflict, false)
    assert.strictEqual(none.conflicting, 0)
  })

  test('alternatives and a replaced earlier value both count', () => {
    const examine = { value: 'LM317T', stage: 'examine' }
    const alternative = { value: 'LM337', sources: [photo] }
    const summary = summariseSources({
      sources: [page],
      alternatives: [alternative],
      replaced: { identifier: 'part_number', value: 'LM337T', earlier: [examine] },
    })
    assert.strictEqual(summary.conflict, true)
    assert.deepStrictEqual(summary.alternatives, [alternative])
    assert.deepStrictEqual(summary.differing, [examine])
    assert.strictEqual(summary.conflicting, 3)
  })

  test('a later stage replacing an earlier part number with a different one', () => {
    const examine = { value: 'LM317T', stage: 'examine' }
    const summary = summariseSources({
      sources: [page],
      replaced: { identifier: 'part_number', value: 'LM337T', earlier: [examine] },
    })
    assert.strictEqual(summary.conflict, true)
    assert.deepStrictEqual(summary.differing, [examine])
    // Two steps give it differently: the compact chip shows × 2.
    assert.strictEqual(summary.conflicting, 2)
  })

  test('a refinement is not a conflict', () => {
    const cases: [earlier: string, later: string][] = [
      ['1N4148W', '1N4148W-7-F'],
      ['1n4148 w', '1N4148W-7-F'],
      ['1N4148W', '1N4148W'],
      ['１Ｎ４１４８Ｗ', '1N4148W-7-F'],
    ]
    for (const [earlier, later] of cases) {
      const summary = summariseSources({
        sources: [page],
        replaced: { identifier: 'part_number', value: later, earlier: [{ value: earlier }] },
      })
      assert.strictEqual(summary.conflict, false, `${earlier} → ${later}`)
      assert.deepStrictEqual(summary.differing, [], `${earlier} → ${later}`)
    }
  })

  test('a later value that drops a suffix is a conflict', () => {
    const summary = summariseSources({
      sources: [page],
      replaced: {
        identifier: 'part_number',
        value: '1N4148W',
        earlier: [{ value: '1N4148W-7-F' }],
      },
    })
    assert.strictEqual(summary.conflict, true)
  })

  test('only the earlier values that differ are listed', () => {
    const same = { value: '1N4148W', stage: 'examine' }
    const different = { value: '1N914', stage: 'match' }
    const summary = summariseSources({
      sources: [page],
      replaced: { identifier: 'part_number', value: '1N4148W-7-F', earlier: [same, different] },
    })
    assert.strictEqual(summary.conflict, true)
    assert.deepStrictEqual(summary.differing, [different])
  })

  test('manufacturers compare by Match’s company rule', () => {
    const agreeing: [earlier: string, later: string][] = [
      ['Texas Instruments', 'Texas Instruments Inc.'],
      ['texas instruments incorporated', 'Texas Instruments'],
      ['Diodes', 'Diodes Incorporated'],
    ]
    for (const [earlier, later] of agreeing) {
      const summary = summariseSources({
        sources: [page],
        replaced: { identifier: 'company', value: later, earlier: [{ value: earlier }] },
      })
      assert.strictEqual(summary.conflict, false, `${earlier} → ${later}`)
    }
    const summary = summariseSources({
      sources: [page],
      replaced: {
        identifier: 'company',
        value: 'Motorola',
        earlier: [{ value: 'Texas Instruments' }],
      },
    })
    assert.strictEqual(summary.conflict, true)
  })
})
