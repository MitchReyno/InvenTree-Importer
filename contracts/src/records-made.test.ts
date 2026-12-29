import { assert, describe, test } from 'vitest'
import { inInvenTree, madeRecords } from './records-made.ts'
import type { CapturePartSpecDto } from './capture-catalogue.ts'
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

  test('a Part, or what was made with it, that has changed since says so', () => {
    const company = { observation_id: testId('d', 1), pk: '5' }
    const approved = {
      name: 'NE555',
      category: { observation_id: testId('d', 2), pk: '9' },
      tags: [],
      parameters: [{ template: { observation_id: testId('d', 3), pk: '11' }, value: '5 V' }],
      manufacturer: { company, mpn: 'NE555P' },
      supplier: null,
    } as unknown as CapturePartSpecDto
    const own = { subject_id: PART, approved, round: round('made', '7') }
    const parameter = { kind: 'parameter', subject_id: PART, template: '11' } as const
    const made = madeRecords([
      { ...own, kind: 'part' },
      { ...own, kind: 'manufacturer_part' },
      { ...own, ...parameter },
    ])
    const changes = (spec: CapturePartSpecDto, complete = true) =>
      [
        { kind: 'part', subject_id: PART } as const,
        { kind: 'manufacturer_part', subject_id: PART } as const,
        parameter,
      ].map((record) => {
        const { made_by } = made.read(record, { spec, complete })
        return made_by!.made_as ?? made_by!.changed_since ?? false
      })

    assert.deepEqual(changes(approved), [false, false, false])
    assert.deepEqual(changes({ ...approved, name: 'LM555' }), ['NE555', false, false])
    const revalued = {
      ...approved,
      parameters: [{ ...approved.parameters[0]!, value: '12 V' }],
    }
    assert.deepEqual(changes(revalued), [true, false, true])
    // The round held it as InvenTree stores it.
    assert.deepEqual(changes({ ...approved, name: 'NE555\u00a0' }), [false, false, false])
    // Without the agents' values, one the Part lacks may only be unread.
    const unread = { ...approved, manufacturer: null, parameters: [] }
    assert.isFalse(changes(unread, false)[0])
    assert.strictEqual(changes({ ...unread, name: 'LM555' }, false)[0], 'NE555')
  })
})
