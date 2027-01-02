import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { SessionWaiting } from './SessionWaiting'

test('leads to the question the session waits for', () => {
  render(<SessionWaiting href="#batch/processing/examine" text="Open its question" />)

  expect(screen.getByText('This session is waiting for your answer.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open its question' })).toHaveAttribute(
    'href',
    '#batch/processing/examine',
  )
})

test('shows a question the page has loaded', async () => {
  const show = vi.fn()
  render(<SessionWaiting show={show} />)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Show its question' }))

  expect(show).toHaveBeenCalledOnce()
})

test('says so when it can only tell what was last known', () => {
  render(<SessionWaiting lastKnown href="#batch" text="Open its question" />)

  expect(
    screen.getByText('This session was waiting for your answer when last checked.'),
  ).toBeVisible()
})
