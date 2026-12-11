import { act, screen, waitFor, within } from '@testing-library/react'
import { fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { snapshots } from './queries/snapshots'
import { deferred } from './test/deferred'
import { setDebugMode } from '#/test/debug-mode'
import {
  batchId,
  fixture,
  response,
  warmUpBatchRoute,
  navigationServer,
  HandSocket,
  sentWrites,
  batchWithSockets,
  pastSaveDebounce,
  restoredHistory,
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

test('until bootstrap is read the app shows a page skeleton, not a loading line', () => {
  vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => undefined))
  render(<App />)

  expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  expect(screen.getByText('Loading')).toHaveAttribute('role', 'status')
})

test('a cold-start Intake outage recovers through HTTP and retries bootstrap without reloading', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  let available = false
  let bootstraps = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/bootstrap')) {
      bootstraps += 1
      if (available) {
        return response({
          mode: 'development-key',
          banner: 'Single-operator development mode — not a verified human session',
          status: 'setup_required',
          actor_id: fixture.actor_id,
          target_id: fixtureScope.targetId,
          target_context_id: fixture.target_context_id,
          mutation_enabled: false,
          permission_gate: 'deferred_T11',
          csrf_token: null,
        })
      }
    }
    if (available && path.endsWith('/health')) {
      return response({ status: 'ok', api_version: 'bench-intake-app/1' })
    }
    throw new Error('synthetic Intake outage')
  })
  try {
    render(<App />)
    expect(await screen.findAllByText(/No connection to Intake/)).not.toHaveLength(0)
    available = true
    await act(async () => vi.advanceTimersByTimeAsync(5000))
    expect(await screen.findByRole('heading', { name: 'Local setup required' })).toBeVisible()
    expect(bootstraps).toBeGreaterThan(1)
  } finally {
    vi.useRealTimers()
  }
})

test('a server without a database is named in the page, and the page sends no write, without a reload prompt', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  const serve = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await serve(input, init)
    const headers = new Headers(response.headers)
    headers.set('x-intake-history', 'none')
    return new Response(await response.text(), { status: response.status, headers })
  })

  const writes = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([, init]) => !['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase()),
      )

  const user = userEvent.setup()
  const view = render(<App />)
  try {
    const title = await screen.findByLabelText('Batch title')
    expect(await screen.findByText(/running without its database/)).toBeVisible()
    expect(screen.queryByText(/reload the page/)).not.toBeInTheDocument()
    await user.clear(title)
    await user.type(title, 'UNSAVED without a database')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
    })
    expect(title).toHaveValue('UNSAVED without a database')
    expect(writes()).toEqual([])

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
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  const serve = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await serve(input, init)
    if (!String(input).endsWith('/bootstrap')) {
      return response
    }
    const { history_id: _omitted, ...legacy } = await response.json()
    return new Response(JSON.stringify(legacy), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  const user = userEvent.setup()
  const view = render(<App />)
  try {
    const title = await screen.findByLabelText('Batch title', undefined, { timeout: 5000 })
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED on a legacy server')
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED on a legacy server')
    expect(sentWrites()).toEqual([])
  } finally {
    view.unmount()
  }
}, 30_000)

test('a boundary whose replacement is no-database keeps discard controls available and adopts read-only', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before no-database')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let switchedToNone = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      const original = await baseServe(input, init)
      if (path.endsWith('/bootstrap')) {
        switchedToNone = true
        const headers = new Headers(original.headers)
        headers.set('x-intake-history', 'none')
        const value = await original.json()
        const { history_id: _omitted, ...withoutHistory } = value
        return new Response(
          JSON.stringify({ ...withoutHistory, status: 'setup_required', csrf_token: null }),
          { status: 200, headers },
        )
      }
      if (!switchedToNone) {
        return original
      }
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', 'none')
      return new Response(await original.text(), { status: original.status, headers })
    })

    // Announce another history first to start the boundary.
    const ready = JSON.stringify({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
      truncated: false,
      history_id: restoredHistory,
    })
    act(() => HandSocket.opened.at(-1)!.onmessage?.({ data: ready }))

    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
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
    vi.unstubAllGlobals()
  }
}, 30_000)

