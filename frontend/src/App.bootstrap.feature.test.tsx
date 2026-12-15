import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'

import { healthReply, liveReady } from '@invimport/contracts/testing'

import { setDebugMode } from '#/test/debug-mode'

import App from './App'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { snapshots } from './queries/snapshots'
import {
  appServer,
  batchId,
  bootstrapFor,
  bootstrapsServed,
  FakeSocket,
  fakeSockets,
  fakeTime,
  fixture,
  pastDebounce,
  restoredHistory,
  retitled,
  warmUpBatchRoute,
  writesSent,
} from './test/app-feature'
import { deferred } from './test/deferred'
import { networkFailure } from './test/fake-intake'
import { render } from './test/render'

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

/** The page notices a restart, as it does when the tab regains focus. */
function refocus() {
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

const setupRequired = { status: 'setup_required', csrf_token: null } as const

// Accepted by the server, not only sent.
const subscribedWith = (socket: FakeSocket, token: string) =>
  socket.subscription?.csrf_token === token

test('until bootstrap is read the app shows a page skeleton, not a loading line', async () => {
  const server = appServer()
  server.on('GET /api/v1/bootstrap', () => new Promise(() => undefined))
  render(<App />)

  expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  expect(screen.getByText('Loading')).toHaveAttribute('role', 'status')
  await act(async () => undefined)
  server.intake.abandon()
})

test('a cold-start Intake outage recovers through HTTP and retries bootstrap without reloading', async () => {
  fakeTime()
  const server = appServer()
  let available = false
  server.on('GET /api/v1/bootstrap', (request) =>
    available
      ? bootstrapFor(request.history, { ...server.identity, ...setupRequired })
      : networkFailure('synthetic Intake outage'),
  )
  server.intake.on('GET /api/v1/health', () =>
    available ? {} : networkFailure('synthetic Intake outage'),
  )
  render(<App />)
  expect(await screen.findAllByText(/No connection to Intake/)).not.toHaveLength(0)
  available = true
  await act(async () => vi.advanceTimersByTimeAsync(5000))
  expect(await screen.findByRole('heading', { name: 'Local setup required' })).toBeVisible()
  expect(bootstrapsServed()).toBeGreaterThan(1)
})

test('a server without a database is named in the page, and the page sends no write, without a reload prompt', async () => {
  const user = fakeTime()
  history.replaceState(null, '', `#${batchId}/batch`)
  // The server is restarting: the first health probe finds nothing listening, the bootstrap is
  // read while it has no database, and it gains one before any other read. So the bootstrap
  // alone tells the page the server had none.
  const server = appServer({ phase: 'no_database' })
  let probes = 0
  server.on('GET /api/v1/health', () =>
    probes++ === 0 ? networkFailure('Intake is restarting') : healthReply(),
  )
  server.on('GET /api/v1/bootstrap', (request) => {
    if (request.history === null) {
      server.setPhase('online')
    }
    return bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf })
  })
  fakeSockets()
  const view = render(<App />)
  try {
    const title = await screen.findByLabelText('Batch title')
    expect(await screen.findByText(/running without its database/)).toBeVisible()
    expect(screen.queryByText(/reload the page/)).not.toBeInTheDocument()
    await waitFor(() => expect(title.closest('[inert]')).toBeNull())
    await user.clear(title)
    await user.type(title, 'UNSAVED without a database')
    await pastDebounce()
    expect(title).toHaveValue('UNSAVED without a database')
    expect(writesSent()).toEqual([])

    // Connection details name no update either.
    setDebugMode(true)
    await user.click(screen.getByRole('button', { name: 'Connection status' }))
    const panel = screen.getByRole('dialog', { name: 'Connection details' })
    expect(within(panel).queryByText(/update required/i)).toBeNull()
    expect(within(panel).queryByText(/reloading/)).toBeNull()
  } finally {
    setDebugMode(false)
    view.unmount()
  }
})

