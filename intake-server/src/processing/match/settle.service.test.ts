import type { CaptureSnapshotDto, MatchDecisionDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { LOT, partCandidate } from '#test/support/match-results.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './outcome.ts'
import { captureTargetOf, outcomeState, outcomeWaits, skippedStages } from './settle.service.ts'

const decided = (decision: MatchDecisionDto) =>
  outcomeRecord(LOT, 1n, { kind: 'decision', decision }, decisionModes(decision, partCandidate()))
const clear = outcomeRecord(LOT, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))
const identifying = outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)

describe('settle.service', () => {
  test('an outcome says what state the lot is in and which stages wait or are skipped', () => {
    assert.deepEqual([clear, decided('add_stock'), identifying].map(outcomeState), [
      'clear',
      'decided',
      'identifying',
    ])
    assert.deepEqual([clear, identifying].map(outcomeWaits), [[], ['images']])
    assert.deepEqual(
      [clear, decided('add_stock'), decided('already_imported'), undefined].map(skippedStages),
      [[], ['research'], ['research', 'images'], []],
    )
  })

  test('only an existing Part chosen in Capture is a target', () => {
    const snapshot = (choice: object) =>
      ({
        lots: [
          { id: LOT, part_subject_id: 'part' },
          { id: 'none', part_subject_id: null },
        ],
        parts: [{ id: 'part', choice }],
      }) as unknown as CaptureSnapshotDto
    const set = snapshot({ mode: 'set', value: { model: 'part', pk: '144' } })

    assert.strictEqual(captureTargetOf(set, LOT), '144')
    assert.isNull(captureTargetOf(set, 'none'))
    assert.isNull(captureTargetOf(snapshot({ mode: 'create', spec: {} }), LOT))
    assert.isNull(captureTargetOf(snapshot({ mode: 'unset' }), LOT))
  })
})
