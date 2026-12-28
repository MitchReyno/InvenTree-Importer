import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { HistoryItem } from '#/processing/session-history'
import { sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { at, H, status } from '#/test/session-history'
import { HistoryRow } from './HistoryRow'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

const show = (item: HistoryItem, attemptId?: string) =>
  render(<HistoryRow item={item} context={{ ...context, attemptId }} />).container

test('an entry is its own row', () => {
  const entry = status(1, 5, 'Read the photos')
  expect(show({ kind: 'entry', id: entry.id, summary: entry.summary, entry })).toHaveTextContent(
    'Read the photos',
  )
})

test('a group is timed by its last entry and expands to all of them', () => {
  const entries = [status(2, 9, 'Second look'), status(1, 5, 'First look')]
  const container = show({ kind: 'group', id: 'g', summary: 'Looked twice', entries })

  const summary = container.querySelector('summary')
  expect(summary).toHaveTextContent(/^Looked twice/)
  expect(summary?.querySelector('time')).toHaveAttribute('datetime', at(5))
  const listed = [...container.querySelectorAll('li')].map((row) => row.textContent)
  expect(listed).toEqual([
    expect.stringMatching(/^Second look/),
    expect.stringMatching(/^First look/),
  ])
})

test.each([undefined, H.attempt])('a folded line links to the session (attempt %s)', (attempt) => {
  show({ kind: 'elided', id: 'e', summary: '12 earlier steps' }, attempt)

  expect(screen.getByText(/12 earlier steps/)).toBeVisible()
  expect(screen.getByRole('link', { name: 'see full session' })).toHaveAttribute(
    'href',
    sessionPageHref(H.batch, 'research', H.job, attempt ?? null),
  )
})
