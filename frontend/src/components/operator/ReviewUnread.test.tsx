import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { ReviewUnread } from './ReviewUnread'

test('says the review can’t be read, and reads it again once at a time', async () => {
  const retry = vi.fn()
  const { rerender } = render(<ReviewUnread failure={{ reading: false, retry }} />)
  expect(screen.getByRole('status')).toHaveTextContent('review can’t be read right now')
  await userEvent.click(screen.getByRole('button', { name: 'Try now' }))
  expect(retry).toHaveBeenCalledTimes(1)

  rerender(<ReviewUnread failure={{ reading: true, retry }} />)
  expect(screen.getByRole('button', { name: 'Try now' })).toBeDisabled()
})
