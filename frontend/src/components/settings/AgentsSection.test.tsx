import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'
import type { AgentSessionListDto, AgentSettingsDto, ProviderStatusDto } from '@invimport/contracts'
import { fixtureScope, render } from '#/test/render'
import { serverQueryKey } from '#/queries/scope'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import { agentSettings, agentSettingsUpdate } from '#/test/agent-settings'
import { sessionListKey } from '#/agents/session-list'
import {
  bothOn,
  card,
  claudeSwitch,
  client,
  codex,
  draftUnderNewerSettings,
  Harness,
  initial,
  initialSelection,
  installAgentsSectionTest,
  MESSAGE,
  noneInUse,
  pageBar,
  pick,
  Primed,
  providerStatus,
  readiness,
  renderAgents,
  saved,
  signInHelp,
} from '#/test/agents-section'

vi.mock('#/debug/useReadiness', async () => {
  const { useSyncExternalStore } = await import('react')
  const { readiness } = await import('#/test/agents-readiness')
  return {
    useReadiness: () => {
      const web = useSyncExternalStore(readiness.subscribe, readiness.get)
      return { data: web ? { web } : undefined }
    },
  }
})

installAgentsSectionTest()

describe('the provider cards as the design draws them', () => {
  /** The top strip of a card: its name, pill and switch. */
  function strip(provider: string) {
    const name = within(screen.getByRole('group', { name: provider })).getByText(provider, {
      selector: 'b',
    })

    return { name, strip: name.parentElement?.parentElement as HTMLElement }
  }

  test('a light border parts the top strip from the body, and a provider that is off has a darker strip and a muted name', async () => {
    await renderAgents()
    const on = strip('Claude')
    expect(on.strip).toHaveStyle({
      'border-bottom-style': 'solid',
      'border-bottom-width': '1px',
      'border-bottom-color': 'var(--line)',
    })
    expect(on.strip).not.toHaveStyle({ 'background-color': 'var(--surface-2)' })
    expect(on.name).not.toHaveStyle({ color: 'var(--muted)' })

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Claude' })).getByRole('switch', { name: 'On' }),
    )
    const off = strip('Claude')
    expect(off.strip).toHaveStyle({ 'background-color': 'var(--surface-2)' })
    expect(off.name).toHaveStyle({ color: 'var(--muted)' })
  })

  test('a field’s label is grey and uppercase, above its control', async () => {
    await renderAgents()
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    for (const text of ['Sign-in', 'Default model and effort']) {
      const label = card.getByText(text)
      expect(label).toHaveStyle({ 'text-transform': 'uppercase', color: 'var(--muted)' })
    }
    const label = card.getByText('Sign-in')
    const control = card.getByRole('group', { name: 'Claude sign-in' })
    expect(label.compareDocumentPosition(control)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // Stacked: the label's row and the control share a column, not a line.
    expect(label.parentElement?.parentElement).toHaveStyle({ 'flex-direction': 'column' })
    expect(label.parentElement?.parentElement).toContainElement(control)
  })

  test('each explanation sits behind an info button: the sign-in’s beside the credential button', async () => {
    await renderAgents()
    const card = within(screen.getByRole('group', { name: 'Claude' }))
    const row = within(card.getByRole('group', { name: 'Claude credential' }))
    const help = row.getByRole('button', { name: 'About Claude’s sign-in' })
    // The design's "i" in a circle, not a question mark.
    expect(help.querySelector('circle')).not.toBeNull()
    expect(
      within(screen.getByRole('group', { name: 'Claude' }))
        .getByRole('button', { name: 'About Claude’s model list' })
        .querySelector('circle'),
    ).not.toBeNull()
  })

  test('Default provider is a plain row under the cards, not a card of its own', async () => {
    await renderAgents()
    const control = screen.getByRole('group', { name: 'Default provider' })
    expect(screen.getByRole('button', { name: 'About the default provider' })).toBeVisible()
    expect(control.closest('section')).toBe(
      screen.getByRole('group', { name: 'Claude' }).closest('section'),
    )
    expect(screen.queryByRole('region', { name: 'Default provider' })).not.toBeInTheDocument()
    // No separator line above it.
    const row = control.parentElement?.parentElement as HTMLElement
    expect(getComputedStyle(row).borderTopStyle).not.toBe('solid')
  })
})

