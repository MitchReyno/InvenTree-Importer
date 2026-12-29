import { assert, describe, test } from 'vitest'
import { inInvenTree, madeRecords } from './records-made.ts'
import type { RecordRoundDto } from './round-steps.ts'
import { testId } from './testing/ids.ts'

const [PART, DRAFT] = [testId('a', 1), testId('b', 1)]
const round = (outcome: RecordRoundDto['outcome'], pk?: string): RecordRoundDto => ({
  round_number: '1',
  run_id: testId('c', 1),
  outcome,
  ...(pk ? { pk } : {}),
})

describe('records-made', () => {
  test('a record a round made or kept exists; any other is still new, and says what is known', () => {
    for (const [outcome, state] of [
      ['made', 'exists'],
      ['kept', 'exists'],
      ['gone', 'new'],
      ['unknown', 'new'],
    ] as const) {
      const made = madeRecords([{ kind: 'draft', subject_id: DRAFT, round: round(outcome, '7') }])
      assert.deepEqual(made.read({ kind: 'draft', subject_id: DRAFT }), {
        state,
        made_by: round(outcome, '7'),
      })
    }
    assert.isFalse(inInvenTree(null))
  })

  test('a round counts only for the record it is of', () => {
    const made = madeRecords([
      { kind: 'part', subject_id: PART, round: round('made', '7') },
      { kind: 'parameter', subject_id: PART, template: '11', round: round('made', '8') },
    ])
    assert.isTrue(made.has({ kind: 'part', subject_id: PART }))
    assert.isTrue(made.has({ kind: 'parameter', subject_id: PART, template: '11' }))
    for (const other of [
      { kind: 'part', subject_id: DRAFT },
      { kind: 'supplier_part', subject_id: PART },
      { kind: 'parameter', subject_id: PART, template: '12' },
    ] as const) {
      assert.deepEqual(made.read(other), { state: 'new' })
    }
  })
})
