import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import { answered, choiceQuestion, fullAnswer, quantityQuestion } from '#/test/answered-questions'
import { render } from '#/test/render'
import { H } from '#/test/session-history'
import type { AnsweredItem } from '#/processing/answered-items'
import { answeredLine } from '#/processing/answered-line'
import { AnsweredQuestions } from './AnsweredQuestions'

function item(question: AnsweredItem['question']): AnsweredItem {
  const continuation = { action: 'running' as const, needs: [] }

  return {
    batchId: H.batch,
    question,
    line: answeredLine({ question, continuation, stage: 'Examine' }),
    stage: 'Examine',
    sessionHref: '#session',
  }
}

test('answered questions are counted under a heading that can take focus, in the order given', () => {
  const items = [
    item(answered(quantityQuestion(), fullAnswer('186'))),
    item(answered(choiceQuestion(), fullAnswer('Contents verified'))),
  ]
  render(<AnsweredQuestions items={items} lotLabel={() => 'Packet A'} />)

  const group = screen.getByRole('region', { name: 'Answered' })
  const heading = within(group).getByRole('heading')
  expect(heading).toHaveTextContent('Answered 2')
  expect(heading).toHaveAttribute('tabindex', '-1')
  const lines = [...group.querySelectorAll('[data-answered-question]')]
  expect(lines.map((line) => line.getAttribute('data-answered-question'))).toEqual(
    items.map(({ question }) => question.id),
  )
})

test('there is no group before anything is answered', () => {
  const { container } = render(<AnsweredQuestions items={[]} lotLabel={() => ''} />)
  expect(container).toBeEmptyDOMElement()
})
