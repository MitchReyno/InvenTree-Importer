import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { retainedFailure } from '#/test/session-failure'
import { render } from '#/test/render'
import { FailureSummary } from './FailureSummary'

test('a failure’s advice is behind its help button', async () => {
  render(<FailureSummary failure={retainedFailure({ recovery: 'Sign in again.' })} />)

  expect(screen.queryByText('Sign in again.')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'What to do' }))
  expect(screen.getByText('Sign in again.')).toBeVisible()
})

test('one without a record has no advice to give', () => {
  const { container } = render(<FailureSummary />)
  expect(container).toHaveTextContent('Failed · the cause wasn’t recorded')
  expect(screen.queryByRole('button')).toBeNull()
})

test('one whose cause is not read yet says where it shows', () => {
  const { container } = render(<FailureSummary failure={retainedFailure()} unread />)
  expect(container).toHaveTextContent('Failed · its cause shows on the full session page')
  expect(screen.queryByRole('button')).toBeNull()
})
