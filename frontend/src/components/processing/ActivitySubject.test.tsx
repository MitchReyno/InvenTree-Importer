import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryLinkDto } from '@invimport/contracts'
import { sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { ActivitySubject } from './ActivitySubject'

function subject(link: SessionHistoryLinkDto) {
  // The subject reads only the entry's job and step.
  const item = { job_id: H.job, stage: 'research' } as Parameters<typeof ActivitySubject>[0]['item']
  render(<ActivitySubject link={link} item={item} batchId={H.batch} />)
}

test('a subject that still leads somewhere is linked under its label', () => {
  subject({ kind: 'lot', lot_id: H.lot, label: 'Packet A' })
  expect(screen.getByRole('link', { name: 'Packet A' })).toHaveAttribute(
    'href',
    expect.stringContaining(H.lot),
  )
})

test('a link without a label is named for what it does', () => {
  subject({ kind: 'failure', attempt_id: H.attempt, failure_id: H.failure })
  expect(screen.getByRole('link', { name: 'Failure details' })).toHaveAttribute(
    'href',
    sessionPageHref(H.batch, 'research', H.job, null),
  )
})

test.each([
  { kind: 'gone', target: 'lot', label: 'Packet A' },
  { kind: 'external_url', url: 'https://example.com/', label: 'Packet A' },
] satisfies SessionHistoryLinkDto[])('a $kind subject is only text', (link) => {
  subject(link)
  expect(screen.getByText('Packet A')).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
})
