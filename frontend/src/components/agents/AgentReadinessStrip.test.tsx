import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentReadinessDto } from '@invimport/contracts'
import { AGENT_READINESS_REFRESH_MS, READINESS_FIX_HASH } from '#/agents/agent-readiness'
import { subsectionHeadingId } from '#/components/settings/agents/AgentSubsection'
import { Settings } from '#/components/settings/Settings'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer, type AgentSettingsServer } from '#/test/agent-settings-server'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { AgentReadinessStrip } from './AgentReadinessStrip'

vi.mock('#/debug/useReadiness', () => ({
  useReadiness: () => ({ data: { web: 'available' } }),
}))

const refusedKey: AgentReadinessDto = {
  state: 'no_provider_can_run',
  reasons: { claude: 'refused', codex: 'off' },
}

/** A readiness route whose answer the test changes, as a save or a fix would. */
function readinessRoute(first: AgentReadinessDto) {
  const route = {
    answer: first as AgentReadinessDto | Error,
    readiness: vi.fn(async () => {
      if (route.answer instanceof Error) {
        throw route.answer
      }
      return route.answer
    }),
  }
  return route
}

/** Lets timers and the promises they start run. */
async function wait(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

/** A read a timer started answers, and the answer reaches the page a tick later. */
async function settle() {
  await wait(1)
}

function strip() {
  return screen.queryByRole('alert')
}

/** The strip above Settings › Agents, both reading one server, with the page loaded. */
async function settingsUnderStrip(
  server: AgentSettingsServer,
  route: ReturnType<typeof readinessRoute>,
) {
  render(
    <>
      <AgentReadinessStrip client={route} />
      <Settings
        section="agents"
        returnTo={undefined}
        agents={{ ...server.asClient(), readiness: route.readiness }}
        onDirtyChange={() => undefined}
        replaceSubsection={vi.fn()}
      />
    </>,
  )
  await screen.findByRole('group', { name: 'Claude' })
  vi.useFakeTimers()
  await wait()
}

/** Changes one setting and presses Save. */
function saveOneChange() {
  const sessions = within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!)
  fireEvent.click(sessions.getByRole('button', { name: 'One more' }))
  const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
  fireEvent.click(bar.getByRole('button', { name: 'Save changes' }))
}

function noProviderWarning() {
  return screen.queryByText(/No provider can run agents/)
}

/** The strip beside a heading with the Providers subsection's id, at the given address. */
function stripAt(hash: string) {
  location.hash = hash
  const reopened = vi.fn()
  render(
    <>
      <AgentReadinessStrip client={readinessRoute(refusedKey)} onProvidersReopened={reopened} />
      <h2 id={subsectionHeadingId('providers')} tabIndex={-1}>
        Providers
      </h2>
    </>,
  )
  return reopened
}

afterEach(() => {
  vi.useRealTimers()
  history.replaceState(null, '', location.pathname + location.search)
})