test('a provider card’s switch, sign-in and default model save with the steps, in one request', async () => {
  const api = await renderAgents()
  const codex = screen.getByRole('group', { name: 'Codex' })
  fireEvent.click(within(codex).getByRole('switch', { name: 'On' }))
  fireEvent.click(within(codex).getByRole('button', { name: 'API key' }))
  // The key is checked in the card's dialog, so the help names no host environment variable.
  expect(signInHelp('Codex').queryByText('OPENAI_API_KEY')).not.toBeInTheDocument()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  // Codex's API-key list isn't read until the switch saves, so the ID is typed.
  pick(
    screen.getByRole('combobox', { name: 'Research' }),
    'Use “gpt-6.1-sol” with Codex',
    'gpt-6.1-sol',
  )
  pick(
    within(codex).getByRole('combobox', { name: 'Default model' }),
    'Use “gpt-6-luna” with Codex',
    'gpt-6-luna',
  )
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      agentSettingsUpdate(
        '7',
        { provider: 'claude', authentication: 'subscription', model: 'sonnet' },
        {
          providers: {
            claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
            codex: { enabled: true, authentication: 'api_key', default_model: 'gpt-6-luna' },
          },
          stage_selections: { research: { provider: 'codex', model: 'gpt-6.1-sol' } },
        },
      ),
    ),
  )
  expect(api.saveSettings).toHaveBeenCalledTimes(1)
})

test('searching a step’s picker and picking Sonnet sets the step to Claude with it, and saves', async () => {
  const api = client()
  api.settings.mockResolvedValue(bothOn)
  await renderAgents(api)
  pick(screen.getByRole('combobox', { name: 'Research' }), 'Sonnet 5.5 claude-sonnet-5-5', 'son')
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        stage_selections: { research: { provider: 'claude', model: 'claude-sonnet-5-5' } },
      }),
    ),
  )
})

test('a provider turned on with a default model picked in the same pause saves both', async () => {
  const api = client()
  api.settings.mockResolvedValue(
    agentSettings('7', initialSelection, {
      providers: {
        claude: { enabled: true, authentication: 'subscription', default_model: 'sonnet' },
        codex: { enabled: false, authentication: 'subscription', default_model: '' },
      },
    }),
  )
  await renderAgents(api)
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  pick(codex.getByRole('combobox', { name: 'Default model' }), 'GPT-6-Astra gpt-6-astra')
  fireEvent.click(codex.getByRole('switch', { name: 'On' }))
  expect(codex.getByRole('switch', { name: 'On' })).toBeChecked()
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        providers: expect.objectContaining({
          codex: { enabled: true, authentication: 'subscription', default_model: 'gpt-6-astra' },
        }),
      }),
    ),
  )
  expect(api.saveSettings).toHaveBeenCalledTimes(1)
})

test('on/off settings are switches and the default provider is a two-option segmented control', async () => {
  await renderAgents()
  expect(screen.getAllByRole('switch', { name: 'On' })).toHaveLength(2)
  expect(screen.getByRole('switch', { name: 'Suggest tags for new batches' })).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Allow public web pages' })).toBeVisible()
  expect(screen.getByRole('switch', { name: 'Parts · up to 250' })).toBeVisible()
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  const defaultProvider = within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!)
  expect(defaultProvider.getAllByRole('button').map((option) => option.textContent)).toEqual([
    'Claude',
    'Codex',
  ])
})

test('turning a provider off keeps its steps on their choice, with a warning, and sends nothing', async () => {
  const api = client()
  api.settings.mockResolvedValue(bothOn)
  await renderAgents(api)
  const research = within(screen.getByRole('group', { name: 'Research' }))
  expect(research.getByText('Codex · GPT-6-Luna')).toBeVisible()
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Codex' })).getByRole('switch', { name: 'On' }),
  )
  expect(research.getByText('Codex · GPT-6-Luna')).toBeVisible()
  expect(research.getByText('Codex is off. Choose another model or turn Codex on.')).toBeVisible()
  expect(
    within(screen.getAllByRole('group', { name: 'Default provider' }).at(-1)!).getByRole('button', {
      name: 'Codex',
    }),
  ).toHaveAttribute('aria-disabled', 'true')
  await new Promise((done) => setTimeout(done, 20))
  expect(api.saveSettings).not.toHaveBeenCalled()
})

test('on a fresh setup, the page is refused until a provider is on, and the text is kept', async () => {
  const api = client()
  api.settings.mockResolvedValue(agentSettings('0', null))
  await renderAgents(api, undefined, 'Instructions for every new batch')
  const instructions = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  fireEvent.change(instructions, { target: { value: 'Count reels by their labels.' } })
  await saved(() => expect(screen.getByText('Can’t save: 1 problem')).toBeVisible())
  expect(api.saveSettings).not.toHaveBeenCalled()
  expect(instructions).toHaveValue('Count reels by their labels.')
})

