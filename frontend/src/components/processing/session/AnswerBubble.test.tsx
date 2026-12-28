import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { batchHref } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { chat, H, history, input } from '#/test/session-history'
import { AnswerBubble } from './AnswerBubble'

const context = { batchId: H.batch, jobId: H.job, step: 'research' as const }
const LOT = { kind: 'lot' as const, lot_id: H.lot, label: 'Packet A' }
const QUESTION = { kind: 'question' as const, question_id: H.question, label: 'Which variant?' }

function answer(
  links: SessionHistoryEntryDto['links'],
  { read = true, changed = true }: { read?: boolean; changed?: boolean } = {},
) {
  const entry = input(
    1,
    5,
    {
      kind: 'answer',
      answer: {
        question_id: H.question,
        answer_id: H.answer,
        steps: [
          {
            step_id: 'variant',
            value: { kind: 'choice', option_id: 'p', label: 'ATmega328P-AU' },
          },
        ],
      },
      effects: changed ? [{ kind: 'note', subject_id: H.lot }] : [],
    },
    { links, read },
  )
  history([entry])

  return render(<AnswerBubble entry={entry} context={context} />).container
}

test('an answer quotes its question, and links it and the lot once each', () => {
  const container = answer([QUESTION, LOT])

  expect(container).toHaveTextContent('ATmega328P-AU')
  expect(container).toHaveTextContent('Research')
  expect(container).toHaveTextContent('Note added')
  expect(container).not.toHaveTextContent('Not read yet')
  const question = { tab: 'processing', step: 'research', questionId: H.question } as const
  expect(screen.getByRole('link', { name: 'Which variant?' })).toHaveAttribute(
    'href',
    batchHref(H.batch, question),
  )
  expect(screen.getAllByRole('link')).toHaveLength(2)
})

test('an unread answer says so, and one whose question has gone quotes that', () => {
  const container = answer([], { read: false, changed: false })

  expect(container).toHaveTextContent('Not read yet')
  expect(container).toHaveTextContent('A question no longer listed')
  expect(container).not.toHaveTextContent('Note added')
  expect(screen.queryByRole('link')).toBeNull()
})

test('any other entry has no answer to show', () => {
  const { container } = render(<AnswerBubble entry={chat(1, 5, 'Hello')} context={context} />)
  expect(container).toBeEmptyDOMElement()
})
