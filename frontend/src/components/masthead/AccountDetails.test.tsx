import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AccessContext } from '#/context'
import { accessControl } from '#/test/access-control'
import { AccountDetails } from './AccountDetails'

test('signs out at once, unless that would lose edits', async () => {
  const access = accessControl()
  const done = vi.fn()

  const tree = (unsaved: boolean) => (
    <AccessContext.Provider value={{ ...access, unsaved: () => unsaved }}>
      <AccountDetails onDone={done} />
    </AccessContext.Provider>
  )

  const { rerender } = render(tree(false))
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(access.signOut).toHaveBeenCalledOnce()

  rerender(tree(true))
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(access.signOut).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Keep working' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(done).toHaveBeenCalledOnce()
})

test('says a sign-out failed', () => {
  render(
    <AccessContext.Provider value={accessControl({ signOutState: 'failed' })}>
      <AccountDetails onDone={() => undefined} />
    </AccessContext.Provider>,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('Sign-out didn’t work. Try again.')
})
