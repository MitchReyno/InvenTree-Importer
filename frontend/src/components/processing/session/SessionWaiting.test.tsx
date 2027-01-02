import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { SessionWaiting } from './SessionWaiting'

test('leads to the question the session waits for', () => {
  render(<SessionWaiting href="#batch/processing/examine" />)

  expect(screen.getByText('This session is waiting for your answer.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open its question' })).toHaveAttribute(
    'href',
    '#batch/processing/examine',
  )
})