test('a save sends every subsection’s edit with the loaded values of the rest', async () => {
  const api = await renderAgents()
  const instructions = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  fireEvent.change(instructions, { target: { value: 'Count reels by their labels.' } })
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!).getByRole('button', {
      name: 'One fewer',
    }),
  )
  await saved(() =>
    expect(api.saveSettings).toHaveBeenLastCalledWith(
      agentSettingsUpdate('7', initialSelection, {
        session_concurrency: 2,
        new_batch_instructions: 'Count reels by their labels.',
      }),
    ),
  )
  expect(instructions).toHaveValue('Count reels by their labels.')
})

test('a description style over 500 characters shows the limit, and Save refuses the page', async () => {
  const api = await renderAgents()
  const style = screen.getByRole('textbox', { name: 'Part description style' })
  fireEvent.change(style, { target: { value: 'x'.repeat(501) } })
  expect(screen.getByText(/501 of 500 characters: shorten it to save/)).toBeVisible()
  await saved(() => expect(screen.getByText('Can’t save: 1 problem')).toBeVisible())
  expect(api.saveSettings).not.toHaveBeenCalled()
  expect(style).toHaveValue('x'.repeat(501))
})

test('picking a model holds the navigation guard until its save confirms', async () => {
  const dirty = vi.fn()
  await renderAgents(client(), dirty)
  pick(
    within(screen.getByRole('group', { name: 'Claude' })).getByRole('combobox', {
      name: 'Default model',
    }),
    'Opus 5.5 claude-opus-5-5',
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  await saved(() => expect(dirty).toHaveBeenLastCalledWith(false, undefined))
})

test('a newer read under unsaved changes asks for a reload, and nothing is saved over it', async () => {
  const api = await draftUnderNewerSettings()
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  // The draft stays on screen as it was.
  expect(claudeSwitch()).toBeChecked()
  expect(codex.getByText('GPT-6-Luna')).toBeVisible()
  const save = pageBar().getByRole('button', { name: 'Save changes' })
  expect(save).toHaveAccessibleDescription(`${MESSAGE}.`)
  fireEvent.click(save)
  expect(api.saveSettings).not.toHaveBeenCalled()

  fireEvent.click(pageBar().getByRole('button', { name: 'Reload' }))
  await waitFor(() => expect(claudeSwitch()).not.toBeChecked())
  expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument()
  expect(codex.queryByText('GPT-6-Luna')).not.toBeInTheDocument()
  expect(api.saveSettings).not.toHaveBeenCalled()
})

test('leaving and returning while the message shows opens the form on the newer settings', async () => {
  await draftUnderNewerSettings()
  fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
  fireEvent.click(screen.getByRole('button', { name: 'Return to Agents' }))

  await waitFor(() => expect(claudeSwitch()).not.toBeChecked())
  expect(screen.queryByText(MESSAGE)).not.toBeInTheDocument()
})

test('settings saved elsewhere have the cards wait for a status read made after them', async () => {
  const api = client()
  api.settings.mockResolvedValueOnce(initial).mockResolvedValue({ ...initial, revision: '9' })
  api.providerStatus.mockResolvedValue(providerStatus({ codex: codex('signed_in') }))
  await renderAgents(api)
  const row = within(screen.getByRole('group', { name: 'Codex' }))
  await row.findByRole('button', { name: 'Sign out' })
  const next = deferred<ProviderStatusDto>()
  api.providerStatus.mockReturnValue(next.promise)
  const before = api.providerStatus.mock.calls.length

  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))

  // The other save may have signed Codex out: the status from before it offers nothing.
  const button = await row.findByRole('button', { name: 'Sign-in…' })
  await waitFor(() =>
    expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.'),
  )
  // One read is asked for the newer settings, with no new provider check.
  expect(api.providerStatus.mock.calls.slice(before)).toEqual([[{ credentials: true }]])
  await act(async () =>
    next.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('9') })),
  )
  const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
  await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
  expect(api.providerStatus.mock.calls.slice(before)).toHaveLength(1)
})

