import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { choiceQuestion } from '#/test/answered-questions'
import { render } from '#/test/render'
import { ClosedQuestion } from './ClosedQuestion'

const question = choiceQuestion(5, { state: 'superseded' })

test('a replaced question links the one that replaced it, not its session', () => {
  render(<ClosedQuestion question={question} replacementHref="#newer" sessionHref="#session" />)

  const notice = screen.getByRole('status')
  expect(notice).toHaveTextContent('Are package labels reliable')
  expect(notice).toHaveTextContent('Replaced by a newer question.')
  expect(notice).toHaveAttribute('data-closed-question', question.id)
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['#newer'])
})

test('one no longer asked links its session where there is one', () => {
  render(<ClosedQuestion question={question} sessionHref="#session" />)
  expect(screen.getByRole('status')).toHaveTextContent('No longer asked.')
  expect(screen.getByRole('link', { name: 'See it in the session' })).toHaveAttribute(
    'href',
    '#session',
  )
})

test('one its session closed says why, with its note', () => {
  const closure = {
    reason: 'invalid' as const,
    note: 'The part is an NPN.',
    closed_at: '2026-12-30T00:00:00.000Z',
  }
  render(<ClosedQuestion question={{ ...question, closure }} sessionHref="#session" />)
  const notice = screen.getByRole('status')
  expect(notice).toHaveTextContent(
    'Closed by the agent because it no longer applies: The part is an NPN.',
  )
  expect(notice).not.toHaveTextContent('No longer asked')
})

test('one without a session links nothing', () => {
  render(<ClosedQuestion question={question} />)
  expect(screen.getByRole('status')).toHaveTextContent('No longer asked.')
  expect(screen.queryByRole('link')).toBeNull()
})
