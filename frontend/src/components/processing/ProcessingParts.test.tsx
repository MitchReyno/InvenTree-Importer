import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { batchHref } from '#/navigation/batch-route'
import type { SourceQuestion } from '#/processing/source'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import { plural, QuestionRows } from './ProcessingParts'

// The rows read only these of a question.
const question: Partial<SourceQuestion> = {
  id: H.question,
  step: 'research',
  title: 'Which variant?',
  subject: 'Packet A',
  kind: 'Identity',
  assumption: 'ATmega328P-AU',
  lotId: H.lot,
}

test('a question links to its answer, and to its lot in Review', () => {
  render(<QuestionRows batchId={H.batch} questions={[question as SourceQuestion]} />)
  expect(screen.getByRole('listitem')).toHaveTextContent(
    'Research · Packet A · Identity · ATmega328P-AU',
  )

  const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href')

  expect(href('Which variant?')).toBe(
    batchHref(H.batch, { tab: 'processing', step: 'research', questionId: H.question }),
  )
  expect(href('Open in Review: Packet A')).toBe(
    batchHref(H.batch, { tab: 'review', view: 'lots', lotId: H.lot }),
  )
})

test('a question of the batch has no lot to open, and no assumption adds nothing', () => {
  const { lotId: _lot, ...whole } = { ...question, assumption: '' }
  render(<QuestionRows batchId={H.batch} questions={[whole as SourceQuestion]} />)
  expect(screen.getAllByRole('link')).toHaveLength(1)
  expect(screen.getByRole('listitem')).toHaveTextContent(/Identity$/)
})

test('a count takes the word that fits it', () => {
  expect([plural(1, 'lot'), plural(2, 'lot'), plural(0, 'batch', 'batches')]).toEqual([
    '1 lot',
    '2 lots',
    '0 batches',
  ])
})
