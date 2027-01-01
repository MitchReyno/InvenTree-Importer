import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { HelpButton } from './HelpButton'

const explanation =
  'Group photos that belong together, such as the front and back of one packet. Groups are hints.'

test('names what it explains and shows the explanation as a tooltip', () => {
  render(<HelpButton label="About groups" explanation={explanation} />)
  const help = screen.getByRole('button', { name: 'About groups' })

  expect(help).toHaveAttribute('title', explanation)
  expect(help).toHaveAttribute('aria-expanded', 'false')
})

test('opens the explanation beside it; Escape closes it and returns focus', async () => {
  const user = userEvent.setup()
  render(<HelpButton label="About groups" explanation={explanation} />)
  const help = screen.getByRole('button', { name: 'About groups' })
  await user.click(help)

  const panel = await screen.findByRole('dialog', { name: 'About groups' })
  expect(panel).toHaveTextContent(explanation)
  expect(help).toHaveAttribute('aria-expanded', 'true')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(help).toHaveFocus()
})

test('shows its detail under the explanation, in the panel only', async () => {
  const user = userEvent.setup()
  render(
    <HelpButton
      label="About sign-in"
      explanation="Sessions sign in with your subscription."
      detail={<span>Saved today</span>}
    />,
  )
  const help = screen.getByRole('button', { name: 'About sign-in' })
  expect(screen.queryByText('Saved today')).not.toBeInTheDocument()
  expect(help).toHaveAttribute('title', 'Sessions sign in with your subscription.')

  await user.click(help)

  const panel = await screen.findByRole('dialog', { name: 'About sign-in' })
  expect(panel).toHaveTextContent('Sessions sign in with your subscription.Saved today')
})

test('an info button for something that may be out of date is marked as a warning', () => {
  render(
    <HelpButton label="About the list" explanation="Built-in list" variant="info" tone="warn" />,
  )
  expect(screen.getByRole('button', { name: 'About the list' })).toHaveAttribute(
    'data-tone',
    'warn',
  )
})
