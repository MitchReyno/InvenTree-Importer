import { assert, test } from 'vitest'
import { validate } from './index.ts'

const id = (n: number) => `0b6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`
const digest = 'a'.repeat(64)
const source = { kind: 'media_version', evidence_id: id(5), version_id: id(6), sha256: digest }
const proposal = {
  schema_version: 'bench-intake-proposal/5',
  subject_id: id(4),
  summary: 'Two full reels visible on the label photo.',
  sources: [source],
  relies_on: { fields: ['quantity'], sources: [source] },
}

test('a session proposal can carry an evidence-bound estimated quantity and tag suggestions', () => {
  validate('ProcessingProposalV5', {
    ...proposal,
    quantity: { value: '40', status: 'estimated' },
    tags: ['smd', '0603'],
  })
  validate('ProcessingProposalV5', proposal)
})

test('a suggestion cannot claim a counted quantity, omit evidence or name a removed version', () => {
  assert.throws(() =>
    validate('ProcessingProposalV5', {
      ...proposal,
      quantity: { value: '40', status: 'counted' },
    }),
  )
  assert.throws(() => validate('ProcessingProposalV5', { ...proposal, sources: [] }))
  const { relies_on: _reliance, ...withoutReliance } = proposal
  for (const version of ['bench-intake-proposal/2', 'bench-intake-proposal/4']) {
    assert.throws(() =>
      validate('ProcessingProposal', { ...withoutReliance, schema_version: version }),
    )
  }
  validate('ProcessingProposal', proposal)
})
