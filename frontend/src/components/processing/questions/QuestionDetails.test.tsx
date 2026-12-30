import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { question } from '#/test/session-history'
import { QuestionDetails } from './QuestionDetails'

test.each([
  ['open', 'Open'],
  ['answered', 'Answered'],
  ['superseded', 'Superseded'],
] as const)('a question that is %s says so, with each step and its assumption', (state, label) => {
  const { details } = question(1, 5, { state })
  if (details.kind !== 'question') {
    throw new Error('expected a question')
  }
  render(<QuestionDetails details={details} />)

  expect(screen.getByText(label)).toBeVisible()
  expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Which ATmega328P variant is this? Assuming ATmega328P-AU until you answer.',
  ])
})

test('a question its session closed says why', () => {
  const { details } = question(1, 5, { state: 'superseded' })
  if (details.kind !== 'question') {
    throw new Error('expected a question')
  }
  const closure = {
    reason: 'redundant' as const,
    note: null,
    closed_at: '2026-12-30T00:00:00.000Z',
  }
  render(<QuestionDetails details={{ ...details, closure }} />)
  expect(screen.getByText('Closed by the agent because it is no longer needed.')).toBeVisible()
})
