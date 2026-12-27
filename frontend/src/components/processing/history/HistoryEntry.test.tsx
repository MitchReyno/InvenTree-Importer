import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { at, chat, H, question, status } from '#/test/session-history'
import { HistoryEntry } from './HistoryEntry'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

const show = (entry: SessionHistoryEntryDto) =>
  render(<HistoryEntry entry={entry} context={context} />).container

test('an entry with nothing more to say is one line that can take focus', () => {
  const entry = status(1, 5, 'Read the photos')
  const container = show(entry)
  const line = container.querySelector(`[id="${entry.id}"]`)

  expect(line).toHaveTextContent('Read the photos')
  expect(line).toHaveAttribute('tabindex', '-1')
  expect(container.querySelector('time')).toHaveAttribute('datetime', at(5))
  expect(container.querySelector('details')).toBeNull()
  expect(container).not.toHaveTextContent(/You|App|Not read yet/)
})

test.each([
  ['operator', true, /^YouCheck the reel/],
  ['operator', false, /^You · Not read yetCheck the reel/],
  ['app', true, /^AppCheck the reel/],
] as const)('an input from the %s, read: %s, says so', (who, read, words) => {
  expect(show(chat(1, 5, 'Check the reel', { who, read }))).toHaveTextContent(words)
})

test('an entry with details expands to them and its links', () => {
  const entry = question(1, 5)
  const details = show(entry).querySelector('details')

  expect(details).toHaveAttribute('id', entry.id)
  expect(details?.querySelector('summary')).toHaveTextContent(/^Asked: Which ATmega328P/)
  expect(details).toHaveTextContent('Assuming ATmega328P-AU until you answer.')
  expect(screen.getByText('Open ATmega328P in Review')).toBeInTheDocument()
})

test('a one-line entry with links still expands to them', () => {
  const links = [{ kind: 'lot' as const, lot_id: H.lot, label: 'Packet A' }]
  const container = show(status(1, 5, 'Formed a lot', { links }))

  expect(container.querySelector('details')).toHaveTextContent('Open Packet A in Review')
})
