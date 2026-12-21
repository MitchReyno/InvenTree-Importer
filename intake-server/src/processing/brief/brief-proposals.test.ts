import { assert, describe, test } from 'vitest'
import { factsProposal, identityProposal } from './brief-proposals.ts'

const id = (n: number) => `4d9e3f62-7f4c-4a0d-9e33-${n.toString(16).padStart(12, '0')}`
const photo = {
  kind: 'media_version',
  evidence_id: id(1),
  version_id: id(2),
  sha256: 'b'.repeat(64),
}
const base = {
  subject_id: id(3),
  summary: 'Read the label.',
  sources: [photo],
  relies_on: { fields: ['identity'], sources: [photo] },
}
const identity = {
  ...base,
  schema_version: 'examine-identity/2',
  markings: [{ observation_id: id(4), text: ['LM317T'] }],
  candidates: [],
}
const amendment = { ...base, schema_version: 'research-identity/1', resolution: 'unresolved' }
const facts = {
  ...base,
  schema_version: 'examine-facts/1',
  relies_on: { fields: ['quantity'], sources: [photo] },
  condition: { value: 'new', confidence: 'medium' },
}

describe('brief proposals', () => {
  test('an identity entry holds Examine’s identity or a Research amendment, as published', () => {
    assert.strictEqual<unknown>(identityProposal(identity), identity)
    assert.strictEqual<unknown>(identityProposal(amendment), amendment)
    assert.throws(() => identityProposal(facts), /invalid_contract/u)
  })

  test('a facts entry holds Examine’s facts record only', () => {
    assert.strictEqual<unknown>(factsProposal(facts), facts)
    assert.throws(() => factsProposal(identity), /invalid_contract/u)
    assert.throws(
      () => factsProposal({ ...facts, condition: { value: 'new' } }),
      /invalid_contract/u,
    )
  })
})
