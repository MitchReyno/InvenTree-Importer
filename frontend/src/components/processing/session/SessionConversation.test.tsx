import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { conversation, mergeNewestPage } from '#/processing/session-history'
import { render } from '#/test/render'
import { H, history, status } from '#/test/session-history'
import { SessionConversation } from './SessionConversation'

const DAY = 24 * 60 * 60 * 1000
const sending = {
  text: 'Count them again',
  key: 'send-1',
  jobId: H.job,
  after: 0,
  status: 'sending' as const,
}

function show(daysAgo: number, daysShown: true | undefined) {
  const entry = {
    ...status(1, 1, 'Working'),
    at: new Date(Date.now() - daysAgo * DAY).toISOString(),
  }
  render(
    <SessionConversation
      label="Session conversation"
      items={conversation(mergeNewestPage(undefined, history([entry])))}
      working={false}
      pending={[sending]}
      context={{ batchId: H.batch, jobId: H.job, step: 'research', daysShown }}
    />,
  )
  const rows = within(screen.getByRole('list', { name: 'Session conversation' }))

  return rows.getAllByRole('listitem').map((row) => row.textContent)
}

test('a message on its way sits under today, not the last entry’s day', () => {
  const rows = show(2, true)

  expect(rows).toHaveLength(4)
  expect(rows[2]).toBe('Today')
  expect(rows[3]).toContain('Count them again')
})

test('a day already named is not named again for a message on its way', () => {
  const rows = show(0, true)

  expect(rows).toHaveLength(3)
  expect(rows[0]).toBe('Today')
})

test('where days are not shown, a message on its way names none', () => {
  expect(show(2, undefined)).toHaveLength(2)
})
