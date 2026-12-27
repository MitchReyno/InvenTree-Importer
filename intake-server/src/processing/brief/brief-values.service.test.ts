import { valueRef } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { FACTS, factsRoute, LOT, lotCapture } from '#test/support/lot-facts.ts'
import { briefValues } from './brief-values.service.ts'

const binding = {
  actorId: testId('d', 1),
  targetId: testId('d', 2),
  targetContextId: testId('d', 3),
}

/** The lot's quantity as the entry gives it, its facts record current or stale. */
async function quantity(own: Parameters<typeof lotCapture>[0], stale: boolean) {
  const { pool } = fakePool([
    factsRoute(),
    { match: 'AS stale', reply: () => [{ id: FACTS, stale }] },
    { match: 'WITH RECURSIVE', reply: () => [] },
    { match: 'agent_settings', reply: () => [] },
  ])
  const entry = await briefValues(await pool.connect(), binding, lotCapture(own), LOT)
  return entry.values[0] as object
}

describe('brief-values.service', () => {
  test('a count no longer used keeps its value and reference, given as blank', async () => {
    const from = { kind: 'agent', stage: 'examine', proposal_id: FACTS }
    const ref = valueRef(LOT, 'quantity', '10')
    assert.deepEqual(await quantity({ mode: 'inherit' }, true), {
      field: 'quantity',
      value: '10',
      from,
      used: 'blank',
      ref,
    })
  })

  test('the operator’s is accepted, whatever became of the record', async () => {
    for (const stale of [true, false]) {
      assert.deepEqual(await quantity({ mode: 'set', value: '480' }, stale), {
        field: 'quantity',
        value: '480',
        from: { kind: 'operator' },
        used: 'accepted',
        ref: valueRef(LOT, 'quantity', '480'),
      })
    }
  })
})
