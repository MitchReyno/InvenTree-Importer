import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'
import { agentSettings } from '#/test/agent-settings'
import { agentsPageCard } from '#/test/agents-page'

const settings = agentSettings('7', {
  provider: 'claude',
  authentication: 'subscription',
  model: 'opus',
})
const CARD = 'Provider and model per step'

const withCodex = (enabled: boolean) => ({
  providers: { ...settings.providers, codex: { ...settings.providers.codex, enabled } },
})

const choice = () => within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!)

const provider = (name: string) => choice().getByRole('button', { name })

test('each provider has its card, and only one turned on can be the default', async () => {
  await agentsPageCard(CARD, withCodex(false))
  expect(screen.getByRole('group', { name: 'Codex' })).toBeVisible()
  expect(provider('Claude')).toHaveAttribute('aria-pressed', 'true')
  expect(provider('Codex')).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(provider('Codex'))
  expect(provider('Claude')).toHaveAttribute('aria-pressed', 'true')
})

test('another default is saved with the page', async () => {
  const { save, server } = await agentsPageCard(CARD, withCodex(true))
  await userEvent.click(provider('Codex'))
  expect(provider('Codex')).toHaveAttribute('aria-pressed', 'true')
  await save()
  expect(server.sent()[0].default_provider).toBe('codex')
})

test('a default turned off stays chosen, with a warning until it is changed', async () => {
  await agentsPageCard(CARD, withCodex(true))
  expect(screen.queryByText(/is the default provider, but it’s off/)).toBeNull()
  const claude = within(screen.getByRole('group', { name: 'Claude' }))
  await userEvent.click(claude.getByRole('switch'))
  expect(provider('Claude')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Claude is the default provider, but it’s off')).toBeVisible()
  expect(screen.getByText(/Turn Claude on, or choose Codex\./)).toBeVisible()

  await userEvent.click(provider('Codex'))
  expect(screen.queryByText(/is the default provider, but it’s off/)).toBeNull()
})
