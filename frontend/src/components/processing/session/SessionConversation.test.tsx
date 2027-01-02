import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { PendingSend } from '#/processing/pending-sends'
import { conversation, mergeNewestPage } from '#/processing/session-history'
import { render } from '#/test/render'
import { H, history, status } from '#/test/session-history'
import { SessionConversation } from './SessionConversation'

const on = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString()

const send = (key: string, sentAt: string): PendingSend => ({
  text: `Message ${key}`,
  key,
  jobId: H.job,
  after: 0,
  sentAt,
  status: 'sending',
})

/** The rows by their text, for a history whose one entry was on 6 November. */
function show(pending: PendingSend[], daysShown = true) {
  render(
    <SessionConversation
      label="Session conversation"
      items={conversation(
        mergeNewestPage(undefined, history([{ ...status(1, 1, 'Working'), at: on(6, 20) }])),
      )}
      working={false}
      pending={pending}
      context={{
        batchId: H.batch,
        jobId: H.job,
        step: 'research',
        ...(daysShown && { daysShown }),
      }}
    />,
  )
  const rows = within(screen.getByRole('list', { name: 'Session conversation' }))

  return rows
    .getAllByRole('listitem')
    .map((row) => /Nov \d+|Message [a-z]+|Working/.exec(row.textContent)?.[0])
}

test('a message on its way sits under the day it was sent, whatever the day is now', () => {
  expect(show([send('late', on(6, 23, 59))])).toEqual(['Nov 6', 'Working', 'Message late'])
})

test('messages sent either side of midnight sit under their own days', () => {
  expect(show([send('late', on(6, 23, 59)), send('early', on(7, 0, 1))])).toEqual([
    'Nov 6',
    'Working',
    'Message late',
    'Nov 7',
    'Message early',
  ])
})

test('where days are not shown, a message on its way names none', () => {
  expect(show([send('next', on(8, 9))], false)).toEqual(['Working', 'Message next'])
})
