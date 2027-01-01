import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSettingsDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import { AgentsSection } from '#/components/settings/AgentsSection'

const claude = { provider: 'claude', authentication: 'subscription', model: 'opus' } as const

async function show(changes: Partial<AgentSettingsDto> = {}) {
  const server = agentSettingsServer({ ...agentSettings('7', claude), ...changes })
  render(<AgentsSection client={server.asClient()} onDirtyChange={vi.fn()} />)
  await screen.findByRole('group', { name: 'Claude' })
  const card = within(screen.getAllByRole('region', { name: 'Unsure values' }).at(-1)!)
  return { server, card, user: userEvent.setup() }
}

describe('UnsureValuesForm', () => {
  it('saves what a Low value does and the important fields with the rest of the page', async () => {
    const { server, card, user } = await show()
    expect(card.getByRole('radio', { name: /^Use it, marked unconfirmed/ })).toBeChecked()
    await user.click(card.getByRole('radio', { name: /^Wait for my answer/ }))
    await user.click(card.getByRole('switch', { name: 'Condition' }))
    await user.click(card.getByRole('switch', { name: 'Quantity' }))
    expect(card.getAllByRole('img', { name: 'Changed, not saved' })).toHaveLength(2)
    expect(screen.getByText('Low-confidence values, Important fields')).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(server.sent()).toEqual([
      expect.objectContaining({ low_confidence: 'holding', important_fields: ['condition'] }),
    ])
  })

  it('shows MPN and manufacturer as always important, with no control to change them', async () => {
    const { card } = await show()
    expect(card.getAllByText('Always important')).toHaveLength(2)
    expect(card.getAllByRole('switch').map((item) => item.closest('label')?.textContent)).toEqual([
      'Quantity',
      'Packaging',
      'Date code',
      'Condition',
    ])
  })

  it('is unchanged when a field is cleared and marked again, whatever order it was saved in', async () => {
    const { card, user } = await show({ important_fields: ['quantity', 'condition'] })
    await user.click(card.getByRole('switch', { name: 'Quantity' }))
    expect(screen.getByText('1 unsaved change')).toBeVisible()
    await user.click(card.getByRole('switch', { name: 'Quantity' }))
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument()
  })
})
