import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { accessControl } from '#/test/access-control'
import { SignInButton } from './SignInButton'

test('starts one sign-in at a time', async () => {
  const access = accessControl()
  const { rerender } = render(<SignInButton access={access} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sign in with InvenTree' }))
  expect(access.signIn).toHaveBeenCalledOnce()

  rerender(<SignInButton access={{ ...access, attempt: { phase: 'opening' } }} />)
  await userEvent.click(screen.getByRole('button'))
  expect(access.signIn).toHaveBeenCalledOnce()
})
