import { valueRef, type RetainedSessionProposalDto } from '@invimport/contracts'
import { examineFacts, examineIdentity, TEST_IDS, testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { factsCitedRefusal, valueRelianceRefusal } from './relied-values.ts'

const LOT = TEST_IDS.lot
const FACTS = testId('b', 1)
const quantity = {
  lot_id: LOT,
  field: 'quantity' as const,
  ref: valueRef(LOT, 'quantity', '10'),
}

const { sources } = examineFacts()
/** An output of this kind about the lot, relying on what is given beside its sources. */
const output = (schema_version: string, relies_on: object) =>
  ({
    schema_version,
    subject_id: LOT,
    summary: 'Ten diodes.',
    sources,
    relies_on: { fields: ['identity'], sources, ...relies_on },
  }) as unknown as RetainedSessionProposalDto

const at = (refusal: ReturnType<typeof valueRelianceRefusal>) =>
  refusal?.listIssues()?.map(({ path, rule }) => `${path} ${rule}`)

describe('the values an output relies on', () => {
  test('only research/1 names any', () => {
    const others = [
      { ...examineFacts(), relies_on: { ...examineFacts().relies_on, values: [quantity] } },
      { ...examineIdentity(), relies_on: { ...examineIdentity().relies_on, values: [quantity] } },
      ...['research-identity/1', 'images/1', 'bench-intake-proposal/5'].map((kind) =>
        output(kind, { values: [quantity] }),
      ),
    ]
    for (const proposal of others) {
      assert.deepEqual(at(valueRelianceRefusal(proposal)), [
        '/proposal/relies_on/values not_allowed',
      ])
    }
    assert.isNull(valueRelianceRefusal(output('research/1', { values: [quantity] })))
    assert.isNull(valueRelianceRefusal(examineFacts()))
  })

  test('are named when it relies on the quantity, and are its own lot’s', () => {
    const fields = ['identity', 'quantity']
    assert.deepEqual(at(valueRelianceRefusal(output('research/1', { fields }))), [
      '/proposal/relies_on/values value_reliance_required',
    ])
    assert.isNull(valueRelianceRefusal(output('research/1', { fields, values: [quantity] })))
    const foreign = { ...quantity, lot_id: testId('1', 9) }
    assert.deepEqual(
      at(valueRelianceRefusal(output('research/1', { values: [quantity, foreign] }))),
      ['/proposal/relies_on/values/1/lot_id not_allowed'],
    )
  })

  test('are never cited through the facts record', () => {
    const relied = [...sources, { kind: 'proposal', proposal_id: FACTS }]
    const refusal = (kind: string, cited: string) =>
      factsCitedRefusal(output(kind, { sources: relied }), new Map([[FACTS, cited]]))
    const place = `/proposal/relies_on/sources/${sources.length} facts_cited`
    assert.deepEqual(at(refusal('research/1', 'examine-facts/1')), [place])
    assert.include(refusal('research/1', 'examine-facts/1')?.message, 'relies_on.values')
    assert.deepEqual(at(refusal('research-identity/1', 'examine-facts/1')), [place])
    assert.isNull(refusal('research/1', 'examine-identity/2'))
  })
})
