import { valueRef, type ExamineFactsV1Dto } from '@invimport/contracts'
import { examineFacts, testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { FACTS, LOT, lotCapture as capture } from '#test/support/lot-facts.ts'
import { lotValues } from './lot-values.ts'

const latest = (facts: Partial<ExamineFactsV1Dto> = {}) => ({
  id: FACTS,
  messageId: testId('b', 4),
  value: examineFacts(facts),
})

const agent = { kind: 'agent', step: 'examine', proposal_id: FACTS }

describe('lotValues', () => {
  test('Examine’s last record gives what the operator hasn’t, though Review withdraws its count', () => {
    // An agent lot with no estimate of its own is one whose count Review shows as withdrawn.
    const values = lotValues(capture({ mode: 'inherit' }), LOT, latest())
    assert.deepEqual(values.quantity, {
      field: 'quantity',
      value: '10',
      from: agent as never,
      ref: valueRef(LOT, 'quantity', '10'),
    })
    assert.deepEqual(values.packaging, {
      field: 'packaging',
      value: null,
      from: null,
      ref: valueRef(LOT, 'packaging', null),
    })
  })

  test('the operator’s stands over it, under the same reference when it is the same value', () => {
    const [kept, other] = ['10', '480'].map(
      (value) => lotValues(capture({ mode: 'set', value }), LOT, latest()).quantity,
    )
    assert.deepEqual(kept.from, { kind: 'operator', via: 'edit' })
    assert.strictEqual(kept.ref, valueRef(LOT, 'quantity', '10'))
    assert.strictEqual(other.ref, valueRef(LOT, 'quantity', '480'))
  })

  test('are the lot’s own, whatever another lot has', () => {
    const values = lotValues(capture({ mode: 'inherit' }), LOT, undefined)
    assert.deepEqual(
      Object.values(values).map(({ value }) => value),
      [null, null, null, null],
    )
  })
})
