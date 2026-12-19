import { assert, test } from 'vitest'
import { examineFacts, examineIdentity } from './processing.ts'
import { TEST_IDS } from './ids.ts'

test('the Examine builders give the default lot an identity and a facts record', () => {
  const identity = examineIdentity()
  assert.strictEqual(identity.schema_version, 'examine-identity/2')
  assert.strictEqual(identity.subject_id, TEST_IDS.lot)
  assert.deepStrictEqual(identity.relies_on.fields, ['identity'])
  assert.strictEqual(identity.candidates[0]?.confidence, 'high')

  const facts = examineFacts()
  assert.strictEqual(facts.schema_version, 'examine-facts/1')
  assert.strictEqual(facts.subject_id, TEST_IDS.lot)
  assert.deepStrictEqual(facts.relies_on.fields, ['quantity'])
  for (const record of [identity, facts]) {
    assert.deepInclude(record.relies_on.sources, {
      kind: 'observation_set',
      lot_id: TEST_IDS.lot,
      version: '1',
    })
  }
  assert.deepStrictEqual(facts.quantity, {
    value: '10',
    basis: 'Counted in the photo.',
    confidence: 'high',
    sources: [{ kind: 'media_version', version_id: TEST_IDS.version }],
  })
})

test('an Examine builder takes overrides and refuses one its kind does not hold', () => {
  const facts = examineFacts({ condition: { value: 'new, unused', confidence: 'medium' } })
  assert.deepStrictEqual(facts.condition, { value: 'new, unused', confidence: 'medium' })
  assert.throws(
    () => examineFacts({ maker: 'TI' } as never),
    /ExamineFactsV1 refuses the built value/u,
  )
  assert.throws(
    () => examineIdentity({ quantity: { value: '1', basis: 'x' } } as never),
    /ExamineIdentityV2 refuses the built value/u,
  )
})

test('each Examine builder call gives its own objects', () => {
  const first = examineIdentity()
  for (const source of [...first.sources, ...first.relies_on.sources]) {
    Object.assign(source, { version_id: 'changed', version: '9' })
  }
  Object.assign(first.candidates[0]?.sources[0] ?? {}, { version_id: 'changed' })
  const facts = examineFacts()
  assert.deepStrictEqual(facts.relies_on.sources, examineFacts().relies_on.sources)
  assert.notInclude(JSON.stringify([facts, examineIdentity()]), 'changed')
})