test('transitions between UUID and no-database during a dirty handoff invalidate the prepared bootstrap in both directions', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across B and none')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let mode: 'b' | 'none' = 'b'
    let holdBootstrap: ReturnType<typeof deferred<Response>> | undefined
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (holdBootstrap && path.endsWith('/bootstrap')) {
        const pending = holdBootstrap
        holdBootstrap = undefined
        return pending.promise
      }
      const original = await baseServe(input, init)
      const headers = new Headers(original.headers)
      if (mode === 'none') {
        headers.set('x-intake-history', 'none')
        if (path.endsWith('/bootstrap')) {
          const { history_id: _omitted, ...withoutHistory } = await original.json()
          return new Response(
            JSON.stringify({ ...withoutHistory, status: 'setup_required', csrf_token: null }),
            { status: 200, headers },
          )
        }
        return new Response(await original.text(), { status: original.status, headers })
      }
      headers.set('x-intake-history', restoredHistory)
      let body = await original.text()
      try {
        const value = JSON.parse(body)
        if (value.history_id) {
          value.history_id = restoredHistory
        }
        if (value.id === batchId && typeof value.title === 'string') {
          value.title = 'Restored title'
        }
        body = JSON.stringify(value)
      } catch {
        // Not JSON: served as it is.
      }
      return new Response(body, { status: original.status, headers })
    })

    // 1. Announce B, wait until B's bootstrap is prepared.
    const readyB = JSON.stringify({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
      truncated: false,
      history_id: restoredHistory,
    })
    act(() => HandSocket.opened.at(-1)!.onmessage?.({ data: readyB }))
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())

    // 2. Server switches to no-database; health probe sees `none` and invalidates prepared B.
    mode = 'none'
    const noDbBootstrap = deferred<Response>()
    holdBootstrap = noDbBootstrap
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(load).toBeDisabled(), { timeout: 8000 })

    // Release the no-database bootstrap so `none` becomes the prepared replacement.
    const baseBootstrap = await (await baseServe('http://127.0.0.1/api/v1/bootstrap')).json()
    const { history_id: _omitted, ...noDbBody } = baseBootstrap
    noDbBootstrap.resolve(
      new Response(JSON.stringify({ ...noDbBody, status: 'setup_required', csrf_token: null }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': 'none' },
      }),
    )
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })

    // 3. Server comes back on B with the same UUID; health probe sees B and invalidates prepared `none`.
    mode = 'b'
    const bAgainBootstrap = deferred<Response>()
    holdBootstrap = bAgainBootstrap
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(load).toBeDisabled(), { timeout: 8000 })

    bAgainBootstrap.resolve(
      new Response(JSON.stringify({ ...baseBootstrap, history_id: restoredHistory }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': restoredHistory },
      }),
    )
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })
    await user.click(load)
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/running without its database/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

// TODO(#456): model the offline phase with real 404s on unregistered Capture/live routes and start dirty handoffs from a DB-backed tab.
test('bringing the database online under a no-database dirty draft holds the boundary and keeps writes latched after adoption', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let dbOnline = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await baseServe(input, init)
    const path = new URL(String(input)).pathname
    const headers = new Headers(response.headers)
    if (!dbOnline) {
      headers.set('x-intake-history', 'none')
      if (path.endsWith('/bootstrap')) {
        const value = await response.json()
        const { history_id: _omitted, ...withoutHistory } = value
        return new Response(JSON.stringify(withoutHistory), { status: response.status, headers })
      }
      return new Response(await response.text(), { status: response.status, headers })
    }
    headers.set('x-intake-history', restoredHistory)
    if (path.endsWith('/bootstrap')) {
      const value = await response.json()
      return new Response(JSON.stringify({ ...value, history_id: restoredHistory }), {
        status: response.status,
        headers,
      })
    }
    return new Response(await response.text(), { status: response.status, headers })
  })

  const user = userEvent.setup()
  const view = render(<App />)
  try {
    const title = await screen.findByLabelText('Batch title')
    expect(await screen.findByText(/running without its database/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED no-database draft')

    dbOnline = true
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED no-database draft')

    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)

    expect(await screen.findByText(/running without its database/)).toBeVisible()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a bootstrap refresh returning setup_required for a new history holds a dirty workspace behind the boundary', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before setup_required')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let switchedToSetup = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      const original = await baseServe(input, init)
      if (path.endsWith('/bootstrap')) {
        switchedToSetup = true
        const value = await original.json()
        const headers = new Headers(original.headers)
        headers.set('x-intake-history', restoredHistory)
        return new Response(
          JSON.stringify({
            ...value,
            status: 'setup_required',
            csrf_token: null,
            history_id: restoredHistory,
          }),
          { status: 200, headers },
        )
      }
      if (!switchedToSetup) {
        return original
      }
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', restoredHistory)
      return new Response(await original.text(), { status: original.status, headers })
    })

    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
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
    vi.unstubAllGlobals()
  }
}, 30_000)

