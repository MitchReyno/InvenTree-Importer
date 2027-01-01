import { assert, describe, test } from 'vitest'
import type { AgentStock, CaptureSnapshotDto, CaptureStockDetailsDto } from '@invimport/contracts'
import { EMPTY_REVIEW_CONTEXT } from '#/capture/review-context.service.ts'
import {
  reviewVectorSnapshot,
  VECTOR_LOT_A,
  VECTOR_LOT_B,
  VECTOR_PART,
} from '#test/support/review-vectors.ts'
import { materialize, type LotStageInputs } from './model.ts'

const set = <T>(value: T) => ({ mode: 'set' as const, value })

function materialOf(stock?: CaptureStockDetailsDto, agent?: AgentStock) {
  const snapshot: CaptureSnapshotDto = {
    ...structuredClone(reviewVectorSnapshot),
    ...(stock ? { stock } : {}),
  }
  const inputs = new Map<string, LotStageInputs>(
    agent ? [[VECTOR_LOT_A, { images: [], fills: [], stock: agent }]] : [],
  )
  return materialize(
    snapshot,
    [VECTOR_LOT_A, VECTOR_LOT_B],
    new Map(),
    EMPTY_REVIEW_CONTEXT,
    new Set(),
    null,
    inputs,
  )
}
type Material = ReturnType<typeof materialOf>

const digest = (material: Material, id: string) =>
  material.subjects.find((subject) => subject.subjectId === id)!.digest.toString('hex')
const lot = (material: Material, id: string) =>
  material.effects.find((effect) => effect.lot_id === id)!
const own = (stock: Omit<CaptureStockDetailsDto['lots'][number], 'lot_id'>) => ({
  defaults: {},
  lots: [{ lot_id: VECTOR_LOT_A, ...stock }],
})

describe('review of stock details', () => {
  const plain = materialOf()

  test('a changed detail voids the review of its own lot alone', () => {
    const seen = new Set([digest(plain, VECTOR_LOT_A)])
    const changes = [
      { batch: set('9402') },
      { batch: set('9403') },
      { condition: set('damaged' as const) },
      { price: set({ amount: '1', currency: 'AUD' }) },
      { price: set({ amount: '1', currency: 'USD' }) },
      { notes: set('Bent lead') },
      { approximate: set(true as const) },
      { tags: set(['NOS']) },
    ]
    for (const change of changes) {
      const material = materialOf(own(change))
      const changed = digest(material, VECTOR_LOT_A)
      assert.ok(!seen.has(changed), JSON.stringify(change))
      seen.add(changed)
      assert.strictEqual(digest(material, VECTOR_LOT_B), digest(plain, VECTOR_LOT_B))
      assert.strictEqual(digest(material, VECTOR_PART), digest(plain, VECTOR_PART))
    }
  })

  test('a batch default voids the review of every lot that takes it', () => {
    const material = materialOf({
      defaults: { tags: set(['NOS']) },
      lots: [{ lot_id: VECTOR_LOT_B, tags: { mode: 'clear' } }],
    })
    assert.notStrictEqual(digest(material, VECTOR_LOT_A), digest(plain, VECTOR_LOT_A))
    assert.strictEqual(digest(material, VECTOR_LOT_B), digest(plain, VECTOR_LOT_B))
    assert.deepEqual(lot(material, VECTOR_LOT_A).stock_details, { tags: ['NOS'] })
    assert.notProperty(lot(material, VECTOR_LOT_B), 'stock_details')
  })

  test('a newer accepted agent date code voids the review; the operator’s own keeps it', () => {
    const first = materialOf(undefined, { batch: '8231' })
    const newer = materialOf(undefined, { batch: '8232' })
    assert.deepEqual(lot(first, VECTOR_LOT_A).stock_details, { batch: '8231' })
    assert.notStrictEqual(digest(first, VECTOR_LOT_A), digest(newer, VECTOR_LOT_A))
    const held = [
      materialOf(own({ batch: set('9402') }), { batch: '8231' }),
      materialOf(own({ batch: set('9402') }), { batch: '8232' }),
    ]
    assert.strictEqual(digest(held[0]!, VECTOR_LOT_A), digest(held[1]!, VECTOR_LOT_A))
  })

  test('a detail left undecided is shown, and changes no review', () => {
    const material = materialOf(own({ batch: { mode: 'unknown' } }))
    assert.deepEqual(lot(material, VECTOR_LOT_A).stock_details, { not_set: ['batch'] })
    assert.strictEqual(digest(material, VECTOR_LOT_A), digest(plain, VECTOR_LOT_A))
  })

  test('the selection’s own bytes leave details to the lots’ digests, so long notes fit', () => {
    const material = materialOf(own({ notes: set('x'.repeat(8192)) }))
    assert.notInclude(material.bytes.toString('utf8'), 'stock_details')
    assert.isBelow(material.bytes.length, plain.bytes.length + 512)
    assert.notDeepEqual(material.bytes, plain.bytes)
    assert.strictEqual(material.stockDetails.get(VECTOR_LOT_A)!.details!.notes!.length, 8192)
  })
})