test('a configured server whose bootstrap names no history is from another build: no write is sent', async () => {
  const user = fakeTime()
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer()
  server.legacy = true
  const view = render(<App />)
  try {
    const title = await screen.findByLabelText('Batch title')
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED on a legacy server')
    await pastDebounce()
    expect(title).toHaveValue('UNSAVED on a legacy server')
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
  }
})

test('a boundary whose replacement is no-database keeps discard controls available and adopts read-only', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before no-database')
    // The server announced another history, then restarted without a database or configuration.
    server.on('GET /api/v1/bootstrap', (request) =>
      bootstrapFor(request.history, { ...server.identity, ...setupRequired }),
    )
    server.setPhase('no_database')
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))

    expect(await screen.findByText(/database was restored/)).toBeVisible()
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)

    expect(await screen.findByText(/running without its database/)).toBeVisible()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
  }
})

test('transitions between UUID and no-database during a dirty handoff invalidate the prepared bootstrap in both directions', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across B and none')
    let hold: ReturnType<typeof deferred<void>> | undefined
    server.on('GET /api/v1/bootstrap', async (request) => {
      const held = hold
      hold = undefined
      await held?.promise
      return request.history === null
        ? bootstrapFor(null, { ...server.identity, ...setupRequired })
        : bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf })
    })
    server.batch = retitled(fixture, 'Restored title')
    server.setPhase('online', { history: restoredHistory })

    // 1. Announce B, wait until B's bootstrap is prepared.
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())

    // 2. Server switches to no-database; health probe sees `none` and invalidates prepared B.
    server.setPhase('no_database')
    const noDatabaseBootstrap = deferred<void>()
    hold = noDatabaseBootstrap
    refocus()
    await waitFor(() => expect(load).toBeDisabled())

    // Release the no-database bootstrap so `none` becomes the prepared replacement.
    noDatabaseBootstrap.resolve()
    await waitFor(() => expect(load).toBeEnabled())

    // 3. Server comes back on B with the same UUID; health probe sees B and invalidates prepared `none`.
    server.setPhase('online', { history: restoredHistory })
    const againBootstrap = deferred<void>()
    hold = againBootstrap
    refocus()
    await waitFor(() => expect(load).toBeDisabled())

    againBootstrap.resolve()
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/running without its database/)).toBeNull()
  } finally {
    view.unmount()
  }
})

test('bringing the database online under a no-database dirty draft holds the boundary and keeps writes latched after adoption', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED no-database draft')

    // The server restarts without its database: the draft holds the boundary.
    server.setPhase('no_database')
    refocus()
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED no-database draft')

    // The database comes back restored before the operator discards the draft, so only adopting
    // the prepared no-database replacement latches writes.
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    server.batch = retitled(fixture, 'Restored title')
    // The restored process issues its own token, so only a socket subscribed after adoption has it.
    const restoredToken = 'd'.repeat(64)
    server.csrf = restoredToken
    server.setPhase('online', { history: restoredHistory })
    const adoptedAt = server.intake.requests.length
    await user.click(load)
    expect(await screen.findByText(/running without its database/)).toBeVisible()
    expect(screen.queryByText(/database was restored/)).toBeNull()

    // The page shows a Capture read the restored server sent after adoption, not the draft's.
    const restored = await screen.findByDisplayValue('Restored title')
    expect(screen.getByLabelText('Batch title')).toBe(restored)
    expect(server.intake.requests.slice(adoptedAt)).toContainEqual(
      expect.objectContaining({ path: `/api/v1/batches/${batchId}`, history: restoredHistory }),
    )
    // The socket in use was opened after adoption.
    await waitFor(() => expect(FakeSocket.opened.at(-1)!.afterRequests).toBeGreaterThan(adoptedAt))
    const adopted = FakeSocket.opened.at(-1)!
    adopted.open()
    await waitFor(() => expect(subscribedWith(adopted, restoredToken)).toBe(true))

    expect(screen.getByText(/running without its database/)).toBeVisible()
    await waitFor(() => expect(restored.closest('[inert]')).toBeNull())
    await user.clear(restored)
    await user.type(restored, 'Still read-only after adoption')
    await pastDebounce()
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
  }
})

