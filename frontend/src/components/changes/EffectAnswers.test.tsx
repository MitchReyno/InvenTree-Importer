import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { EffectAnswersDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { EffectAnswers } from './EffectAnswers'
import { lostAnswers } from './fixtures/catalogue-round'

const DIFFERS: EffectAnswersDto['check'] = {
  remote_pk: '42',
  found: 'differs',
  fields: ['description'],
  keepable: true,
}

function show(answers: EffectAnswersDto) {
  const answer = vi.fn()
  render(
    <EffectAnswers
      title="Category “Memory”"
      kind="create_category"
      answers={answers}
      lost={{ noun: 'category', look: 'the category “Memory”', listPath: null }}
      targetUrl={null}
      busy={false}
      answer={answer}
    />,
  )
  return answer
}

test('a lost record takes an ID or that nothing was made', () => {
  show(lostAnswers())
  expect(screen.getByRole('group', { name: 'What became of Category “Memory”' })).toBeVisible()
  expect(
    screen.getByRole('textbox', { name: 'ID or link of the category in InvenTree' }),
  ).toBeVisible()
  expect(screen.queryByRole('status')).toBeNull()
})

test('a checked record that differs can be kept, with no other record asked for', async () => {
  const answer = show({ check: DIFFERS, lost: null })
  expect(screen.getByRole('status')).toHaveTextContent('The category #42 differs')
  expect(screen.queryByRole('textbox')).toBeNull()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Keep #42 as it is' }))
  expect(answer).toHaveBeenCalledExactlyOnceWith({ kind: 'keep_as_found', remote_pk: '42' })
})
