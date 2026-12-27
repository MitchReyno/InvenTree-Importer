import { conforms, valueRef } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { FACTS, factsRoute, LOT, lotCapture, lotFacts } from '#test/support/lot-facts.ts'
import { briefValues } from './brief-values.service.ts'

const binding = {
  actorId: testId('d', 1),
  targetId: testId('d', 2),
  targetContextId: testId('d', 3),
}

/** A facts record that is current, and settings never saved. */
const CURRENT = [
  { match: 'AS stale', reply: () => [{ id: FACTS, stale: false }] },
  { match: 'WITH RECURSIVE', reply: () => [] },
  { match: 'agent_settings', reply: () => [] },
]

/** Whether a brief may hold the entry, as `BriefValuesEntry` has it. */
const briefTakes = (entry: object) =>
  conforms('BriefPage', {
    schema_version: 'bench-intake-brief-page/1',
    index: 1,
    entries: [entry],
  })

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

  describe('Examine’s value the operator’s setting keeps out of use', () => {
    const torn = { determined: false as const, why: 'The label is torn.' }
    const bag = { kind: 'bag' as const, seal: 'opened' as const }
    const defaults = { packaging: { mode: 'unset' as const } }
    const undecided = { defaults, lots: [{ lot_id: LOT, packaging: { mode: 'unknown' as const } }] }
    const cases = [
      ['a quantity not selected', 0, lotFacts(), '10'],
      [
        'a quantity not selected nor determined',
        0,
        lotFacts({ quantity: torn }),
        { unknown: true },
      ],
      [
        'packaging merged lots disagree on',
        1,
        lotFacts({ packaging: { value: bag, confidence: 'high' } }),
        bag,
      ],
      [
        'packaging merged lots disagree on, not determined',
        1,
        lotFacts({ packaging: torn }),
        { unknown: true },
      ],
    ] as const

    for (const [name, slot, facts, value] of cases) {
      test(`is blank: ${name}`, async () => {
        const capture = lotCapture({ mode: 'unset' }, undecided as never)
        const { pool } = fakePool([factsRoute(facts), ...CURRENT])
        const entry = await briefValues(await pool.connect(), binding, capture, LOT)
        assert.isTrue(briefTakes(entry), JSON.stringify(entry.values[slot]))
        assert.deepInclude(entry.values[slot] as object, { value, used: 'blank' })
      })
    }
  })
})
