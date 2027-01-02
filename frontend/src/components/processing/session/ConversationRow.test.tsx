import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { render } from '#/test/render'
import {
  agent,
  attemptHeader,
  briefRef,
  H,
  input,
  question,
  status,
  sentAttempt,
} from '#/test/session-history'
import { ConversationRow, type ConversationRowProps, type QuestionRow } from './ConversationRow'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }

const show = (item: ConversationRowProps['item'], props: Partial<ConversationRowProps> = {}) =>
  render(<ConversationRow item={item} context={context} {...props} />).container

const entry = (given: SessionHistoryEntryDto) =>
  ({ kind: 'entry', id: given.id, entry: given }) as ConversationRowProps['item']

test('a message is the operator’s, and a reply the step’s agent’s', () => {
  const mine = show(entry(input(1, 1, { kind: 'chat', text: 'Use the reel' })))
  expect(mine.querySelector('[data-mine="true"]')).toHaveTextContent(/^You.*Use the reel/)
  const theirs = show(entry(agent(2, 2, { kind: 'reply', text: 'Done' } as never)))
  expect(theirs.querySelector('[data-mine="false"]')).toHaveTextContent(/^Research.*Done/)
})

test('a question is answered in place only where the page gives a form', () => {
  const asked = question(1, 1)
  const answerForm = vi.fn((_id: string, row: QuestionRow) => (
    <>
      {row.closed}
      <form aria-label="Answer" />
    </>
  ))
  const card = show(entry(asked), { answerForm }).querySelector('[data-question-card]')!
  expect(card).toHaveAttribute('data-question-card', H.question)
  expect(card).toContainElement(screen.getByRole('form', { name: 'Answer' }))
  expect(answerForm.mock.calls.map(([id]) => id)).toEqual([H.question])
  // The form's owner decides whether the entry's own row shows.
  expect(card).toHaveTextContent(asked.summary)
  expect(show(entry(asked)).querySelector('[data-question-card]')).toBeNull()
})

test('other entries are plain history, with no bubble', () => {
  const container = show(entry(status(1, 1, 'Reading the bag')), { answerForm: vi.fn() })
  expect(container).toHaveTextContent('Reading the bag')
  expect(container.querySelector('[data-mine]')).toBeNull()
})

test('Start fresh shows only on the attempt it is for', () => {
  const attempt = sentAttempt(attemptHeader({ state: 'failed', session_state: 'failed' }))
  const item = { kind: 'attempt' as const, id: attempt.id, attempt }
  const fresh = { run: vi.fn(), disabled: false }
  show(item, { startFresh: { ...fresh, attemptId: H.attempt2 } })
  expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull()
  show(item, { startFresh: { ...fresh, attemptId: attempt.id } })
  expect(screen.getByRole('button', { name: 'Start fresh' })).toBeVisible()
})

test('a brief shows only where it can be read', () => {
  const item = { kind: 'brief' as const, id: 'b', summary: 'Brief', ref: briefRef() }
  expect(show(item)).toBeEmptyDOMElement()
  show(item, { loadBrief: vi.fn() })
  expect(screen.getByRole('group', { name: /^Brief at start/ })).toBeInTheDocument()
})

test('an unread message says so, and a reply has nothing to deliver', () => {
  const unread = input(1, 1, { kind: 'chat', text: 'Use the reel' }, { read: false })
  expect(show(entry(unread))).toHaveTextContent('✓ Sent')
  const reply = agent(2, 2, { kind: 'reply', text: 'Done' } as never)
  expect(show(entry(reply))).not.toHaveTextContent('✓')
})

test('an answer is the operator’s bubble', () => {
  const details = {
    kind: 'answer' as const,
    answer: {
      question_id: H.question,
      answer_id: H.answer,
      steps: [
        {
          step_id: 'variant',
          value: { kind: 'choice' as const, option_id: 'p', label: 'ATmega328P-AU' },
        },
      ],
    },
    effects: [],
  }
  const bubble = show(entry(input(1, 1, details))).querySelector('[data-mine="true"]')
  expect(bubble).toHaveTextContent('ATmega328P-AU')
})

test('repeated entries fold into one row', () => {
  const entries = [status(2, 9, 'Second look'), status(1, 5, 'First look')]
  const container = show({ kind: 'group', id: 'g', summary: 'Looked twice', entries })
  expect(container.querySelector('summary')).toHaveTextContent(/^Looked twice/)
})
