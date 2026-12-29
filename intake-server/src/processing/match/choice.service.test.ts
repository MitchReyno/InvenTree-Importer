import type { CaptureSnapshotDto } from '@invimport/contracts'
import { EMPTY_CAPTURE, OPERATOR_LOT, testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { LOT } from '#test/support/match-results.ts'
import { chosenPartPk } from './choice.service.ts'

const CONTEXT = testId('d', 1)
const config = { targetContextId: CONTEXT } as ProcessingConfig

function chosen(value: object, lot: object = {}, mode = 'set') {
  const snapshot = {
    ...EMPTY_CAPTURE,
    lots: [{ ...OPERATOR_LOT, id: LOT, part_subject_id: 'part', ...lot }],
    parts: [
      {
        id: 'part',
        choice: { mode, value: { model: 'part', pk: '144', target_context_id: CONTEXT, ...value } },
      },
    ],
  } as unknown as CaptureSnapshotDto
  return chosenPartPk(snapshot, snapshot.lots[0]!, config)
}

describe('choice.service', () => {
  test("an operator's lot decides by the existing Part it selects in this server", () => {
    assert.strictEqual(chosen({}), '144')
    assert.isUndefined(chosen({ target_context_id: testId('d', 2) }))
    assert.isUndefined(chosen({ model: 'company' }))
    assert.isUndefined(chosen({}, {}, 'create'))
    assert.isUndefined(chosen({}, { part_subject_id: null }))
  })

  test("Examine's lots are matched, not decided by a choice", () => {
    assert.isUndefined(chosen({}, { origin: 'agent' }))
    assert.isUndefined(chosen({}, { evidence_observation_ids: ['reading'] }))
  })
})