test('a page that opens on settings newer than the status it holds waits for a newer status', async () => {
  const api = client()
  api.settings.mockResolvedValue({ ...initial, revision: '9' })
  const next = deferred<ProviderStatusDto>()
  // The first status was read before the other tab's save, which signed Codex out.
  api.providerStatus
    .mockResolvedValueOnce(providerStatus({ codex: codex('signed_in') }))
    .mockReturnValue(next.promise)
  await renderAgents(api)
  const row = within(screen.getByRole('group', { name: 'Codex' }))

  const button = await row.findByRole('button', { name: 'Sign-in…' })
  await waitFor(() => expect(api.providerStatus).toHaveBeenCalledTimes(2))
  expect(button).toHaveAccessibleDescription('The sign-in status isn’t known yet.')
  expect(row.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()

  await act(async () =>
    next.resolve(providerStatus({ codex: codex('signed_out'), credentials: noneInUse('9') })),
  )
  const signIn = await row.findByRole('button', { name: 'Sign in to ChatGPT…' })
  await waitFor(() => expect(signIn).not.toHaveAttribute('aria-disabled', 'true'))
})

test('an untouched page follows a newer read', async () => {
  const api = client()
  api.settings
    .mockResolvedValueOnce(initial)
    .mockResolvedValue({ ...initial, revision: '9', new_batch_instructions: 'Theirs' })
  await renderAgents(api)
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'Theirs',
    ),
  )
  expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
})

test('after a failed read the forms stay closed over cached settings until a read succeeds', async () => {
  const api = client()
  api.settings.mockRejectedValueOnce(new Error('offline'))
  render(
    <Primed>
      <Harness api={api} />
    </Primed>,
  )
  expect(await screen.findByText(/Settings unavailable/)).toBeVisible()
  // The cached settings show read-only: nothing in them can be focused or edited.
  expect(
    screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
  ).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
    ).toBeNull(),
  )
})

test('a first visit shows each subsection’s skeleton, not a loading line, until the settings land', async () => {
  const api = client()
  const read = deferred<AgentSettingsDto>()
  api.settings.mockReturnValueOnce(read.promise)
  render(<Harness api={api} />)

  expect(screen.queryByText(/Loading saved settings|Waiting for the saved settings/)).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  expect(screen.queryByRole('textbox', { name: 'Instructions for every new batch' })).toBeNull()

  await act(async () => {
    read.resolve(initial)
    await read.promise
  })
  expect(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
  ).toBeVisible()
})

test('a return visit shows the cached settings read-only at once, and editable once read', async () => {
  const api = client()
  const read = deferred<AgentSettingsDto>()
  api.settings.mockReturnValueOnce(read.promise)
  render(
    <Primed>
      <Harness api={api} />
    </Primed>,
  )
  const cached = screen.getByRole('textbox', { name: 'Instructions for every new batch' })
  expect(cached.closest('[inert]')).not.toBeNull()
  expect(screen.getByText('Showing saved data while it updates')).toBeInTheDocument()

  await act(async () => {
    read.resolve(initial)
    await read.promise
  })
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Instructions for every new batch' }).closest('[inert]'),
    ).toBeNull(),
  )
})

test('changing a sign-in and back leaves nothing unsaved', async () => {
  const dirty = vi.fn()
  await renderAgents(client(), dirty)
  const claude = within(screen.getByRole('group', { name: 'Claude' }))
  fireEvent.click(claude.getByRole('button', { name: 'API key' }))
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  fireEvent.click(claude.getByRole('button', { name: 'Subscription' }))
  expect(dirty).toHaveBeenLastCalledWith(false, undefined)
  expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
})

test('a save answering after leaving Agents reports nothing more', async () => {
  const dirty = vi.fn()
  const api = client()

  let finish: (value: AgentSettingsDto) => void = () => undefined

  api.saveSettings.mockImplementation(
    () => new Promise<AgentSettingsDto>((resolve) => (finish = resolve)),
  )
  await renderAgents(api, dirty)
  fireEvent.change(screen.getByRole('textbox', { name: 'Instructions for every new batch' }), {
    target: { value: 'Mine' },
  })
  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  fireEvent.click(screen.getByRole('button', { name: 'Leave Agents' }))
  dirty.mockClear()
  await act(async () => {
    finish({ ...initial, revision: '8', new_batch_instructions: 'Mine' })
    await new Promise((done) => setTimeout(done, 20))
  })
  expect(dirty).not.toHaveBeenCalled()
})

test('Suggest tags for new batches saves with the page', async () => {
  const api = await renderAgents()
  fireEvent.click(screen.getByRole('switch', { name: 'Suggest tags for new batches' }))
  await saved(() =>
    expect(api.saveSettings).toHaveBeenCalledWith(
      agentSettingsUpdate('7', initialSelection, { auto_tags_default: true }),
    ),
  )
})

