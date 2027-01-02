import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { matchQuestion } from '#/test/match'
import { render } from '#/test/render'
import { MatchQuestionForm } from './MatchQuestionForm'

type Props = Parameters<typeof MatchQuestionForm>[0]

const question = matchQuestion()

function show(props: Partial<Props> = {}) {
  const answer = vi.fn<Props['answer']>(async () => undefined)
  const onDirtyChange = vi.fn()

  const form = (next: Partial<Props>) => (
    <MatchQuestionForm
      question={question}
      current={question}
      answeredHere={false}
      lot="Packet A"
      source="Examine"
      disabled={false}
      readOnly={false}
      onDirtyChange={onDirtyChange}
      answer={answer}
      {...props}
      {...next}
    />
  )

  const view = render(form({}))

  return {
    answer,
    onDirtyChange,
    unmount: view.unmount,
    update: (next: Partial<Props>) => view.rerender(form(next)),
  }
}

const addStock = () => screen.getByRole('radio', { name: /Add stock to IC-1/ })

test('the question shows its candidates, and what an answer changes', () => {
  show()
  expect(screen.getByText('Packet A · Examine')).toBeVisible()
  const candidates = screen.getByRole('list', { name: 'Candidates' })
  expect(candidates).toHaveTextContent('IC-1')
  // Only pictures share a wide card's width with the answer.
  expect(candidates.closest('[data-pictures]')).toBeNull()
  expect(screen.getByText(/It changes nothing in InvenTree/)).toBeVisible()
})

test('an answer names the search it was asked from', async () => {
  const { answer, onDirtyChange } = show()
  await userEvent.click(addStock())
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await userEvent.click(screen.getByRole('button', { name: 'Send answer' }))
  expect(answer).toHaveBeenCalledExactlyOnceWith(
    question.id,
    {
      expected_question_revision: '2',
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    },
    expect.any(String),
  )
})

test('a newer search closes the question it replaced, still showing the old one', async () => {
  const { update } = show()
  await userEvent.click(addStock())
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeEnabled()
  update({
    question: matchQuestion({ title: 'Is this IC-9?', revision: '3' }),
    current: matchQuestion({ state: 'superseded' }),
  })
  expect(screen.getByText('Is this IC-1?')).toBeVisible()
  expect(screen.queryByText('Is this IC-9?')).toBeNull()
  expect(screen.getByText(/superseded or its saved context changed/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
})

test('a form that closes with a draft in it stops guarding the page', async () => {
  const { onDirtyChange, unmount } = show()
  await userEvent.click(addStock())
  unmount()
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
})
