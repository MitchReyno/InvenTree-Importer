import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { citedPhoto, H, researchBriefEntries } from '#/test/session-history'
import { BriefIdentities } from './BriefIdentities'

test('an identity shows as Examine published it, marked when it is stale', () => {
  const identity = researchBriefEntries().find((entry) => entry.kind === 'identity')!
  const reading = { kind: 'evidence_observation', evidence_observation_id: H.observation } as const
  const view = viewOf(
    identity,
    { ...identity, proposal_id: H.part, stale: true },
    {
      kind: 'facts',
      proposal_id: H.observation2,
      stale: false,
      proposal: {
        schema_version: 'examine-facts/1',
        subject_id: H.lot,
        summary: 'Ten on cut tape',
        sources: [citedPhoto],
        relies_on: { fields: ['quantity'], sources: [{ ...reading, revision: '2' }] },
        quantity: { value: '10', basis: 'By eye', confidence: 'medium', sources: [reading] },
      },
    },
  )
  render(<BriefIdentities view={view} />)

  expect(screen.getByRole('list', { name: 'Examine’s identity' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'ATmega328P-AU',
    'ATmega328P-AU · stale',
    'Facts: Ten on cut tape',
  ])
})

test('a brief with none has no such section', () => {
  const { container } = render(<BriefIdentities view={viewOf()} />)
  expect(container).toBeEmptyDOMElement()
})