test('editing a segmented control or the stepper reports unsaved input until the save confirms', async () => {
  const dirty = vi.fn()
  const api = await renderAgents(client(), dirty)
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Web research' }).at(-1)!).getByRole('switch', {
      name: 'Allow public web pages',
    }),
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  fireEvent.click(
    within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!).getByRole('button', {
      name: 'One more',
    }),
  )
  expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function))
  await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false, undefined))
})

test('the slot meter reads the agent sessions list and links to it', async () => {
  await renderAgents()

  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  expect(screen.getByRole('link', { name: 'See sessions' })).toHaveAttribute('href', '#agents')
})

test('Pause all agents uses the pause command the Agents page uses', async () => {
  const api = await renderAgents()
  fireEvent.click(await screen.findByRole('button', { name: 'Pause all agents' }))

  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(true))
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(2))
})

test('Pause all agents waits for a list read started after the last live hint, and is checked again when pressed', async () => {
  const api = client()
  const paused = await api.sessions()
  api.sessions.mockResolvedValue({ ...paused, paused_batch_ids: ['batch-a'] })
  const cache = createServerQueryClient()
  render(<Harness api={api} />, { cache })
  await screen.findByRole('group', { name: 'Claude' })
  const pause = await screen.findByRole('button', { name: 'Pause all agents' })
  const resume = screen.getByRole('button', { name: 'Resume all agents' })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))
  const registry = freshReads(cache)
  const key = sessionListKey(fixtureScope, { filter: 'all' })

  // A hint arrives: during the reconciliation delay the settled read predates it.
  act(() => registry.noteHint())
  expect(pause).toHaveAttribute('aria-disabled', 'true')
  expect(pause).toHaveAccessibleDescription('Updating…')
  fireEvent.click(pause)
  expect(api.pauseAll).not.toHaveBeenCalled()

  // Reconciliation queued behind a read that started before the hint: that read is not enough.
  const before = deferred<AgentSessionListDto>()
  const list = await api.sessions()
  api.sessions.mockReturnValueOnce(before.promise)
  act(() => {
    void cache.refetchQueries({ queryKey: key })
  })
  act(() => registry.noteHint())
  await act(async () => {
    before.resolve(list)
    await before.promise
  })
  expect(pause).toHaveAttribute('aria-disabled', 'true')
  expect(resume).toHaveAttribute('aria-disabled', 'true')

  // The reconciliation's own read lands, and Pause all is available again.
  await act(async () => {
    await cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))

  // A hint between the last render and the press is caught when pressed.
  await act(async () => {
    registry.noteHint()
    pause.click()
    resume.click()
  })
  expect(api.pauseAll).not.toHaveBeenCalled()
  expect(screen.queryByText(/Pausing failed/)).not.toBeInTheDocument()
  expect(pause).toHaveAccessibleDescription('Updating…')

  await act(async () => {
    await cache.invalidateQueries({ queryKey: key })
  })
  await waitFor(() => expect(pause).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(pause)
  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(true))
})

test('Resume all agents waits for a list read started after the last live hint', async () => {
  const api = client()
  const list = await api.sessions()
  api.sessions.mockResolvedValue({ ...list, paused_batch_ids: ['batch-a'] })
  const cache = createServerQueryClient()
  render(<Harness api={api} />, { cache })
  const resume = await screen.findByRole('button', { name: 'Resume all agents' })
  await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))

  act(() => freshReads(cache).noteHint())
  expect(resume).toHaveAccessibleDescription('Updating…')
  fireEvent.click(resume)
  expect(api.pauseAll).not.toHaveBeenCalled()

  await act(async () => {
    await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'agent-sessions') })
  })
  await waitFor(() => expect(resume).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(resume)
  await waitFor(() => expect(api.pauseAll).toHaveBeenCalledWith(false))
})

test('the slot meter compares slot use with the saved limit, not an unsaved one', async () => {
  const api = await renderAgents()
  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  const sessions = screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!
  fireEvent.click(within(sessions).getByRole('button', { name: 'One fewer' }))
  expect(screen.getByText('3 of 3 in use · 1 queued')).toBeVisible()

  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  expect(await screen.findByText('3 of 2 in use · 1 queued')).toBeVisible()
  expect(within(sessions).getByRole('status')).toHaveTextContent('2')
})

