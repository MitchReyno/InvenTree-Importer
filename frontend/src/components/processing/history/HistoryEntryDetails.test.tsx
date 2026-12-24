import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { render } from '#/test/render'
import {
  at,
  H,
  input,
  observation,
  photoView,
  proposal,
  question,
  status,
} from '#/test/session-history'
import { HistoryEntryDetails, hasDetails } from './HistoryEntryDetails'
import type { HistoryContext } from './HistoryLink'

const context: HistoryContext = { batchId: H.batch, jobId: H.job, step: 'research' }

const show = (entry: SessionHistoryEntryDto, more: Partial<HistoryContext> = {}) =>
  render(<HistoryEntryDetails entry={entry} context={{ ...context, ...more }} />).container

test.each([
  ['a status', status(1, 1, 'Reading'), false],
  ['a message', input(1, 1, { kind: 'chat', text: 'Hi' }), false],
  ['a photo view', photoView(1, 1), true],
  ['a question', question(1, 1), true],
])('%s expands: %3$s', (_name, entry, expands) => {
  expect(hasDetails(entry)).toBe(expands)
  expect(show(entry).childElementCount > 0).toBe(expands)
})

test('an observation shows its values now, or that it is gone', () => {
  const entry = observation(1, 1, { text: '1N4148' })
  const now = show(entry)
  expect(now).toHaveTextContent('Current values')
  expect(now).toHaveTextContent('1N4148')

  const gone = { ...entry, details: { kind: 'observation', current: null } }
  expect(show(gone as SessionHistoryEntryDto)).toHaveTextContent(
    /^The observation no longer exists\.$/,
  )
})

type Instruction = Extract<SessionHistoryEntryDto['details'], { kind: 'instruction' }>

test.each<[Partial<Instruction>, RegExp]>([
  [{ text: 'Count twice', saved_at: at(3) }, /^Count twiceSaved (?!.*relayed)/],
  [
    { text: '', saved_at: null, relayed: true },
    /^The instruction was cleared\.When it was saved is no longer retained\. · relayed to a later attempt$/,
  ],
])('an instruction %o says what it was and when', (details, words) => {
  const instruction = { kind: 'instruction', instruction_id: H.instruction, ...details }
  expect(show(input(1, 1, instruction as Instruction))).toHaveTextContent(words)
})

test.each([
  [true, 'A photo was restored in Capture.'],
  [false, 'A new photo was added in Capture.'],
])('evidence restored: %s', (restored, words) => {
  const details = { kind: 'evidence', restored } as Parameters<typeof input>[2]
  expect(show(input(1, 1, details))).toHaveTextContent(words)
})

test('an answer that changed nothing says so', () => {
  const details = { kind: 'answer', effects: [] } as unknown as Parameters<typeof input>[2]
  expect(show(input(1, 1, details))).toHaveTextContent(/^Nothing changed in Capture\.$/)
})

test('a web read is unverified, and leads to the proposal that cites it', async () => {
  const [entry, read] = proposal(1, 1)
  const showEntry = vi.fn()
  const container = show(read, { showEntry })
  expect(container).toHaveTextContent('https://ww1.microchip.com/downloads/ATmega328P.pdf')
  expect(container).toHaveTextContent('not verified')
  expect(container.querySelector('time')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Show the proposal that cites it' }))
  expect(showEntry.mock.calls).toEqual([[entry.id]])
})

test('a web read’s title and time show when kept; without a list there is nowhere to go', () => {
  const [, read] = proposal(1, 1)
  const details = { ...read.details, title: 'ATmega328P', read_at: at(4) }
  const container = show({ ...read, details } as SessionHistoryEntryDto)
  expect(container).toHaveTextContent(/^ATmega328P · read /)
  expect(container.querySelector('time')).toHaveAttribute('datetime', at(4))
  expect(screen.queryByRole('button')).toBeNull()
})