describe('the agent readiness strip', () => {
  test('says no provider can run agents, why, and where to fix it', async () => {
    vi.useFakeTimers()
    render(<AgentReadinessStrip client={readinessRoute(refusedKey)} />)
    await wait()

    expect(strip()).toHaveTextContent(
      'No provider can run agents. New agent sessions won’t start: Claude’s credential was refused, and Codex is off.',
    )
    expect(
      within(strip()!).getByRole('link', { name: 'Fix in Settings › Agents' }),
    ).toHaveAttribute('href', '#settings/agents/providers')
  })

  test('says the default provider can’t run and that Default steps will fail', async () => {
    vi.useFakeTimers()
    const route = readinessRoute({
      state: 'default_cannot_run',
      provider: 'claude',
      reason: 'turn_refused',
    })
    render(<AgentReadinessStrip client={route} />)
    await wait()

    expect(strip()).toHaveTextContent(
      'Claude, the default provider, can’t run agents. Its last session couldn’t sign in. Steps set to Default will fail.',
    )
  })

  test('shows nothing while agents can run or before the first answer', async () => {
    vi.useFakeTimers()
    render(<AgentReadinessStrip client={readinessRoute({ state: 'ready' })} />)
    expect(strip()).toBeNull()
    await wait()

    expect(strip()).toBeNull()
  })

  test('reads again every minute, and goes once its cause is fixed', async () => {
    vi.useFakeTimers()
    const route = readinessRoute(refusedKey)
    render(<AgentReadinessStrip client={route} />)
    await wait()
    expect(strip()).not.toBeNull()

    route.answer = { state: 'ready' }
    await wait(AGENT_READINESS_REFRESH_MS - 1)
    expect(route.readiness).toHaveBeenCalledTimes(1)
    expect(strip()).not.toBeNull()
    await wait(1)
    await settle()

    expect(route.readiness).toHaveBeenCalledTimes(2)
    expect(strip()).toBeNull()
  })

  test('a read that fails takes the strip away, and the next answer brings it back', async () => {
    vi.useFakeTimers()
    const route = readinessRoute(refusedKey)
    render(<AgentReadinessStrip client={route} />)
    await wait()
    expect(strip()).not.toBeNull()

    route.answer = new Error('unreachable')
    await wait(AGENT_READINESS_REFRESH_MS)
    await settle()
    expect(strip()).toBeNull()

    route.answer = refusedKey
    await wait(AGENT_READINESS_REFRESH_MS)
    await settle()
    expect(strip()).not.toBeNull()
  })

  test('its link scrolls to Providers when the address already names it', async () => {
    vi.useFakeTimers()
    const reopened = stripAt(READINESS_FIX_HASH)
    await wait()

    fireEvent.click(screen.getByRole('link', { name: 'Fix in Settings › Agents' }))

    expect(screen.getByRole('heading', { name: 'Providers' })).toHaveFocus()
    expect(reopened).toHaveBeenCalledTimes(1)
  })

  test('from any other address its link leaves the move to the address', async () => {
    vi.useFakeTimers()
    const reopened = stripAt('#settings/agents/sessions')
    await wait()

    fireEvent.click(screen.getByRole('link', { name: 'Fix in Settings › Agents' }))

    expect(screen.getByRole('heading', { name: 'Providers' })).not.toHaveFocus()
    expect(reopened).not.toHaveBeenCalled()
  })

  test('a save reads again only once it is confirmed, and the strip clears', async () => {
    const server = agentSettingsServer(
      agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'opus' }),
    )
    const route = readinessRoute(refusedKey)
    // The server's answer follows what it has committed: fixed by the save, not before it.
    route.readiness.mockImplementation(async () =>
      server.saved.revision === '7' ? refusedKey : { state: 'ready' },
    )
    await settingsUnderStrip(server, route)
    expect(strip()).toHaveTextContent('No provider can run agents.')
    const reads = route.readiness.mock.calls.length

    const commit = server.hold()
    saveOneChange()
    await wait()
    // Neither the unsaved edit nor the save still out reads anything.
    expect(route.readiness).toHaveBeenCalledTimes(reads)
    expect(noProviderWarning()).not.toBeNull()
    commit()
    await wait()

    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()
    expect(route.readiness).toHaveBeenCalledTimes(reads + 1)
    expect(noProviderWarning()).toBeNull()
  })

  test('a read that looked before the save is dropped, not shown after it', async () => {
    const server = agentSettingsServer(
      agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'opus' }),
    )
    const route = readinessRoute({ state: 'ready' })
    const beforeSave = deferred<AgentReadinessDto>()
    route.readiness.mockImplementationOnce(() => beforeSave.promise)
    await settingsUnderStrip(server, route)
    expect(route.readiness).toHaveBeenCalledTimes(1)

    saveOneChange()
    await wait()
    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()
    // The read after the save waits for the earlier request, which the server is still answering.
    expect(route.readiness).toHaveBeenCalledTimes(1)
    // No abort signal: the request is left to finish.
    expect(route.readiness).toHaveBeenCalledWith()
    beforeSave.resolve(refusedKey)
    await wait()

    expect(route.readiness).toHaveBeenCalledTimes(2)
    expect(noProviderWarning()).toBeNull()
  })
})
