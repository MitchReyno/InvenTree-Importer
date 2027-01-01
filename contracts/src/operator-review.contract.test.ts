import { assert, describe, test } from 'vitest'
import { conforms } from './index.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const { actor, lot } = TEST_IDS
const lots = (count: number) => Array.from({ length: count }, (_, n) => testId('a', n + 1))
const ISSUE = {
  code: 'low_confidence',
  severity: 'warning',
  message: 'Examine was not sure of this',
  subject_id: lot,
  lot_id: lot,
  run_id: null,
  dependency_digest: 'a'.repeat(64),
  disposition: null,
}

describe('operator-review', () => {
  test('an issue is dismissed with a reason that says something', () => {
    const disposition = { id: testId('8', 1), actor_id: actor, created_at: '2026-11-24T00:00:00Z' }
    const issue = (reason?: string) =>
      conforms('OperatorIssue', {
        ...ISSUE,
        disposition: reason === undefined ? null : { ...disposition, reason },
      })
    const dismissal = (reason: string) =>
      conforms('IssueDisposition', {
        expected_batch_revision: '2',
        subject_id: lot,
        code: 'low_confidence',
        dependency_digest: 'a'.repeat(64),
        reason,
      })

    assert.isTrue(issue())
    for (const given of [issue, dismissal]) {
      assert.isTrue(given('Counted twice'))
      assert.isFalse(given(' '))
      assert.isFalse(given(''))
    }
  })

  test('a bulk edit changes something, on lots named once', () => {
    const edit = (change: object, lot_ids: string[] = [lot]) =>
      conforms('BulkEdit', { expected_revision: '2', preview: true, lot_ids, change })
    const quantity = { mode: 'set', value: '5' }

    assert.isTrue(edit({ quantity }))
    assert.isTrue(edit({ quantity, location: { mode: 'inherit' } }))
    assert.isFalse(edit({}))
    assert.isFalse(edit({ label: 'Packet B' }))
    assert.isFalse(edit({ quantity }, []))
    assert.isFalse(edit({ quantity }, [lot, lot]))
    assert.isTrue(edit({ quantity }, lots(100)))
    assert.isFalse(edit({ quantity }, lots(101)))
  })

  test('a command is applied with what its preview said, which a preview can’t give', () => {
    const previewed = {
      invalidated_review_subject_ids: [],
      affected_lot_ids: [lot],
      affected_part_ids: [],
      stale_preparation_ids: [],
      retired_lot_ids: [],
      created_lots: [],
      created_part: null,
    }
    const quantity = { mode: 'set', value: '5' }
    const destination = { kind: 'none' }
    for (const [schema, command] of [
      ['BulkEdit', { lot_ids: [lot], change: { quantity } }],
      ['Restructure', { change: { kind: 'move_lots', lot_ids: [lot], destination } }],
    ] as const) {
      const sent = (form: object) =>
        conforms(schema, { expected_revision: '2', ...command, ...form })
      assert.isTrue(sent({ preview: true }))
      assert.isTrue(sent({ preview: false, previewed }))
      assert.isFalse(sent({ preview: false }))
      assert.isFalse(sent({ preview: true, previewed }))
    }
  })

  describe('a restructure', () => {
    const restructure = (change: object) =>
      conforms('Restructure', { expected_revision: '2', preview: true, change })

    test('splits a lot into two to ten', () => {
      const split = (count: number) =>
        restructure({
          kind: 'split_lot',
          lot_id: lot,
          children: Array.from({ length: count }, () => ({ label: 'Half', quantity: '5' })),
        })

      assert.deepEqual([1, 2, 10, 11].map(split), [false, true, true, false])
    })

    test('merges two to ten lots, once the operator says they are one thing', () => {
      const merge = (lot_ids: string[], confirmed: boolean) =>
        restructure({
          kind: 'merge_lots',
          lot_ids,
          label: 'Reel',
          quantity: '10',
          part_subject_id: null,
          confirm_same_physical_contribution: confirmed,
        })

      assert.isTrue(merge(lots(2), true))
      assert.isFalse(merge(lots(2), false))
      assert.isFalse(merge(lots(1), true))
      assert.isTrue(merge(lots(10), true))
      assert.isFalse(merge(lots(11), true))
    })

    test('moves lots to a Part, a new one or none', () => {
      const move = (destination: object) =>
        restructure({ kind: 'move_lots', lot_ids: [lot], destination })

      assert.isTrue(move({ kind: 'existing', part_subject_id: testId('b', 1) }))
      assert.isTrue(move({ kind: 'new', label: 'LM358N' }))
      assert.isTrue(move({ kind: 'none' }))
      assert.isFalse(move({ kind: 'existing' }))
      assert.isFalse(move({ kind: 'new' }))
    })
  })

  test('a preview’s new lots have no ID yet', () => {
    const result = (status: string, lot_id: string | null) =>
      conforms('RestructureResult', {
        status,
        revision: '2',
        impact: {
          invalidated_review_subject_ids: [],
          affected_lot_ids: [],
          affected_part_ids: [],
          stale_preparation_ids: [],
          retired_lot_ids: [lot],
          created_lots: [{ lot_id, label: 'Half' }],
          created_part: null,
        },
      })

    assert.isTrue(result('previewed', null))
    assert.isTrue(result('applied', testId('a', 1)))
    assert.isFalse(result('previewed', ''))
  })
})
