import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { CheckConnectionButton } from './CheckConnectionButton'

type Check = Parameters<typeof CheckConnectionButton>[0]['check']

/** The button, over a check in this state; it reads nothing else of the mutation. */
function show(state: Partial<Check>, label?: string) {
  const mutate = vi.fn()
  const check = { isPending: false, isError: false, mutate, ...state } as unknown as Check
  render(<CheckConnectionButton check={check} label={label} />)

  return { mutate, button: screen.getByRole('button') }
}

test('a press runs one check', async () => {
  const { button, mutate } = show({}, 'Try again')
  expect(button).toHaveAccessibleName('Try again')
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(button)

  expect(mutate).toHaveBeenCalledTimes(1)
})

test('a press while it runs sends nothing', async () => {
  const { button, mutate } = show({ isPending: true })
  expect(button).toHaveAccessibleName('Checking…')
  expect(button).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(button)

  expect(mutate).not.toHaveBeenCalled()
})

test('a check that did not reach the server says so', () => {
  const { button } = show({ isError: true })
  expect(button).toHaveAccessibleName('Check connection now')
  expect(screen.getByRole('status')).toHaveTextContent("The check didn't reach the server.")
})
