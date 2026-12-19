import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import type { SessionHistoryDetailsDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { examinedFacts, examineIds } from '#/test/examine-records'
import { ProposalDetails } from './ProposalDetails'

const details = {
  kind: 'proposal',
  proposal_id: examineIds.facts,
  proposal: examinedFacts,
  currentness: { state: 'current' },
} as Extract<SessionHistoryDetailsDto, { kind: 'proposal' }>

const entry = {
  id: 'outbox:a:3',
  at: '2026-12-20T10:42:00.000Z',
  who: 'agent',
  attempt: 1,
  summary: 'Proposed the lot’s facts',
  links: [
    {
      kind: 'capture_evidence',
      evidence_id: examineIds.evidence,
      version_id: examineIds.version,
      page: 1,
      label: 'Reel label',
    },
  ],
  details,
} as SessionHistoryEntryDto

it('shows a facts record’s values with compact chips listing their sources, and a field it could not tell', async () => {
  const user = userEvent.setup()
  render(
    <ProposalDetails
      entry={entry}
      details={details}
      context={{ batchId: 'b', jobId: 'j', step: 'examine' }}
    />,
  )

  const quantity = screen.getByRole('button', {
    name: 'Quantity: Medium confidence, 1 source. Show details.',
  })
  expect(quantity).toHaveTextContent(/^Medium1$/)
  expect(
    screen.getByRole('button', { name: 'Date code: could not determine. Show why.' }),
  ).toBeVisible()
  expect(screen.getByText('The code is scratched off.')).toBeVisible()

  await user.click(quantity)
  const popover = await screen.findByRole('dialog', { name: 'Quantity: confidence and sources' })
  expect(within(popover).getByRole('link', { name: /Reel label/ })).toBeVisible()
})
