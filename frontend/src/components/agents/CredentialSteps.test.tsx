import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { CredentialSteps } from './CredentialSteps'

test.each([
  ['claude', 'subscription', 'claude setup-token', 'sk-ant-oat01-', null, 'plan’s usage limits'],
  ['claude', 'api_key', null, 'sk-ant-', 'https://console.anthropic.com/settings/keys', 'Console'],
  ['codex', 'api_key', null, 'sk-proj-', 'https://platform.openai.com/api-keys', 'OpenAI Platform'],
] as const)(
  '%s %s says where to get it and what it bills',
  (provider, method, command, prefix, page, billing) => {
    const { container } = render(
      <CredentialSteps
        kind={{ provider, method } as Parameters<typeof CredentialSteps>[0]['kind']}
      />,
    )

    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    const codes = [...container.querySelectorAll('code')].map((code) => code.textContent)
    expect(codes).toEqual(command ? [command, prefix] : [prefix])
    expect(container.querySelector('p')).toHaveTextContent(billing)
    expect(container.querySelector('p')).toHaveTextContent('never shown again')
    if (page) {
      expect(screen.getByRole('link')).toHaveAttribute('href', page)
      expect(screen.getByRole('link')).toHaveAttribute('rel', 'noreferrer')
    } else {
      expect(screen.queryByRole('link')).toBeNull()
    }
  },
)
