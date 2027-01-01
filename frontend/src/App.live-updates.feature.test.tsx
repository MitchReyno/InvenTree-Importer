import { sessionList } from '#/test/agent-sessions'
import { agentSettings } from '#/test/agent-settings'
import { act, screen, waitFor, within } from '@testing-library/react'
import { type ReactNode } from 'react'
import { attentionClient, captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { classifyKey } from './queries/live-relevance'
import { QueryCache, type QueryKey } from '@tanstack/react-query'
import { fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { validate } from '@invimport/contracts'
import { liveChanged, liveReady } from '@invimport/contracts/testing'
import { ApiClientsProvider, RetainedPollIntervalContext } from './context'
import { snapshots } from './queries/snapshots'
import { networkFailure } from './test/fake-intake'
import {
  appServer,
  attentionOf,
  batchId,
  editedRead,
  fakeSockets,
  fakeTime,
  FakeSocket,
  fixture,
  pastDebounce,
  warmUpBatchRoute,
  writesSent,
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
  vi.useRealTimers()
  history.replaceState(null, '', location.pathname + location.search)
})

/** Renders the batch page with fake sockets, once its first socket is open. */
async function batchWithSockets() {
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer()
  fakeSockets()
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
  FakeSocket.opened.at(-1)!.open()
  return { server, view, title }
}

test('stale application observations disable settings until a fresh read', async () => {
  const cache = createServerQueryClient()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const server = appServer()
  try {
    const client = captureClient(location.origin, server.csrf, server.intake.fetch)

    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <ServerStateProvider scope={fixtureScope} client={cache}>
          {/* A connected live channel, so nothing polls Capture while it goes stale. */}
          <RetainedPollIntervalContext.Provider value={false}>
            {children}
          </RetainedPollIntervalContext.Provider>
        </ServerStateProvider>
      )
    }

    render(
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={manualClient(location.origin, server.csrf, server.intake.fetch)}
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
  const server = appServer()
  const client = captureClient(location.origin, server.csrf, server.intake.fetch)
  const manual = manualClient(location.origin, server.csrf, server.intake.fetch)
  const attention = attentionClient(location.origin, server.csrf, server.intake.fetch)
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
  // Reads succeed, before the batch is accepted too, until the refresh below fails.
  let failing = false
  const counted = attentionOf(fixture)
  counted.processing = {
    ...counted.processing,
    running: 2,
    steps: { ...counted.processing.steps, examine: counts },
  }
  server.on('GET /api/v1/batches/{id}/attention', () =>
    failing ? networkFailure('attention_unavailable') : counted,
  )
  // Attention counts come from their own read; the page needs no manual workspace for them.
  server.on('GET /api/v1/batches/{id}/manual', () => {
    throw new Error('unexpected manual workspace read')
  })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ attention }}>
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
  const user = fakeTime()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before update')
    // The idle save is queued, not yet sent, when the close arrives.
    FakeSocket.opened.at(-1)!.drop(1002)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastDebounce()
    expect(title).toHaveValue('UNSAVED before update')
    expect(writesSent()).toEqual([])
    // Only saved server reads are cached; the draft never is.
    const stored = Object.keys(sessionStorage).map((key) => sessionStorage.getItem(key))
    expect(stored.some((value) => value?.includes('UNSAVED before update'))).toBe(false)
  } finally {
    view.unmount()
  }
})

test('after a 1002 close, leaving the batch and coming back opens no socket and sends no write', async () => {
  const user = fakeTime()
  const { view } = await batchWithSockets()
  try {
    FakeSocket.opened.at(-1)!.drop(1002)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    const opened = FakeSocket.opened.length

    // Navigate between settings and back to the batch while staying read-only.
    location.hash = '#settings/appearance'
    await screen.findByRole('heading', { name: 'Appearance' })
    location.hash = `#${batchId}/batch`
    // Back on the batch, its own reads land before the editor takes input.
    await waitFor(() => expect(screen.getByLabelText('Batch title').closest('[inert]')).toBeNull())
    const title = screen.getByLabelText('Batch title')
    expect(screen.getByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after update')
    await pastDebounce()
    expect(title).toHaveValue('UNSAVED after update')
    expect(writesSent()).toEqual([])
    expect(FakeSocket.opened).toHaveLength(opened)
  } finally {
    view.unmount()
  }
})

test('navigating between the batch list, a batch, agents and settings keeps one live socket', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  history.replaceState(null, '', '#')
  const server = appServer()
  server
    .on('GET /api/v1/agent-settings', () =>
      agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'sonnet' }),
    )
    .on('GET /api/v1/agent-sessions', () => sessionList())

  const readsOf = (path: string) =>
    server.intake.requests.filter((request) => request.path === path).length

  const connectionReads = () => readsOf('/api/v1/connection-status')

  // Every read a route caches must be classified for live relevance.
  const built: QueryKey[] = []
  const build = QueryCache.prototype.build
  vi.spyOn(QueryCache.prototype, 'build').mockImplementation(function (
    this: QueryCache,
    ...args: Parameters<QueryCache['build']>
  ) {
    built.push(args[1].queryKey!)
    return build.apply(this, args)
  })

  fakeSockets()
  const view = render(<App />)
  try {
    await screen.findByRole('link', { name: 'Open batch' })
    await waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
    const socket = FakeSocket.opened[0]
    await waitFor(() => expect(connectionReads()).toBeGreaterThanOrEqual(1))
    const beforeReady = connectionReads()
    socket.open()
    socket.receive(liveReady([fixture], { history_id: server.history }))
    await waitFor(() => expect(connectionReads()).toBe(beforeReady + 1))
    const settledReads = connectionReads()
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
    await act(async () => vi.advanceTimersByTimeAsync(150))
    expect(FakeSocket.opened).toHaveLength(1)
    expect(FakeSocket.opened[0]).toBe(socket)
    expect(socket.closed).toBe(false)
    expect(socket.sent).toHaveLength(1)
    expect(connectionReads()).toBe(settledReads)

    // Another client edits the batch.
    server.batch = editedRead(server.batch, (read) => ({ ...read, title: 'Edited elsewhere' }))
    const listReads = readsOf('/api/v1/inbox')

    socket.receive(liveChanged(server.batch, ['capture']))
    // A capture frame refetches the batch list, a scope summary, but not the scope-only
    // connection read.
    await waitFor(() => expect(readsOf('/api/v1/inbox')).toBe(listReads + 1))
    expect(connectionReads()).toBe(settledReads)
    expect(socket.closed).toBe(false)
    expect(screen.queryByText(/This app needs an update/)).toBeNull()

    const scoped = built.filter((key) => key[0] === 'intake' || key[0] === 'session-brief')
    expect(scoped.length).toBeGreaterThan(5)
    expect(scoped.filter((key) => classifyKey(key)?.relevanceClass === undefined)).toEqual([])
  } finally {
    view.unmount()
  }
})

test('a socket retired at its last-frame deadline still latches the page on a 1002 close', async () => {
  const user = fakeTime()
  const { view, title } = await batchWithSockets()
  try {
    const retired = FakeSocket.opened.at(-1)!
    // No frame for over 30 s: the next foreground return retires the socket.
    await act(async () => vi.advanceTimersByTimeAsync(31_000))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(retired.onmessage).toBeNull())
    retired.drop(1002)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after expiry')
    await pastDebounce()
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
