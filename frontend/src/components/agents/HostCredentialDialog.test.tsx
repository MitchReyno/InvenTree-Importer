import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render } from '#/test/render'
import { HostCredentialDialog } from './HostCredentialDialog'

test.each([
  ['claude', 'api_key', 'Claude API key', 'ANTHROPIC_API_KEY'],
  ['codex', 'api_key', 'Codex API key', 'OPENAI_API_KEY'],
  ['claude', 'subscription', 'Claude subscription sign-in', 'claude auth login'],
  ['codex', 'subscription', 'Codex subscription sign-in', 'codex login'],
] as const)('%s with %s says where it lives on the host', (provider, method, title, command) => {
  render(<HostCredentialDialog provider={provider} method={method} onClose={vi.fn()} />)

  const dialog = screen.getByRole('dialog', { name: title })
  expect(dialog.querySelectorAll('p')).toHaveLength(1)
  expect(dialog.querySelector('code')).toHaveTextContent(command)
  expect(screen.queryByRole('textbox')).toBeNull()
})

test('it closes when done', async () => {
  const onClose = vi.fn()
  render(<HostCredentialDialog provider="claude" method="api_key" onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})
