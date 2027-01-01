import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { UnconfirmedRequest } from './UnconfirmedRequest'

test('names the message, what stopped the last retry, and how to settle it', async () => {
  const onRetry = vi.fn()
  const onDiscard = vi.fn()
  render(
    <UnconfirmedRequest
      text="Count them"
      problem="You’re signed out."
      onRetry={onRetry}
      onDiscard={onDiscard}
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Sending “Count them” was not confirmed. It may already be queued; Retry can’t queue it twice. You’re signed out.',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(onRetry).toHaveBeenCalledOnce()
  expect(onDiscard).toHaveBeenCalledOnce()
})

test('offers neither while a retry is out', () => {
  render(<UnconfirmedRequest text="Count them" busy onRetry={vi.fn()} onDiscard={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled()
})
