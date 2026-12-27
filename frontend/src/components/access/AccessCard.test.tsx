import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test } from 'vitest'
import { accessControl, pageAfter } from '#/test/access-control'
import { AccessCard } from './AccessCard'

const OTHER = { target_id: '70000000-0000-4000-8000-0000000000cc' }

const names = () => screen.getAllByRole('button').map((each) => each.textContent)

const title = () => screen.getByRole('heading').textContent

const elsewhere = { type: 'signed_out_elsewhere', unsaved: true } as const

describe('what an access page says and offers', () => {
  const unsaved = () => true

  test.each([
    [
      'signed out',
      pageAfter('sign_in_required'),
      'Sign in to Bench Intake',
      ['Sign in with InvenTree ↗'],
    ],
    [
      'after signing out here',
      pageAfter({ type: 'cleared', signedOut: 'here' }, 'sign_in_required'),
      'You’re signed out of Bench Intake',
      ['Sign in with InvenTree ↗'],
    ],
    ['not set up', pageAfter('setup_required'), 'Sign-in isn’t set up yet', ['Check again']],
    [
      'unverified',
      pageAfter('access_unverified'),
      'Your access couldn’t be checked',
      ['Try again', 'Sign out'],
    ],
    [
      'covered by a sign-out elsewhere',
      pageAfter('configured', elsewhere, 'sign_in_required'),
      'You signed out in another tab',
      ['Sign in with InvenTree ↗', 'Discard edits'],
    ],
    [
      'covered by a sign-out elsewhere, then unverified',
      pageAfter('configured', elsewhere, 'access_unverified'),
      'Your access couldn’t be checked',
      ['Try again', 'Sign out', 'Discard edits'],
    ],
    [
      'covered by a denial, then the session ended',
      pageAfter('configured', 'access_denied', 'sign_in_required'),
      'Your session has ended',
      ['Sign in with InvenTree ↗'],
    ],
    [
      'covered, with another workspace now',
      pageAfter('configured', 'access_denied', OTHER),
      'Reload to carry on',
      ['Discard edits and reload'],
    ],
  ])('%s', (_name, page, heading, buttons) => {
    render(<AccessCard access={accessControl({ page, unsaved })} outdated={false} />)
    expect(title()).toBe(heading)
    expect(names()).toEqual(buttons)
  })
})

test('an outdated page can only be reloaded', async () => {
  const access = accessControl({ page: pageAfter('access_denied') })
  render(<AccessCard access={access} outdated />)
  await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
  expect(access.reload).toHaveBeenCalledOnce()
  expect(names()).toEqual(['Reload'])
})

test('says edits are kept only where there are some', () => {
  const page = pageAfter('configured', 'access_denied')
  const { rerender } = render(<AccessCard access={accessControl({ page })} outdated={false} />)
  expect(screen.queryByText(/unsaved edits are kept/)).toBeNull()
  rerender(<AccessCard access={accessControl({ page, unsaved: () => true })} outdated={false} />)
  expect(screen.getByText('Your unsaved edits are kept in this tab.')).toBeVisible()
})

test('signing out asks first when it would lose edits, and can be backed out of', async () => {
  const access = accessControl({
    page: pageAfter('configured', 'access_denied'),
    unsaved: () => true,
  })
  render(<AccessCard access={access} outdated={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(title()).toBe('Sign out and lose your unsaved edits?')
  expect(access.signOut).not.toHaveBeenCalled()

  await userEvent.click(screen.getByRole('button', { name: 'Keep edits' }))
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  await userEvent.click(screen.getByRole('button', { name: 'Sign out and discard' }))
  expect(access.signOut).toHaveBeenCalledOnce()
})

test('signing out without edits doesn’t ask', async () => {
  const access = accessControl({ page: pageAfter('access_unverified') })
  render(<AccessCard access={access} outdated={false} />)
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(access.signOut).toHaveBeenCalledOnce()
})

test('a first visit keeps focus where it is; signing out and later changes read out the title', () => {
  const { rerender, unmount } = render(
    <AccessCard access={accessControl({ page: pageAfter('sign_in_required') })} outdated={false} />,
  )
  expect(document.body).toHaveFocus()
  rerender(
    <AccessCard access={accessControl({ page: pageAfter('access_denied') })} outdated={false} />,
  )
  expect(screen.getByRole('heading')).toHaveFocus()
  unmount()

  const signedOut = pageAfter({ type: 'cleared', signedOut: 'here' }, 'sign_in_required')
  render(<AccessCard access={accessControl({ page: signedOut })} outdated={false} />)
  expect(screen.getByRole('heading')).toHaveFocus()
})
