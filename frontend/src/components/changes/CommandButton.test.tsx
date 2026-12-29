import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { CommandWaitContext } from '#/context'
import { CommandButton } from './CommandButton'

test('it says why it waits, keeps focus and does nothing until the wait ends', async () => {
  const send = vi.fn()
  const user = userEvent.setup()

  const at = (waiting?: string, disabled = false) => (
    <CommandWaitContext.Provider value={waiting}>
      <CommandButton disabled={disabled} onClick={send}>
        Send
      </CommandButton>
    </CommandWaitContext.Provider>
  )

  const { rerender } = render(at('Updating…'))
  const button = screen.getByRole('button', { name: 'Send' })
  expect(button).toHaveAccessibleDescription('Updating…')
  await user.tab()
  expect(button).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(send).not.toHaveBeenCalled()

  rerender(at())
  expect(button).toHaveFocus()
  expect(button).not.toHaveAccessibleDescription()
  await user.keyboard('{Enter}')
  expect(send).toHaveBeenCalledTimes(1)

  // Its own condition outlasts the wait, so the wait is not given as the reason.
  rerender(at('Updating…', true))
  expect(button).toBeDisabled()
  expect(button).not.toHaveAccessibleDescription()
})
