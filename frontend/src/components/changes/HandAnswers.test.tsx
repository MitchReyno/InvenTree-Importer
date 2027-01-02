import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { HandAnswerDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { HandAnswers } from './HandAnswers'

const answered_at = '2026-12-01T10:00:00.000Z'

test('each answer offered is one button, and sends itself', async () => {
  const answer = vi.fn()
  const step = { hand_answers: ['done', 'nothing_to_do'] satisfies HandAnswerDto[] }
  render(<HandAnswers title="Stock note" step={step} busy={false} answer={answer} />)

  expect(screen.getByRole('group', { name: 'Your answer for Stock note' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Done in InvenTree: Stock note' }))
  await userEvent.click(screen.getByRole('button', { name: 'Nothing to do: Stock note' }))
  expect(answer.mock.calls).toEqual([['done'], ['nothing_to_do']])
})

test.each<[HandAnswerDto, RegExp]>([
  ['done', /^You said this was done in InvenTree$/],
  ['nothing_to_do', /^You said there is nothing to do$/],
])(
  'an answer of %s is the operator’s, with its time, and can be taken back',
  async (said, words) => {
    const answer = vi.fn()
    const step = { hand_record: { answer: said, answered_at } }
    render(<HandAnswers title="Stock note" step={step} busy={false} answer={answer} />)

    expect(screen.getByText(words).querySelector('time')).toHaveAttribute('dateTime', answered_at)
    await userEvent.click(screen.getByRole('button', { name: 'Take back your answer: Stock note' }))
    expect(answer).toHaveBeenCalledExactlyOnceWith(null)
  },
)
