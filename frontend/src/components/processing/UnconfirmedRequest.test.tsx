import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { RefusedRequest, UnconfirmedRequest } from './UnconfirmedRequest'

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

test('a refused message says why and can be dismissed', async () => {
  const onDismiss = vi.fn()
  render(<RefusedRequest text="Count them" problem="It was never queued." onDismiss={onDismiss} />)
  expect(screen.getByRole('alert')).toHaveTextContent('“Count them”: It was never queued.')
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(onDismiss).toHaveBeenCalledOnce()
})

test('offers neither while a retry is out', () => {
  render(<UnconfirmedRequest text="Count them" busy onRetry={vi.fn()} onDiscard={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled()
})
