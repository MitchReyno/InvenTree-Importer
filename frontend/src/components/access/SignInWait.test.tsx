import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { SignInWait } from './SignInWait'

test('says it is waiting, in words as well as with a spinner', () => {
  render(<SignInWait />)
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for you to sign in…')
  expect(screen.getByRole('status').firstElementChild).toHaveAttribute('aria-hidden', 'true')
})
