import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import type { AgentSettingsDto } from '@invimport/contracts'
import { AgentsSection } from '#/components/settings/AgentsSection'
import { agentSettings } from './agent-settings'
import { agentSettingsServer } from './agent-settings-server'
import { render } from './render'

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const

/** The whole Agents page over a settings server, with one of its cards to work in. */
export async function agentsPageCard(name: string, changes: Partial<AgentSettingsDto> = {}) {
  const server = agentSettingsServer({ ...agentSettings('7', claude), ...changes })
  render(<AgentsSection client={server.asClient()} onDirtyChange={vi.fn()} />)
  await screen.findByRole('group', { name: 'Claude' })
  const card = within(screen.getAllByRole('region', { name }).at(-1)!)

  const save = () => userEvent.click(screen.getByRole('button', { name: 'Save changes' }))

  return { card, save, server }
}
