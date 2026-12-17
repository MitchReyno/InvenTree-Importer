import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { AgentReadinessDto } from '@invimport/contracts'
import { AGENT_READINESS_REFRESH_MS } from '#/agents/agent-readiness'
import { Settings } from '#/components/settings/Settings'
import { agentSettings } from '#/test/agent-settings'
import { agentSettingsServer } from '#/test/agent-settings-server'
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

afterEach(() => {
  vi.useRealTimers()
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

  test('a confirmed agent settings save reads again at once, and the strip clears', async () => {
    const server = agentSettingsServer(
      agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'opus' }),
    )
    const route = readinessRoute(refusedKey)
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
    expect(strip()).toHaveTextContent('No provider can run agents.')
    const reads = route.readiness.mock.calls.length

    route.answer = { state: 'ready' }
    const sessions = within(screen.getAllByRole('group', { name: 'Sessions at once' }).at(-1)!)
    fireEvent.click(sessions.getByRole('button', { name: 'One more' }))
    const bar = within(screen.getByRole('region', { name: 'Unsaved changes' }))
    // An unsaved edit reads nothing.
    await wait()
    expect(route.readiness).toHaveBeenCalledTimes(reads)
    fireEvent.click(bar.getByRole('button', { name: 'Save changes' }))
    await wait()

    expect(screen.getByText('Agent settings saved.')).toBeInTheDocument()
    expect(route.readiness).toHaveBeenCalledTimes(reads + 1)
    expect(screen.queryByText(/No provider can run agents/)).toBeNull()
  })
})
