import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AccessContext } from '#/context'
import { accessControl } from '#/test/access-control'
import { SignOutDialog } from './SignOutDialog'

test('keeps working by default, and signs out only when told to', async () => {
  const access = accessControl()
  const keep = vi.fn()
  render(
    <AccessContext.Provider value={access}>
      <SignOutDialog onKeep={keep} />
    </AccessContext.Provider>,
  )
  const dialog = screen.getByRole('dialog', { name: 'Sign out and lose your unsaved edits?' })
  expect(dialog).toHaveTextContent('Runs already started carry on.')
  await userEvent.keyboard('{Escape}')
  expect(keep).toHaveBeenCalledOnce()
  expect(access.signOut).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Sign out and discard' }))
  expect(access.signOut).toHaveBeenCalledOnce()
})

test('a failed sign-out says the edits are still here', () => {
  render(
    <AccessContext.Provider value={accessControl({ signOutState: 'failed' })}>
      <SignOutDialog onKeep={() => undefined} />
    </AccessContext.Provider>,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Your edits are still here.')
})
