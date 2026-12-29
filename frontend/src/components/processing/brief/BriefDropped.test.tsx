import { screen } from '@testing-library/react'
import type { BriefEntryDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { viewOf } from '#/test/brief'
import { render } from '#/test/render'
import { citedPhoto, H } from '#/test/session-history'
import { BriefDropped } from './BriefDropped'

type Dropped = Extract<BriefEntryDto, { kind: 'dropped_amendment' }>

const dropped: Dropped = {
  kind: 'dropped_amendment',
  use: 'context_only',
  lot_id: H.lot,
  proposal_id: H.part,
  stale_reason: 'answer_received',
  fields: ['mpn'],
  proposal: {
    schema_version: 'research-identity/1',
    subject_id: H.lot,
    summary: 'The reel is a 1N4148W-7-F',
    sources: [citedPhoto],
    relies_on: { fields: ['identity', 'research'], sources: [citedPhoto] },
    resolution: 'resolved',
    mpn: '1N4148W-7-F',
    mpn_evidence: { confidence: 'high', sources: [citedPhoto] },
  },
}

test('an amendment the identity lost shows what it said, unless its evidence was deleted', () => {
  const gone: Dropped = {
    ...dropped,
    proposal_id: H.observation2,
    stale_reason: 'evidence_removed',
    proposal: null,
  }
  render(<BriefDropped view={viewOf(dropped, gone)} />)

  expect(screen.getByRole('list', { name: 'No longer in the identity' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'The reel is a 1N4148W-7-F · stale',
    'An amendment whose evidence was deleted · stale',
  ])
})

test('a brief with none has no such section', () => {
  const { container } = render(<BriefDropped view={viewOf()} />)
  expect(container).toBeEmptyDOMElement()
})