// TODO(#456): model the offline phase with real 404s on unregistered Capture/live routes and wait for a post-adoption socket.
test('bringing the database online under no-database allows same-history CSRF refresh on restart while keeping writes latched', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const sentFrames: string[] = []
  const sendSpy = vi.spyOn(HandSocket.prototype, 'send').mockImplementation((data?: string) => {
    if (data) {
      sentFrames.push(data)
    }
  })

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let dbOnline = false
  let csrfToken = 'a'.repeat(64)
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await baseServe(input, init)
    const path = new URL(String(input)).pathname
    const headers = new Headers(response.headers)
    if (!dbOnline) {
      headers.set('x-intake-history', 'none')
      if (path.endsWith('/bootstrap')) {
        const value = await response.json()
        const { history_id: _omitted, ...withoutHistory } = value
        return new Response(JSON.stringify({ ...withoutHistory, csrf_token: csrfToken }), {
          status: response.status,
          headers,
        })
      }
      return new Response(await response.text(), { status: response.status, headers })
    }
    headers.set('x-intake-history', restoredHistory)
    if (path.endsWith('/bootstrap')) {
      const value = await response.json()
      return new Response(
        JSON.stringify({ ...value, csrf_token: csrfToken, history_id: restoredHistory }),
        { status: response.status, headers },
      )
    }
    return new Response(await response.text(), { status: response.status, headers })
  })

  const user = userEvent.setup()
  const view = render(<App />)
  try {
    await screen.findByLabelText('Batch title')
    expect(await screen.findByText(/running without its database/)).toBeVisible()

    // Bring the database online with a new token; clean tab auto-adopts UUID while staying read-only.
    dbOnline = true
    csrfToken = 'b'.repeat(64)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(HandSocket.opened.length).toBeGreaterThanOrEqual(1), {
      timeout: 8000,
    })
    const socket1 = HandSocket.opened.at(-1)!
    act(() => socket1.onopen?.())
    await waitFor(() =>
      expect(sentFrames.some((frame) => frame.includes('b'.repeat(64)))).toBe(true),
    )

    // Restart the web server on the same UUID with a rotated CSRF token: socket refuses 1008, then reconnects.
    csrfToken = 'c'.repeat(64)
    const openedBeforeRestart = HandSocket.opened.length
    act(() => socket1.onclose?.({ code: 1008 }))
    await waitFor(() => expect(HandSocket.opened.length).toBeGreaterThan(openedBeforeRestart), {
      timeout: 8000,
    })
    const socket2 = HandSocket.opened.at(-1)!
    act(() => socket2.onopen?.())
    await waitFor(() =>
      expect(sentFrames.some((frame) => frame.includes('c'.repeat(64)))).toBe(true),
    )
    expect(await screen.findByText(/running without its database/)).toBeVisible()

    const remountedTitle = await screen.findByLabelText('Batch title')
    await waitFor(() => expect(remountedTitle.closest('[inert]')).toBeNull(), { timeout: 5000 })
    await user.clear(remountedTitle)
    await user.type(remountedTitle, 'Still read-only after token refresh')
    await pastSaveDebounce()
    expect(sentWrites()).toEqual([])
  } finally {
    sendSpy.mockRestore()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)
