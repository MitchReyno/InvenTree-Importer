import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { sessionPageHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { H, chat } from '#/test/session-history'
import { ChatDelivery } from './ChatDelivery'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

type Extra = NonNullable<Parameters<typeof chat>[3]>

function show(extra: Extra) {
  const entry = chat(1, 1, 'Hello', extra)

  return render(<ChatDelivery entry={entry} context={context} />).container
}

test.each<[string, Extra, string]>([
  ['read', {}, '✓✓ Read'],
  ['waiting', { read: false }, '✓ Sent'],
  ['with the agent', { read: false, delivered: true }, '✓✓ Delivered · unread'],
  [
    'never given',
    { read: false, undelivered: 'not_delivered' },
    'Not delivered: the session stopped or moved on first',
  ],
  [
    'given but not acknowledged',
    { read: false, undelivered: 'unconfirmed' },
    'Not confirmed: the session was given this but stopped before saying it read it',
  ],
  [
    'moved with no replacement yet',
    { read: false, moved_to: null },
    'Start fresh moved this, unread; the new session will get it',
  ],
  [
    'moved here and read',
    { moved_from: H.attempt2 },
    'Start fresh moved this here from an earlier session✓✓ Read',
  ],
  [
    'moved here and waiting',
    { read: false, moved_from: H.attempt2 },
    'Start fresh moved this here from an earlier session✓ Sent',
  ],
])('a message that is %s says only that', (_state, extra, text) => {
  expect(show(extra).textContent).toBe(text)
})

test('a moved message links to its new session through the lot it was sent through', () => {
  const list = show({ id: `inbox:${H.otherJob}:5`, read: false, moved_to: H.attempt2 })

  expect(list).toHaveTextContent('Start fresh moved this, unread, to a new session')
  expect(screen.getByRole('link', { name: 'a new session' })).toHaveAttribute(
    'href',
    sessionPageHref(H.batch, 'research', H.otherJob, H.attempt2),
  )
})