test('a bootstrap refresh returning setup_required for a new history holds a dirty workspace behind the boundary', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before setup_required')
    server.on('GET /api/v1/bootstrap', (request) =>
      bootstrapFor(request.history, { ...server.identity, ...setupRequired }),
    )
    server.setPhase('online', { history: restoredHistory })

    FakeSocket.opened.at(-1)!.drop(1006)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED before setup_required')

    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)

    expect(await screen.findByRole('heading', { name: 'Local setup required' })).toBeVisible()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
  }
})

test('bringing the database online under no-database allows same-history CSRF refresh on restart while keeping writes latched', async () => {
  const user = fakeTime()
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer({ phase: 'no_database' })
  server.csrf = 'a'.repeat(64)
  fakeSockets()
  // Health probes sent while offline land after adoption, so only the bootstrap names no database.
  const slowHealth = deferred<void>()
  server.on('GET /api/v1/health', async (request) => {
    if (request.history === null) {
      await slowHealth.promise
    }
    return healthReply()
  })

  const view = render(<App />)
  try {
    // With no database there is no Capture, and the live upgrade is refused.
    await waitFor(() => expect(screen.getByText(/running without its database/)).toBeVisible())
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(screen.queryByLabelText('Batch title')).toBeNull()
    const offline = [...FakeSocket.opened]

    // The database comes online with a new token; the clean tab adopts it while staying read-only.
    server.csrf = 'b'.repeat(64)
    server.setPhase('online')
    refocus()
    // The first bootstrap the online server serves is the one the page adopts.
    const onlineFrom = server.phases[0].requests

    const adoptedAt = () =>
      server.intake.requests.findIndex(
        (request, index) => index >= onlineFrom && request.path === '/api/v1/bootstrap',
      )

    await waitFor(() => expect(adoptedAt()).toBeGreaterThanOrEqual(0))
    await waitFor(() =>
      expect(FakeSocket.opened.at(-1)!.afterRequests).toBeGreaterThan(adoptedAt()),
    )
    const socket1 = FakeSocket.opened.at(-1)!
    slowHealth.resolve()
    expect(offline).not.toContain(socket1)
    expect(offline.every((socket) => socket.refused && !socket.isOpen)).toBe(true)
    expect(offline.flatMap((socket) => socket.sent)).toEqual([])
    socket1.open()
    await waitFor(() => expect(subscribedWith(socket1, 'b'.repeat(64))).toBe(true))

    // The web server restarts on the same history with a rotated token. The restart terminates
    // its sockets, the replacement refuses a subscription naming the old token with 1008, and the
    // page refreshes its token until it subscribes with the new one.
    const fresh = 'c'.repeat(64)
    server.csrf = fresh
    server.setPhase('online')
    socket1.drop(1006)
    let socket2 = socket1
    for (let attempt = 0; attempt < 5 && !subscribedWith(socket2, fresh); attempt++) {
      const previous = socket2
      await act(async () => vi.advanceTimersByTimeAsync(2_000))
      await waitFor(() => expect(FakeSocket.opened.at(-1)).not.toBe(previous))
      socket2 = FakeSocket.opened.at(-1)!
      socket2.open()
      await waitFor(() => expect(socket2.sent.length).toBeGreaterThan(0))
    }
    expect(subscribedWith(socket2, fresh)).toBe(true)
    expect(new Set(server.phases.slice(1).map((phase) => phase.history))).toEqual(
      new Set([server.history]),
    )
    expect(await screen.findByText(/running without its database/)).toBeVisible()

    const remountedTitle = await screen.findByLabelText('Batch title')
    await waitFor(() => expect(remountedTitle.closest('[inert]')).toBeNull())
    await user.clear(remountedTitle)
    await user.type(remountedTitle, 'Still read-only after token refresh')
    await pastDebounce()
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
  }
})
