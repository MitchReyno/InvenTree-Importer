import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import { LotRound, PlannedRound } from './round-steps.ts'

const ROUND = {
  round_number: '2',
  run_id: '00000000-0000-4000-8000-000000000001',
  outcome: 'not_made',
}

describe('round-steps', () => {
  test('a lot’s round names why nothing was made, and the step that ruled it out', () => {
    const lot = {
      ...ROUND,
      live: false,
      ruled_out_by: { kind: 'create_part', rejected: true, refused_fields: ['name'] },
    }
    assert.isTrue(Value.Check(LotRound, lot))
    assert.isTrue(Value.Check(LotRound, { ...lot, run_id: null }))
    assert.isFalse(Value.Check(LotRound, { ...lot, live: undefined }))
    assert.isFalse(Value.Check(LotRound, { ...lot, refused_fields: ['Not a field'] }))
    assert.isFalse(Value.Check(LotRound, { ...lot, outcome: 'refused' }))
  })

  test('a planned step gives its value, and is never said to be not confirmed since', () => {
    const planned = { ...ROUND, planned: '4.7 kΩ' }
    assert.isTrue(Value.Check(PlannedRound, planned))
    assert.isTrue(Value.Check(PlannedRound, { ...planned, confirmed_since: true }))
    assert.isFalse(Value.Check(PlannedRound, { ...planned, confirmed_since: false }))
    assert.isFalse(Value.Check(PlannedRound, { ...planned, live: true }))
  })
})