test('a settings read that was already running cannot replace a confirmed save', async () => {
  const api = client()

  let answerStale: (value: AgentSettingsDto) => void = () => undefined

  api.settings
    .mockResolvedValueOnce(initial)
    .mockImplementationOnce(() => new Promise((resolve) => (answerStale = resolve)))
  await renderAgents(api)
  expect(await screen.findByText('3 of 3 in use · 1 queued')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Read settings again' }))
  await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2))

  const sessions = screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!
  fireEvent.click(within(sessions).getByRole('button', { name: 'One fewer' }))
  await saved(() => expect(api.saveSettings).toHaveBeenCalled())
  expect(await screen.findByText('3 of 2 in use · 1 queued')).toBeVisible()
  await act(async () => {
    answerStale(initial)
    await new Promise((done) => setTimeout(done, 20))
  })

  expect(screen.getByText('3 of 2 in use · 1 queued')).toBeVisible()
})

describe('Web research', () => {
  const publicPages = () => screen.getByRole('switch', { name: 'Allow public web pages' })

  const datasheets = () =>
    screen.getByRole('switch', { name: 'Prefer manufacturer datasheets over distributor pages' })

  test('both settings start on, explain provider search and save with the page', async () => {
    const api = await renderAgents()
    expect(publicPages()).toBeChecked()
    expect(datasheets()).toBeChecked()
    expect(screen.getByRole('group', { name: 'Web research' })).toHaveAccessibleDescription(
      /sessions in the VM.*Provider web search stays on either way/,
    )
    fireEvent.click(publicPages())
    await saved(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        agentSettingsUpdate('7', initialSelection, {
          web: { public_pages: false, prefer_datasheets: true },
        }),
      ),
    )
  })

  test('a confirmed save re-reads the Processing reads and histories that say whether Start fresh is allowed', async () => {
    const cache = createServerQueryClient()
    const snapshot = serverQueryKey(fixtureScope, 'processing', 'batch-a')
    const page = serverQueryKey(fixtureScope, 'processing', 'batch-a', 'history', 'job', 'page')
    cache.setQueryData(snapshot, { cached: true })
    cache.setQueryData(page, { cached: true })
    const api = client()
    render(<Harness api={api} />, { cache })
    await screen.findByRole('group', { name: 'Claude' })
    expect(cache.getQueryState(snapshot)?.isInvalidated).toBe(false)

    fireEvent.click(publicPages())
    await saved(() => expect(api.saveSettings).toHaveBeenCalled())
    await waitFor(() => expect(cache.getQueryState(snapshot)?.isInvalidated).toBe(true))
    expect(cache.getQueryState(page)?.isInvalidated).toBe(true)
  })

  for (const saved of [
    { public_pages: false, prefer_datasheets: true },
    { public_pages: true, prefer_datasheets: false },
  ]) {
    test(`a profile without web access shows the saved ${JSON.stringify(saved)}, disabled`, async () => {
      readiness.set('unavailable')
      const user = userEvent.setup()
      const api = client()
      api.settings.mockResolvedValue({ ...initial, web: saved })
      await renderAgents(api)
      for (const [box, checked] of [
        [publicPages(), saved.public_pages],
        [datasheets(), saved.prefer_datasheets],
      ] as const) {
        expect(box).toHaveAttribute('aria-disabled', 'true')
        expect(box).toHaveAccessibleDescription(/no web access/)
        expect((box as HTMLInputElement).checked).toBe(checked)
        await user.click(box)
        expect((box as HTMLInputElement).checked).toBe(checked)
      }
      expect(within(card('Web research')).queryByRole('button', { name: 'Save' })).toBeNull()
      // These settings work elsewhere, so they don't claim to be coming later.
      expect(within(card('Web research')).getByText('Not for this profile')).toBeVisible()
      expect(within(card('Web research')).queryByText('Coming later')).toBeNull()
      expect(api.saveSettings).not.toHaveBeenCalled()
    })
  }

  test('a change made before readiness says there is no web access saves, and the disabled settings show it', async () => {
    readiness.set(undefined)
    const dirty = vi.fn()
    const api = await renderAgents(client(), dirty)
    fireEvent.click(publicPages())
    await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(true, expect.any(Function)))
    act(() => readiness.set('unavailable'))
    await saved(() => expect(api.saveSettings).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(publicPages()).not.toBeChecked())
    expect(publicPages()).toHaveAttribute('aria-disabled', 'true')
    expect(dirty).toHaveBeenLastCalledWith(false, undefined)
  })
})
