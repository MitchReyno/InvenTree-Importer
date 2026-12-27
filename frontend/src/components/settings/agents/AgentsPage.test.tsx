import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { AgentsSection } from '#/components/settings/AgentsSection'
import type { BeforeLeave } from '#/navigation/useNavigationGuard'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
import { render } from '#/test/render'

const settings = agentSettings('7', {
  provider: 'claude',
  authentication: 'subscription',
  model: 'opus',
})
const bothOn = {
  ...settings,
  providers: { ...settings.providers, codex: { ...settings.providers.codex, enabled: true } },
}

async function show() {
  const server = agentSettingsServer(bothOn)
  const guard: { dirty: boolean; beforeLeave?: BeforeLeave } = { dirty: false }
  render(
    <AgentsSection
      client={server.asClient()}
      onDirtyChange={(dirty: boolean, beforeLeave?: BeforeLeave) => {
        Object.assign(guard, { dirty, beforeLeave })
      }}
    />,
  )
  await screen.findByRole('group', { name: 'Claude' })

  return { server, guard }
}

const chooseCodex = () =>
  userEvent.click(
    within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!).getByRole('button', {
      name: 'Codex',
    }),
  )

const bar = () => screen.queryByRole('region', { name: 'Unsaved changes' })

const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))

test('an edit anywhere on the page waits in its one Save bar', async () => {
  const { server, guard } = await show()
  expect(bar()).toBeNull()
  await chooseCodex()
  expect(bar()).toHaveTextContent('1 unsaved change')
  expect(guard.dirty).toBe(true)
  expect(server.sent()).toEqual([])
})

test('a confirmed save is announced, and focus returns to the page', async () => {
  const { server, guard } = await show()
  expect(screen.queryByText('Agent settings saved.')).toBeNull()
  await chooseCodex()
  await press('Save changes')
  expect(await screen.findByText('Agent settings saved.')).toBeInTheDocument()
  expect(server.sent()[0].default_provider).toBe('codex')
  expect(bar()).toBeNull()
  expect(guard.dirty).toBe(false)
  await waitFor(() => expect(document.body).not.toHaveFocus())
  expect(document.activeElement).toContainElement(screen.getByRole('group', { name: 'Claude' }))
})

test.each([
  ['Keep editing', 'stay'],
  ['Discard and leave', true],
])('leaving with unsaved changes asks first: %s', async (choice, answer) => {
  const { guard } = await show()
  await chooseCodex()
  const left = vi.fn()
  const leaving = Promise.resolve(guard.beforeLeave!()).then(left)
  expect(await screen.findByRole('dialog', { name: 'Discard 1 unsaved change?' })).toBeVisible()
  await press(choice)
  await leaving
  expect(left.mock.calls).toEqual([[answer]])
  expect(screen.queryByRole('dialog')).toBeNull()
})
