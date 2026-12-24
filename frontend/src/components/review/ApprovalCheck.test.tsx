import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ManualIssueDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import {
  BATCH_ID,
  DRAFTS,
  LOT,
  PART,
  catalogueBatch,
  catalogueIssues,
  priorDraftIssues,
  refusedText,
  valueIssue,
} from '#/components/changes/fixtures/catalogue-round'
import {
  BATCH_ID as PART_BATCH,
  PART as EXISTING_PART,
  partBatch,
  partIssues,
} from '#/components/changes/fixtures/existing-part-round'
import { ApprovalCheck } from './ApprovalCheck'

const issue = (code: string, message: string, lot: string | null = IDENTITY_IDS.lot) =>
  ({ code, message, lot_id: lot, run_id: null }) satisfies ManualIssueDto

const show = (...issues: ManualIssueDto[]) =>
  render(<ApprovalCheck batch={identityBatch()} issues={issues} />)

describe('ApprovalCheck', () => {
  it('lists each lot’s issues in sentences, with Answer or Review values on its record', () => {
    show(
      issue('field_unanswered', 'Answer the question about this lot’s quantity.'),
      issue('value_unconfirmed', 'Confirm or replace the lot’s unconfirmed condition.'),
    )
    expect(screen.getByRole('heading', { name: '1 lot can’t be approved yet' })).toBeVisible()
    const lot = within(screen.getByRole('region', { name: 'LED 0603 red' }))
    expect(lot.getByText('2 to settle')).toBeVisible()
    expect(lot.getByText('Answer the question about this lot’s quantity.')).toBeVisible()
    const record = expect.stringContaining(`/review/records/stock_item/${IDENTITY_IDS.lot}`)
    expect(lot.getByRole('link', { name: 'Answer' })).toHaveAttribute('href', record)
    expect(lot.getByRole('link', { name: 'Review values' })).toHaveAttribute('href', record)
  })

  it('opens the lot for any other issue, and names the batch for one with no lot', () => {
    show(
      issue('location_required', 'Choose a location.'),
      issue('target_unavailable', 'InvenTree could not be read.', null),
    )
    expect(
      within(screen.getByRole('region', { name: 'LED 0603 red' })).getByRole('link', {
        name: 'Open lot',
      }),
    ).toHaveAttribute('href', expect.stringContaining(`/review/lots/${IDENTITY_IDS.lot}`))
    const batch = within(screen.getByRole('region', { name: 'Batch' }))
    expect(batch.getByText('InvenTree could not be read.')).toBeVisible()
    expect(batch.queryByRole('link')).toBeNull()
  })

  it('opens the draft an issue is about, and names a template link’s two records', () => {
    render(<ApprovalCheck batch={catalogueBatch} issues={catalogueIssues} refused />)
    const [memory, link] = screen.getAllByRole('listitem')
    expect(memory).toHaveTextContent('it already has this record “Memory”. Use it instead.')
    expect(within(memory).getByRole('link', { name: 'Open draft' })).toHaveAttribute(
      'href',
      `#${BATCH_ID}/review/records/category/${encodeURIComponent(`draft:${DRAFTS.memory}`)}`,
    )
    expect(link).toHaveTextContent('Use it instead. The link is Supply voltage in EPROM.')
    expect(within(link).getByRole('link', { name: 'Open draft' })).toHaveAttribute(
      'href',
      expect.stringContaining('/review/records/parameter_template/draft'),
    )
  })

  it('a draft InvenTree would refuse opens in Review, and a retired one opens its lot', () => {
    const { batch, issue: refused } = refusedText
    const { unmount } = render(<ApprovalCheck batch={batch} issues={[refused]} />)
    expect(screen.getByRole('listitem')).toHaveTextContent('its name would be read as HTML')
    expect(screen.getByRole('link', { name: 'Open draft' })).toHaveAttribute(
      'href',
      expect.stringContaining('/review/records/company/draft'),
    )
    unmount()
    render(<ApprovalCheck batch={{ ...batch, catalogue_drafts: [] }} issues={[refused]} />)
    expect(screen.getByRole('link', { name: 'Open lot' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/review/lots/${LOT}`),
    )
  })

  it('a value outside its new parameter’s choices opens the draft or the Part', () => {
    render(<ApprovalCheck batch={catalogueBatch} issues={[valueIssue]} />)
    const item = within(screen.getByRole('listitem'))
    expect(item.getByRole('link', { name: 'Open draft' })).toHaveAttribute(
      'href',
      expect.stringContaining('/review/records/parameter_template/draft'),
    )
    expect(item.getByRole('link', { name: 'Open Part' })).toHaveAttribute(
      'href',
      `#${BATCH_ID}/review/records/part/${PART}`,
    )
  })

  it('a draft an earlier round used opens in Review', () => {
    render(<ApprovalCheck batch={catalogueBatch} issues={priorDraftIssues} refused />)
    expect(screen.getAllByRole('link', { name: 'Open draft' })).toHaveLength(2)
    expect(screen.queryByRole('link', { name: 'Open lot' })).not.toBeInTheDocument()
  })

  it('before new catalogue records can be created, says why the lot can’t be approved', () => {
    // `intake-server/src/review/model.ts` blocks the lot under every capability before `/5`.
    const message = 'This Part uses a new catalogue record, which this deployment can’t create yet.'
    render(
      <ApprovalCheck
        batch={catalogueBatch}
        issues={[{ code: 'catalogue_draft_unplanned', message, lot_id: LOT, run_id: null }]}
      />,
    )
    expect(screen.getByText(message)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Open lot' })).toBeVisible()
  })

  it('takes an agent’s question or problem to its line on the lot', () => {
    show(
      issue('question_unanswered', 'Answer every agent question that holds this lot’s approval.'),
      issue('agent_problem_open', 'Resolve every problem agents flagged on this lot.'),
    )
    const lot = within(screen.getByRole('region', { name: 'LED 0603 red' }))
    expect(
      lot.getByText('Answer every agent question that holds this lot’s approval.'),
    ).toBeVisible()
    expect(lot.getByText('Resolve every problem agents flagged on this lot.')).toBeVisible()
    // Each line may stand for several, so they aren't counted.
    expect(lot.getByText('To settle')).toBeVisible()
    const line = `/review/lots/${IDENTITY_IDS.lot}?settle=`
    expect(lot.getByRole('link', { name: 'Answer' })).toHaveAttribute(
      'href',
      expect.stringContaining(`${line}question`),
    )
    expect(lot.getByRole('link', { name: 'Resolve' })).toHaveAttribute(
      'href',
      expect.stringContaining(`${line}problem`),
    )
  })

  it('settles a refused draft and an agent’s question on one lot each in its own place', () => {
    // `intake-server/src/review/model.ts` raises these together, the sessions' first.
    const held = [
      issue('question_unanswered', 'Answer every agent question.', LOT),
      issue('agent_problem_open', 'Resolve every problem.', LOT),
      refusedText.issue,
    ]
    render(<ApprovalCheck batch={refusedText.batch} issues={held} />)
    expect(screen.getByRole('heading')).toHaveTextContent('1 lot can’t be approved yet')
    expect(screen.getByText('To settle')).toBeVisible()
    const links = screen.getAllByRole('listitem').map((item) =>
      within(item)
        .getAllByRole('link')
        .map((link) => link.textContent),
    )
    expect(links).toEqual([['Answer'], ['Resolve'], ['Open draft']])
    expect(screen.getByRole('link', { name: 'Answer' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/review/lots/${LOT}?settle=question`),
    )
    expect(screen.getByRole('link', { name: 'Open draft' })).toHaveAttribute(
      'href',
      expect.stringContaining('/review/records/company/draft'),
    )
  })

  it('opens the Part for every issue with a change to what it holds', () => {
    render(<ApprovalCheck batch={partBatch} issues={partIssues} />)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(partIssues.length)
    for (const link of links) {
      expect(link).toHaveTextContent('Open Part')
      expect(link).toHaveAttribute('href', `#${PART_BATCH}/review/records/part/${EXISTING_PART}`)
    }
  })

  it('counts lots, not issues, and speaks of the batch when no lot is named', () => {
    const { unmount } = show(issue('a', 'One.'), issue('b', 'Two.', IDENTITY_IDS.part))
    expect(screen.getByRole('heading')).toHaveTextContent('2 lots can’t be approved yet')
    unmount()
    show(issue('a', 'One.', null))
    expect(screen.getByRole('heading')).toHaveTextContent('This batch can’t be approved yet')
  })
})
