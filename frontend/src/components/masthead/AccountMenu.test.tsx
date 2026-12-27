import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AccessContext } from '#/context'
import { accessControl } from '#/test/access-control'
import { AccountMenu } from './AccountMenu'

test('is there only while signing in is how you get here', async () => {
  const onOpenChange = vi.fn()
  const { rerender } = render(<AccountMenu open={false} onOpenChange={onOpenChange} />)
  expect(screen.queryByRole('button')).toBeNull()

  rerender(
    <AccessContext.Provider value={accessControl()}>
      <AccountMenu open={false} onOpenChange={onOpenChange} />
    </AccessContext.Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Account' }))
  expect(onOpenChange).toHaveBeenCalledWith(true)
})
