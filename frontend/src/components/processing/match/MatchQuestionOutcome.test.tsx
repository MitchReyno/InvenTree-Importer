import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { MatchQuestionDto } from '@invimport/contracts'
import { matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { MatchQuestionOutcome } from './MatchQuestionOutcome'

const AT = '2026-11-24T03:00:00.000Z'

const answer = (batch?: true) =>
  matchQuestion({
    state: 'answered',
    answer: {
      answered_at: AT,
      decision: 'add_stock',
      part_pk: '144',
      ...(batch ? { batch } : {}),
    },
  })

function outcome(question: MatchQuestionDto, savedHere = false, newerHref?: string) {
  render(<MatchQuestionOutcome question={question} savedHere={savedHere} newerHref={newerHref} />)
  const notice = screen.getByRole('status')
  expect(notice).toHaveAttribute('data-closed-question', question.id)

  return notice
}

test('an answered question says what was decided and when', () => {
  const notice = outcome(answer(), true)

  expect(notice).toHaveTextContent('Is this IC-1? You answered')
  expect(notice).toHaveTextContent(/: Add stock to IC-1\.$/)
  expect(notice.querySelector('time')).toHaveAttribute('datetime', AT)
})

test('one answered with others says so', () => {
  expect(outcome(answer(true))).toHaveTextContent(
    /: Add stock to IC-1, with the other exact matches\.$/,
  )
})

test('an answer saved here waits for the read that shows it', () => {
  expect(outcome(matchQuestion(), true)).toHaveTextContent('Answer saved. Updating…')
})

test.each([
  ['#newer', 1],
  [undefined, 0],
])('a replaced question links the newer one when there is one: %s', (href, links) => {
  const notice = outcome(matchQuestion({ state: 'superseded' }), false, href)

  expect(notice).toHaveTextContent('Replaced by a newer search.')
  expect(screen.queryAllByRole('link', { name: 'Open the newer question' })).toHaveLength(links)
})
