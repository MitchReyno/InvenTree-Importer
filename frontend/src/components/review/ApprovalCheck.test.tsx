import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ManualIssueDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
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

  it('counts lots, not issues, and speaks of the batch when no lot is named', () => {
    const { unmount } = show(issue('a', 'One.'), issue('b', 'Two.', IDENTITY_IDS.part))
    expect(screen.getByRole('heading')).toHaveTextContent('2 lots can’t be approved yet')
    unmount()
    show(issue('a', 'One.', null))
    expect(screen.getByRole('heading')).toHaveTextContent('This batch can’t be approved yet')
  })
})
