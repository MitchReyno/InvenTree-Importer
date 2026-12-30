import { assert, describe, test } from 'vitest'
import { sameBoughtAsBasis, type BoughtAsBasisDto } from './bought-as.ts'

const DRAFT = '00000000-0000-4000-8000-000000000003'

describe('bought-as', () => {
  const basis: BoughtAsBasisDto = {
    part: { pk: '81' },
    supplier: { pk: '72' },
    numbers: ['CUT-1', 'H-2'],
  }
  const counts = (changed: Partial<BoughtAsBasisDto>) =>
    sameBoughtAsBasis(basis, { ...basis, ...changed })

  test('a choice counts for the same Part, supplier and numbers, in any order and case', () => {
    assert.isTrue(counts({}))
    assert.isTrue(counts({ numbers: ['h-2', 'cut -1'] }))
  })

  test('it stops counting once any of them is another', () => {
    assert.isFalse(counts({ part: { pk: '82' } }))
    assert.isFalse(counts({ part: { part_subject_id: DRAFT } }))
    assert.isFalse(counts({ supplier: { pk: '9' } }))
    assert.isFalse(counts({ supplier: { draft_id: DRAFT } }))
    assert.isFalse(counts({ numbers: ['CUT-1'] }))
    assert.isFalse(counts({ numbers: ['CUT-1', 'H-2', 'R-3'] }))
    assert.isFalse(counts({ numbers: [] }))
  })
})
