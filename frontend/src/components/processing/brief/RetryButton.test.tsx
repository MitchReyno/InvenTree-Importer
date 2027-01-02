import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { RetryButton } from './RetryButton'

test('a press retries once, and the button keeps focus while the retry runs', async () => {
  const user = userEvent.setup()
  const retry = vi.fn()
  const onGone = vi.fn()
  const view = render(<RetryButton retrying={false} retry={retry} onGone={onGone} />)
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(retry).toHaveBeenCalledOnce()

  view.rerender(<RetryButton retrying retry={retry} onGone={onGone} />)
  const button = screen.getByRole('button', { name: 'Trying again…' })
  expect(button).toHaveFocus()
  await user.click(button)
  expect(retry).toHaveBeenCalledOnce()
  expect(onGone).not.toHaveBeenCalled()

  view.unmount()
  expect(onGone).toHaveBeenCalledOnce()
})
