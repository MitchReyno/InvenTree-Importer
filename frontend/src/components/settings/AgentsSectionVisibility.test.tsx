import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { AgentSessionListDto } from '@invimport/contracts'
import type { agentsClient } from '@invimport/contracts/client'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { agentSettings } from '#/test/agent-settings'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { AgentsSection } from './AgentsSection'

type ObserverEntry = { target: Element; callback: IntersectionObserverCallback }

function installFakeIntersectionObserver() {
  const entries = new Map<Element, ObserverEntry>()
  class FakeIntersectionObserver implements IntersectionObserver {
    readonly root = null
    readonly rootMargin = '0px'
    readonly scrollMargin = '0px'
    readonly thresholds = [0]
    private readonly callback: IntersectionObserverCallback

    constructor(callback: IntersectionObserverCallback) {
      this.callback = callback
    }

    observe(target: Element) {
      entries.set(target, { target, callback: this.callback })
    }

    unobserve(target: Element) {
      entries.delete(target)
    }

    disconnect() {
      for (const [el, entry] of entries) {
        if (entry.callback === this.callback) {
          entries.delete(el)
        }
      }
    }

    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)

  function setVisible(sectionId: string, isIntersecting: boolean) {
    const heading = document.getElementById(`agents-${sectionId}`)
    const target = heading?.closest('section') ?? heading
    if (!target) {
      throw new Error(`section_not_found:${sectionId}`)
    }
    const observed = entries.get(target)
    if (!observed) {
      throw new Error(`section_not_observed:${sectionId}`)
    }
    act(() => {
      observed.callback(
        [{ target, isIntersecting } as unknown as IntersectionObserverEntry],
        {} as IntersectionObserver,
      )
    })
  }

  return { setVisible }
}

function makeAgentsClient(sessionsImpl?: () => Promise<AgentSessionListDto>) {
  const settings = vi.fn(async () => agentSettings('7', null))
  const sessions = vi.fn(
    sessionsImpl ??
      (async () =>
        sessionList({
          sessions: [
            sessionRow({ state: 'running', session_state: 'running', occupies_lane: true }),
          ],
          totals: { slots_in_use: 1, queued: 0, waiting: 0 },
        })),
  )
  const providerStatus = vi.fn(async () => ({
    claude: {
      state: 'not_saved' as const,
      checked_at: '2026-11-06T00:00:00Z',
      last_sign_in_failure: null,
    },
    codex: {
      state: 'signed_out' as const,
      checked_at: '2026-11-06T00:00:00Z',
      refreshing: false,
      last_sign_in_failure: null,
    },
  }))
  const modelCatalog = vi.fn(async () => ({
    providers: {
      claude: { source: 'builtin' as const, models: [], stale: false },
      codex: { source: 'builtin' as const, models: [], stale: false },
    },
  }))
  const pauseAll = vi.fn(async (paused: boolean) => ({ paused, batch_ids: [] }))
  return {
    settings,
    sessions,
    providerStatus,
    modelCatalog,
    pauseAll,
    client: {
      settings,
      sessions,
      providerStatus,
      modelCatalog,
      pauseAll,
      saveSettings: vi.fn(async () => ({ settings: agentSettings('8', null), revision: '8' })),
    } as unknown as ReturnType<typeof agentsClient>,
  }
}

let fetchSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    return new Response(
      JSON.stringify({
        status: 'ready',
        web: 'available',
        checks: [],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

test('editing Instructions across poll intervals makes zero Sessions or Web research reads; scrolling into view activates and exit stops polling', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const observer = installFakeIntersectionObserver()
  const api = makeAgentsClient()
  const cache = createServerQueryClient()
  render(<AgentsSection client={api.client} onDirtyChange={vi.fn()} subsection="instructions" />, {
    cache,
  })

  const instructionsInput = await screen.findByRole('textbox', {
    name: /Instructions for every new batch/i,
  })
  expect(api.sessions).toHaveBeenCalledTimes(0)
  expect(fetchSpy).toHaveBeenCalledTimes(0)

  // Edit instructions across multiple poll intervals while Sessions and Web research are offscreen.
  fireEvent.change(instructionsInput, { target: { value: 'Keep my draft intact' } })
  await act(() => vi.advanceTimersByTimeAsync(25_000))
  expect(api.sessions).toHaveBeenCalledTimes(0)
  expect(fetchSpy).toHaveBeenCalledTimes(0)
  expect(instructionsInput).toHaveValue('Keep my draft intact')

  // Scroll both Sessions and Web research into view (overlapping tall viewport).
  observer.setVisible('sessions', true)
  observer.setVisible('research', true)
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
  expect(instructionsInput).toHaveValue('Keep my draft intact')

  // Leave Sessions: polling stops across multiple intervals.
  observer.setVisible('sessions', false)
  const callsBeforeLeave = api.sessions.mock.calls.length
  await act(() => vi.advanceTimersByTimeAsync(25_000))
  expect(api.sessions).toHaveBeenCalledTimes(callsBeforeLeave)

  // Live hint arrives while offscreen; returning to Sessions requires a fresh read before Pause all enables.
  act(() => freshReads(cache).noteHint())
  const freshSessions = deferred<AgentSessionListDto>()
  api.sessions.mockReturnValueOnce(freshSessions.promise)
  observer.setVisible('sessions', true)
  await waitFor(() => expect(api.sessions).toHaveBeenCalledTimes(callsBeforeLeave + 1))

  const pauseAll = screen.getByRole('button', { name: 'Pause all agents' })
  expect(pauseAll).toHaveAttribute('aria-disabled', 'true')
  expect(instructionsInput).toHaveValue('Keep my draft intact')

  await act(async () => {
    freshSessions.resolve(
      sessionList({
        sessions: [sessionRow({ state: 'running', session_state: 'running', occupies_lane: true })],
        totals: { slots_in_use: 1, queued: 0, waiting: 0 },
      }),
    )
    await freshSessions.promise
  })
  await waitFor(() => expect(pauseAll).not.toHaveAttribute('aria-disabled'))
})

test('the settings are read again every 45 s only while the slot meter is in view', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const observer = installFakeIntersectionObserver()
  const api = makeAgentsClient()
  render(<AgentsSection client={api.client} onDirtyChange={vi.fn()} subsection="instructions" />)
  await screen.findByRole('textbox', { name: /Instructions for every new batch/i })
  await act(() => vi.advanceTimersByTimeAsync(50_000))
  expect(api.settings).toHaveBeenCalledTimes(1)

  observer.setVisible('sessions', true)
  await act(() => vi.advanceTimersByTimeAsync(50_000))
  expect(api.settings).toHaveBeenCalledTimes(2)
})

test('direct link to Web research reads readiness without reading Sessions, and readiness failure leaves unrelated settings usable', async () => {
  installFakeIntersectionObserver()
  fetchSpy.mockRejectedValueOnce(new Error('readiness_unavailable'))
  const api = makeAgentsClient()
  render(<AgentsSection client={api.client} onDirtyChange={vi.fn()} subsection="research" />)

  const instructionsInput = await screen.findByRole('textbox', {
    name: /Instructions for every new batch/i,
  })
  await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
  expect(api.sessions).toHaveBeenCalledTimes(0)
  // Unrelated settings remain editable despite readiness failure.
  fireEvent.change(instructionsInput, { target: { value: 'Still editable' } })
  expect(instructionsInput).toHaveValue('Still editable')
})
