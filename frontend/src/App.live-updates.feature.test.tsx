import { sessionList } from '#/test/agent-sessions'
import { act, screen, waitFor, within } from '@testing-library/react'
import { type ReactNode } from 'react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureHistory, fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { LIVE_PROTOCOL, validate } from '@invimport/contracts'
import { ApiClientsProvider } from './context'
import { snapshots } from './queries/snapshots'
import {
  batchId,
  fixture,
  response,
  warmUpBatchRoute,
  navigationServer,
  reviewManual,
  HandSocket,
  sentWrites,
  batchWithSockets,
  pastSaveDebounce,
} from './test/app-feature'

// Pre-transform lazy route modules before tests so parallel-suite load does not trigger 1s findBy timeouts.
beforeAll(async () => {
  await Promise.all([
    import('./components/settings/Settings'),
    import('./components/agents/AgentSessions'),
  ])
  await warmUpBatchRoute()
})

afterEach(() => {
  clearPending('')
  clearPendingSends()
  clearUnsavedDrafts()
  snapshots.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  history.replaceState(null, '', location.pathname + location.search)
})

test('stale application observations disable settings until a fresh read', async () => {
  const cache = createServerQueryClient()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))

    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <ServerStateProvider scope={fixtureScope} client={cache}>
          {children}
        </ServerStateProvider>
      )
    }

    render(
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={reviewManual()}
        onDirtyChange={vi.fn()}
      />,
      { wrapper: Wrapper },
    )
    const title = await screen.findByLabelText('Batch title')
    expect(title).toBeEnabled()
    await act(() => vi.advanceTimersByTimeAsync(65_000))
    expect(screen.getByLabelText('Batch title')).toBeDisabled()
    await act(async () => {
      await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
      await vi.advanceTimersByTimeAsync(5_000)
    })
    await waitFor(() => expect(screen.getByLabelText('Batch title')).toBeEnabled())
  } finally {
    vi.useRealTimers()
  }
})

test('a failed attention refresh withholds the old running counts and says so', async () => {
  const cache = createServerQueryClient()

  const transport: typeof fetch = async () => response(fixture)

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const manual = manualClient(location.origin, 'a'.repeat(64), async () => {
    throw new Error('unexpected_manual_transport')
  })
  const counts = {
    questions: 0,
    failed: 0,
    jobs: 2,
    ready: 0,
    running: 2,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  const none = {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  // Reads succeed, before the batch is accepted too, until the refresh below fails.
  let failing = false
  const counted = {
    batch_id: fixture.id,
    revision: fixture.revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 2,
      lots: 0,
      paused: false,
      steps: { examine: counts, research: none, images: none, inventory: none },
    },
    review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: [],
    items_truncated: false,
  }
  const read = vi.fn(async () => {
    if (failing) {
      throw new Error('attention_unavailable')
    }
    return counted
  })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ attention: { read } }}>
      <Batch
        id={fixture.id}
        route={fixture.id}
        client={client}
        manual={manual}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const tabs = within(await screen.findByRole('navigation', { name: 'Batch' }))
  await tabs.findByRole('link', { name: 'Processing, working' })

  failing = true
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'attention', fixture.id) })
  })

  expect(await screen.findByText('Needs you unavailable')).toBeInTheDocument()
  expect(tabs.getByRole('link', { name: 'Processing' })).toBeInTheDocument()
})

test('a 1002 close names the update, and a save queued before it is never sent', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before update')
    // The idle save is queued, not yet sent, when the close arrives.
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED before update')
    expect(sentWrites()).toEqual([])
    // Only saved server reads are cached; the draft never is.
    const stored = Object.keys(sessionStorage).map((key) => sessionStorage.getItem(key))
    expect(stored.some((value) => value?.includes('UNSAVED before update'))).toBe(false)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('after a 1002 close, leaving the batch and coming back opens no socket and sends no write', async () => {
  const user = userEvent.setup()
  const { view } = await batchWithSockets()
  try {
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    const opened = HandSocket.opened.length

    // Navigate between settings and back to the batch while staying read-only.
    location.hash = '#settings/appearance'
    await screen.findByRole('heading', { name: 'Appearance' })
    location.hash = `#${batchId}/batch`
    // Back on the batch, its own reads land before the editor takes input.
    await waitFor(
      () => expect(screen.getByLabelText('Batch title').closest('[inert]')).toBeNull(),
      { timeout: 5000 },
    )
    const title = screen.getByLabelText('Batch title')
    expect(screen.getByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after update')
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED after update')
    expect(sentWrites()).toEqual([])
    expect(HandSocket.opened).toHaveLength(opened)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('navigating between the batch list, a batch, agents and settings keeps one live socket', async () => {
  history.replaceState(null, '', '#')
  navigationServer()
  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let connectionReads = 0
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/connection-status')) {
      connectionReads += 1
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList())
    }
    return baseServe(input, init)
  })
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const view = render(<App />)
  try {
    await screen.findByRole('link', { name: 'Open batch' })
    await waitFor(() => expect(HandSocket.opened).toHaveLength(1))
    const socket = HandSocket.opened[0]
    await waitFor(() => expect(connectionReads).toBeGreaterThanOrEqual(1))
    const beforeReady = connectionReads
    act(() => {
      socket.onopen?.()
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: [
            {
              stream_id: fixture.cursor.stream_id,
              sequence: fixture.cursor.sequence,
              batch_id: batchId,
            },
          ],
          truncated: false,
          history_id: fixtureHistory,
        }),
      })
    })
    await waitFor(() => expect(connectionReads).toBe(beforeReady + 1))
    const settledReads = connectionReads
    expect(socket.sent).toHaveLength(1)
    const subscription = JSON.parse(socket.sent[0]) as Record<string, unknown>
    expect(() => validate('LiveSubscribe', subscription)).not.toThrow()
    expect('batch_id' in subscription).toBe(false)

    location.hash = `#${batchId}/batch`
    await screen.findByLabelText('Batch title')
    location.hash = '#agents'
    await screen.findByRole('link', { name: 'Agent settings' })
    location.hash = '#settings/appearance'
    await screen.findByRole('heading', { name: 'Appearance' })
    location.hash = `#${batchId}/batch`
    await screen.findByLabelText('Batch title')
    location.hash = '#'
    await screen.findByRole('link', { name: 'Open batch' })

    // Let any debounce settle and verify route navigation neither replaced the socket nor reconciled reads.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(HandSocket.opened).toHaveLength(1)
    expect(HandSocket.opened[0]).toBe(socket)
    expect(socket.closed).toBe(false)
    expect(socket.sent).toHaveLength(1)
    expect(connectionReads).toBe(settledReads)

    act(() => {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'changed',
          protocol: LIVE_PROTOCOL,
          batch_id: batchId,
          stream_id: fixture.cursor.stream_id,
          sequence: String(BigInt(fixture.cursor.sequence) + 1n),
          reset: false,
          topics: ['capture'],
          progress_count: 0,
          status_covered: false,
        }),
      })
    })
    await waitFor(() => expect(connectionReads).toBe(settledReads + 1))
    expect(socket.closed).toBe(false)
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('a socket retired at its last-frame deadline still latches the page on a 1002 close', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const { view, title } = await batchWithSockets()
  try {
    const retired = HandSocket.opened.at(-1)!
    // No frame for over 30 s: the next foreground return retires the socket.
    await act(async () => vi.advanceTimersByTimeAsync(31_000))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(retired.onmessage).toBeNull())
    act(() => retired.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after expiry')
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(sentWrites()).toEqual([])
  } finally {
    view.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
