import { createHash } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import type { ManualMaterial, SubjectDependency } from '#/review/model.ts'
import { operatorImpact, type ImpactInput } from './impact.service.ts'
import type { BatchDependencies } from './review-state.service.ts'

/** Lot → its own and its Part's facts, as `batchDependencies` keys them. */
function dependencies(lots: Record<string, Record<string, string>>): BatchDependencies {
  const result: BatchDependencies = { lots: new Map(), subjects: new Map() }
  for (const [lotId, facts] of Object.entries(lots)) {
    const subjects = Object.entries(facts).map(([subjectId, text]): SubjectDependency => {
      const bytes = Buffer.from(text)
      const digest = createHash('sha256').update(bytes).digest()
      return { subjectId, bytes, digest, factDigest: digest }
    })
    result.lots.set(lotId, { lotId, material: { subjects } as unknown as ManualMaterial })
    for (const subject of subjects) {
      result.subjects.set(subject.subjectId, subject)
    }
  }
  return result
}

const before = dependencies({
  lot_b: { lot_b: 'b', part_1: 'p1' },
  lot_a: { lot_a: 'a', part_1: 'p1' },
  lot_c: { lot_c: 'c', part_2: 'p2' },
})

const impact = (input: Partial<ImpactInput>) =>
  operatorImpact({
    before,
    after: before,
    reviews: new Map(),
    preparationsBefore: new Map(),
    preparationsAfter: new Map(),
    retiredLotIds: [],
    createdLots: [],
    createdPart: null,
    ...input,
  })

const reviewed = new Map([
  ['lot_a', [Buffer.from('a')]],
  ['lot_b', [Buffer.from('older')]],
  ['part_1', [Buffer.from('p1')]],
  ['part_2', [Buffer.from('p2')]],
])

describe('impact.service', () => {
  test('a command that changes no facts has no impact', () => {
    assert.deepEqual(impact({ reviews: reviewed, preparationsBefore: new Map([['x', false]]) }), {
      invalidated_review_subject_ids: [],
      affected_lot_ids: [],
      affected_part_ids: [],
      stale_preparation_ids: [],
      retired_lot_ids: [],
      created_lots: [],
      created_part: null,
    })
  })

  test('only a current review is invalidated; a changed or removed subject is affected', () => {
    const after = dependencies({
      lot_a: { lot_a: 'a2', part_1: 'p1b' },
      lot_b: { lot_b: 'b2', part_1: 'p1b' },
    })
    const result = impact({ after, reviews: reviewed })

    // lot_b's review was already out of date, so this command does not invalidate it.
    assert.deepEqual(result.invalidated_review_subject_ids, ['lot_a', 'part_1', 'part_2'])
    assert.deepEqual(result.affected_lot_ids, ['lot_a', 'lot_b', 'lot_c'])
    assert.deepEqual(result.affected_part_ids, ['part_1', 'part_2'])
  })

  test('a subject the command creates is not an effect on one that was there', () => {
    const after = dependencies({
      lot_a: { lot_a: 'a', part_1: 'p1' },
      lot_b: { lot_b: 'b', part_1: 'p1' },
      lot_c: { lot_c: 'c', part_2: 'p2' },
      lot_new: { lot_new: 'n', part_new: 'pn' },
    })
    const result = impact({ after })

    assert.deepEqual(result.affected_lot_ids, [])
    assert.deepEqual(result.affected_part_ids, [])
  })

  test('a preparation turns stale only when it was current before', () => {
    const result = impact({
      preparationsBefore: new Map([
        ['kept', true],
        ['changed', true],
        ['gone', true],
        ['already', false],
      ]),
      preparationsAfter: new Map([
        ['kept', true],
        ['changed', false],
        ['already', false],
      ]),
    })

    assert.deepEqual(result.stale_preparation_ids, ['changed', 'gone'])
  })

  test('retired lots are sorted without changing the caller, and created ones passed on', () => {
    const retiredLotIds = ['lot_z', 'lot_a']
    const createdLots = [{ lot_id: 'lot_n', label: 'New' }]
    const createdPart = { part_id: 'part_n', label: 'Part' }
    const result = impact({ retiredLotIds, createdLots, createdPart })

    assert.deepEqual(result.retired_lot_ids, ['lot_a', 'lot_z'])
    assert.deepEqual(retiredLotIds, ['lot_z', 'lot_a'])
    assert.deepEqual(result.created_lots, createdLots)
    assert.deepEqual(result.created_part, createdPart)
  })
})
