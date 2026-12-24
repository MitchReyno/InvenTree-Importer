import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { accessControl, pageAfter } from '#/test/access-control'
import { AccessNotice } from './AccessNotice'

const OTHER = { target_id: '70000000-0000-4000-8000-0000000000cc' }

test.each([
  ['sign_in_required', /Your session has ended/, /^Sign in with InvenTree/, 'signIn'],
  ['access_unverified', /InvenTree can’t confirm your access/, 'Check again', 'checkAgain'],
  ['setup_required', /isn’t set up on this server any more/, 'Check again', 'checkAgain'],
] as const)('%s: says why, and offers what helps', async (status, reason, action, called) => {
  const access = accessControl({ page: pageAfter('configured', status) })
  render(<AccessNotice access={access} />)
  expect(screen.getByText(reason)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: action }))
  expect(access[called]).toHaveBeenCalledOnce()
})

test('another workspace asks for a reload', async () => {
  const access = accessControl({ page: pageAfter('configured', OTHER) })
  render(<AccessNotice access={access} />)
  await userEvent.click(screen.getByRole('button', { name: 'Discard edits and reload' }))
  expect(access.reload).toHaveBeenCalledOnce()
})

test('a sign-in started here is waited for, and its failure said', () => {
  const page = pageAfter('configured', 'sign_in_required')
  const attempt = { phase: 'waiting', address: 'https://inventree.test/o' } as const
  const { rerender } = render(<AccessNotice access={accessControl({ page, attempt })} />)
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for you to sign in…')
  expect(screen.getByRole('link', { name: 'open the tab' })).toHaveAttribute(
    'href',
    attempt.address,
  )

  const failed = { phase: 'failed', reason: 'unavailable' } as const
  rerender(<AccessNotice access={accessControl({ page, attempt: failed })} />)
  expect(screen.getByText(/InvenTree couldn’t be reached/)).toBeVisible()
  expect(screen.queryByRole('status')).toBeNull()
})
