import { screen } from '@testing-library/react'
import type { BriefEntryDto } from '@invimport/contracts'
import { expect, test } from 'vitest'
import { briefLot, viewOf } from '#/test/brief'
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
  fields: ['mpn', 'manufacturer'],
  proposal: {
    schema_version: 'research-identity/1',
    subject_id: H.lot,
    summary: 'Read the reel’s label',
    sources: [citedPhoto],
    relies_on: { fields: ['identity', 'research'], sources: [citedPhoto] },
    resolution: 'resolved',
    mpn: '1N4148W-7-F',
    mpn_evidence: { confidence: 'high', sources: [citedPhoto] },
    manufacturer: 'Diodes Inc.',
    manufacturer_evidence: { confidence: 'high', sources: [citedPhoto] },
  },
  withheld: null,
}

test('an amendment the identity lost shows what it said, or which fields it gave and why that is left out', () => {
  const gone: Dropped = {
    ...dropped,
    proposal_id: H.observation2,
    stale_reason: 'evidence_removed',
    fields: ['mpn'],
    proposal: null,
    withheld: 'evidence_deleted',
  }
  const unchecked: Dropped = {
    ...gone,
    lot_id: H.otherLot,
    proposal_id: H.observation,
    stale_reason: 'lot_regrouped',
    fields: ['mpn', 'manufacturer'],
    withheld: 'evidence_unchecked',
  }
  render(
    <BriefDropped
      view={viewOf(briefLot({ lot_id: H.otherLot, label: 'Packet B' }), dropped, gone, unchecked)}
      lotId={H.lot}
    />,
  )

  expect(screen.getByRole('list', { name: 'No longer in the identity' })).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'This lot · Read the reel’s label (MPN 1N4148W-7-F, manufacturer Diodes Inc.) · stale because an answer changed what it relied on',
    'This lot · An amendment to MPN. What it said is left out because its evidence was deleted · stale because evidence it cited was deleted or left the lot',
    'Packet B · An amendment to MPN, manufacturer. What it said is left out because its evidence couldn’t be fully checked · stale because the lot was regrouped',
  ])
})

test('an amendment of only match notes shows its summary, under a lot the brief may not list', () => {
  const { summary, sources, relies_on, resolution } = dropped.proposal!
  const notes: Dropped = {
    ...dropped,
    lot_id: H.otherLot,
    fields: ['match_notes'],
    proposal: {
      schema_version: 'research-identity/1',
      subject_id: H.otherLot,
      summary,
      sources,
      relies_on,
      resolution,
      match_notes: [{ kind: 'alias', text: 'Older marking 1N914' }],
    },
  }
  const withheld: Dropped = {
    ...notes,
    proposal_id: H.observation,
    proposal: null,
    withheld: 'evidence_unchecked',
  }
  render(<BriefDropped view={viewOf(notes, withheld)} lotId={H.lot} />)

  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'A lot · Read the reel’s label · stale because an answer changed what it relied on',
    'A lot · An amendment to notes for matching. What it said is left out because its evidence couldn’t be fully checked · stale because an answer changed what it relied on',
  ])
})

test('a brief with none has no such section', () => {
  const { container } = render(<BriefDropped view={viewOf()} lotId={null} />)
  expect(container).toBeEmptyDOMElement()
})
