import { act, screen, waitFor, within } from '@testing-library/react'
import { fixtureHistory, render } from './test/render'
import { clearUnsavedDrafts, hasUnsavedDrafts, markUnsavedDraft } from './lifecycle/unsaved-drafts'
import { clearPending, editPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { LIVE_PROTOCOL } from '@invimport/contracts'
import { agentSettings } from '#/test/agent-settings'
import { snapshots } from './queries/snapshots'
import {
  attemptHeader,
  H,
  history as sessionHistoryDto,
  status as sessionStatusEntry,
} from '#/test/session-history'
import { deferred } from './test/deferred'
import {
  batchId,
  lotId,
  fixture,
  response,
  warmUpBatchRoute,
  navigationServer,
  HandSocket,
  sentWrites,
  batchWithSockets,
  pastSaveDebounce,
  restoredHistory,
  restoreServer,
  bootstrapReads,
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

test('a clean page that reads from a restored database starts again on its history, with a new socket', async () => {
  const { view } = await batchWithSockets()
  try {
    const earlier = HandSocket.opened.at(-1)!
    const readsBefore = bootstrapReads()
    const { accepted } = restoreServer()
    // An ordinary read (the page polls until a socket is ready) sees the restored history first.
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(bootstrapReads()).toBeGreaterThan(readsBefore)
    await waitFor(() => expect(HandSocket.opened.at(-1)).not.toBe(earlier))
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(accepted).toEqual([])
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('unsaved input across a restore is kept, never sent onto the restored history, and left only on request', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    const { accepted } = restoreServer()
    await user.clear(title)
    await user.type(title, 'UNSAVED across a restore')
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    const writesAtBoundary = sentWrites().length
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED across a restore')
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(accepted).toEqual([])
    expect(sentWrites()).toHaveLength(writesAtBoundary)
    expect(
      sentWrites().every(
        ([input, init]) =>
          new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get(
            'x-intake-history',
          ) !== restoredHistory,
      ),
    ).toBe(true)

    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(accepted).toEqual([])
    expect(sentWrites()).toHaveLength(writesAtBoundary)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a ready naming another history, or a head below the page’s cursor, starts the page again', async () => {
  const { view } = await batchWithSockets()
  try {
    const ready = (history_id: string, sequence: string) =>
      JSON.stringify({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: fixture.cursor.stream_id, sequence, batch_id: batchId }],
        truncated: false,
        history_id,
      })

    const first = HandSocket.opened.at(-1)!
    act(() => first.onmessage?.({ data: ready(fixtureHistory, '8') }))
    // The same history, but the stream's head moved backwards.
    act(() => first.onmessage?.({ data: ready(fixtureHistory, '7') }))
    await waitFor(() => expect(HandSocket.opened.at(-1)).not.toBe(first), { timeout: 8000 })
    expect(screen.queryByText(/This app needs an update/)).toBeNull()

    const second = HandSocket.opened.at(-1)!
    restoreServer()
    act(() => second.onmessage?.({ data: ready(restoredHistory, '3') }))
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    // The new mount's socket opens in an Effect after the restored data renders.
    await waitFor(() => expect(HandSocket.opened.at(-1)).not.toBe(second))
    expect(sentWrites()).toEqual([])
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a restored server with another context replaces nothing under unsaved input until the operator chooses', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    const { accepted } = restoreServer({
      targetContextId: '60000000-0000-4000-8000-0000000000cc',
    })
    await user.clear(title)
    await user.type(title, 'UNSAVED before another context')
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Discard unsaved input and load the restored data' }),
      ).toBeEnabled(),
    )
    // The restored bootstrap is read, but the workspace and its input stay as they were.
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED before another context')
    expect(accepted).toEqual([])
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('when the restored bootstrap can’t be read the page offers a retry and adopts nothing until it is', async () => {
  const user = userEvent.setup()
  const { view } = await batchWithSockets()
  try {
    const { recover } = restoreServer({ failBootstrap: true })
    const retry = await screen.findByRole('button', { name: 'Retry connection' }, { timeout: 8000 })
    expect(screen.getByText(/database was restored/)).toBeVisible()
    recover()
    await user.click(retry)
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an unsent message the navigation guard doesn’t track still holds the page for the operator', async () => {
  const { view } = await batchWithSockets()
  try {
    markUnsavedDraft('composer', true)
    restoreServer()
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    expect(screen.queryByDisplayValue('Restored title')).toBeNull()
    await userEvent.setup().click(load)
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    markUnsavedDraft('composer', false)
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a socket of the earlier history closing with 1002 after a restore doesn’t latch the restored page', async () => {
  const { view } = await batchWithSockets()
  try {
    const earlier = HandSocket.opened.at(-1)!
    restoreServer()
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
    act(() => earlier.onclose?.({ code: 1002 }))
    await pastSaveDebounce()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an in-flight chat send through the session composer holds the boundary until discarded', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  const baseServe = vi.mocked(fetch).getMockImplementation()!
  const heldInbox = deferred<Response>()
  let restored = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const historyId = restored ? restoredHistory : fixtureHistory
    const headers = { 'content-type': 'application/json', 'x-intake-history': historyId }
    if (path.endsWith(`/batches/${batchId}/processing`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          capture_revision: fixture.revision,
          runner_status: 'native_unverified',
          cursor: fixture.cursor,
          jobs: [
            {
              id: H.job,
              subject_id: lotId,
              stage: 'research',
              revision: '2',
              state: 'running',
              session_state: 'running',
              attempt_id: H.attempt,
              input_sha256: 'a'.repeat(64),
              attempt_number: '1',
              qualification: 'native_unverified',
              proposals: [],
              questions: [],
            },
          ],
        }),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
      const dto = sessionHistoryDto([
        sessionStatusEntry(1, 1, restored ? 'Restored session status' : 'Original session status'),
      ])
      return new Response(JSON.stringify(dto), { status: 200, headers })
    }
    if (path.endsWith(`/batches/${batchId}/attention`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          revision: fixture.revision,
          processing: {
            questions: 0,
            failed: 0,
            running: 1,
            lots: 1,
            paused: false,
            steps: {
              examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              research: { jobs: 1, running: 1, failed: 0, questions: 0, ready_lots: 0 },
              images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            },
          },
        }),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/inbox`)) {
      return heldInbox.promise
    }
    const original = await baseServe(input, init)
    if (!restored) {
      return original
    }
    let body = await original.text()
    try {
      const value = JSON.parse(body)
      if (value.history_id) {
        value.history_id = restoredHistory
      }
      body = JSON.stringify(value)
    } catch {
      // Not JSON: served as it is.
    }
    const nextHeaders = new Headers(original.headers)
    nextHeaders.set('x-intake-history', restoredHistory)
    return new Response(body, { status: original.status, headers: nextHeaders })
  })
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Hold this message across restore')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(sentWrites().some(([input]) => String(input).endsWith('/inbox'))).toBe(true),
    )
    expect(composer).toHaveValue('')
    expect(screen.getByText('Hold this message across restore')).toBeVisible()

    // Announce the restored history while the inbox send is still in flight.
    restored = true
    const readyRestored = JSON.stringify({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
      truncated: false,
      history_id: restoredHistory,
    })
    act(() => HandSocket.opened.at(-1)!.onmessage?.({ data: readyRestored }))

    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    // The in-flight send stays held on screen (and in the handoff notice) and is never silently dropped.
    expect(
      within(screen.getByRole('region', { name: 'Unconfirmed messages' })).getByText(
        'Hold this message across restore',
      ),
    ).toBeVisible()
    expect(screen.queryByText('Restored session status')).toBeNull()

    await user.click(load)
    expect(await screen.findByText('Restored session status', undefined, { timeout: 8000 })).toBe(
      screen.getByText('Restored session status'),
    )
    expect(screen.queryByText('Hold this message across restore')).toBeNull()
    heldInbox.resolve(
      new Response(JSON.stringify({ item_id: H.inboxItem, seq: '9' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
      }),
    )
    await pastSaveDebounce()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('navigating away from the session page while holding a chat draft across a restore is blocked and keeps the draft', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let restored = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const historyId = restored ? restoredHistory : fixtureHistory
    const headers = { 'content-type': 'application/json', 'x-intake-history': historyId }
    if (path.endsWith(`/batches/${batchId}/processing`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          capture_revision: fixture.revision,
          runner_status: 'native_unverified',
          cursor: fixture.cursor,
          jobs: [
            {
              id: H.job,
              subject_id: lotId,
              stage: 'research',
              revision: '2',
              state: 'running',
              session_state: 'running',
              attempt_id: H.attempt,
              input_sha256: 'a'.repeat(64),
              attempt_number: '1',
              qualification: 'native_unverified',
              proposals: [],
              questions: [],
            },
          ],
        }),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
      return new Response(
        JSON.stringify(sessionHistoryDto([sessionStatusEntry(1, 1, 'Working')])),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/attention`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          revision: fixture.revision,
          processing: {
            questions: 0,
            failed: 0,
            running: 1,
            lots: 1,
            paused: false,
            steps: {
              examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              research: { jobs: 1, running: 1, failed: 0, questions: 0, ready_lots: 0 },
              images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            },
          },
        }),
        { status: 200, headers },
      )
    }
    const original = await baseServe(input, init)
    if (!restored) {
      return original
    }
    const nextHeaders = new Headers(original.headers)
    nextHeaders.set('x-intake-history', restoredHistory)
    return new Response(await original.text(), { status: original.status, headers: nextHeaders })
  })
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Keep this draft across Back to Research')

    restored = true
    const readyRestored = JSON.stringify({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
      truncated: false,
      history_id: restoredHistory,
    })
    act(() => HandSocket.opened.at(-1)!.onmessage?.({ data: readyRestored }))
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()

    // Clicking Back to Research cannot silently unmount the composer and drop the draft.
    await user.click(screen.getByRole('link', { name: 'Back to Research' }))
    expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
    expect(composer).toHaveValue('Keep this draft across Back to Research')
    expect(location.hash).toBe(`#${batchId}/processing/research/sessions/${H.job}`)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an open Claude subscription token dialog keeps entered token across a restore until discarded from the modal', async () => {
  history.replaceState(null, '', '#settings/agents/providers')
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  vi.stubGlobal('isSecureContext', true)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let restored = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const historyId = restored ? restoredHistory : fixtureHistory
    const headers = { 'content-type': 'application/json', 'x-intake-history': historyId }
    if (path.endsWith('/agent-settings')) {
      return new Response(
        JSON.stringify(
          agentSettings('7', {
            provider: 'claude',
            authentication: 'subscription',
            model: 'sonnet',
          }),
        ),
        { status: 200, headers },
      )
    }
    const original = await baseServe(input, init)
    if (!restored) {
      return original
    }
    let body = await original.text()
    try {
      const value = JSON.parse(body) as Record<string, unknown>
      if ('history_id' in value) {
        value.history_id = restoredHistory
        body = JSON.stringify(value)
      }
    } catch {
      // Non-JSON response.
    }
    return new Response(body, { status: original.status, headers })
  })

  const user = userEvent.setup()
  const view = render(<App />)
  try {
    const trigger = await screen.findByRole('button', { name: 'Subscription token…' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    const tokenInput = within(dialog).getByLabelText('Subscription token')
    await user.type(tokenInput, 'sk-ant-oat01-abcdefghijklmnop')
    expect(tokenInput).toHaveValue('sk-ant-oat01-abcdefghijklmnop')

    restored = true
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    const discard = await within(dialog).findByRole(
      'button',
      { name: 'Discard unsaved input and load the restored data' },
      { timeout: 8000 },
    )
    await waitFor(() => expect(discard).toBeEnabled(), { timeout: 8000 })
    expect(tokenInput).toHaveValue('sk-ant-oat01-abcdefghijklmnop')

    await user.click(discard)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull(),
    )
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an unmarked rollback 404 arriving before legacy bootstrap resolves keeps an unsent session draft copyable', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let rolledBack = false
  let releaseLegacyBootstrap!: () => void
  const legacyBootstrapGate = new Promise<void>((resolve) => {
    releaseLegacyBootstrap = resolve
  })
  let bootstrapWaiting = false
  let markHistory404!: () => void
  const sawHistory404 = new Promise<void>((resolve) => {
    markHistory404 = resolve
  })

  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (!rolledBack) {
      if (path.endsWith(`/batches/${batchId}/processing`)) {
        return response({
          batch_id: batchId,
          capture_revision: fixture.revision,
          runner_status: 'native_unverified',
          cursor: fixture.cursor,
          jobs: [
            {
              id: H.job,
              subject_id: lotId,
              stage: 'research',
              revision: '2',
              state: 'running',
              session_state: 'running',
              attempt_id: H.attempt,
              input_sha256: 'a'.repeat(64),
              attempt_number: '1',
              qualification: 'native_unverified',
              proposals: [],
              questions: [],
            },
          ],
        })
      }
      if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
        return response(sessionHistoryDto([sessionStatusEntry(1, 1, 'Working')]))
      }
      if (path.endsWith(`/batches/${batchId}/attention`)) {
        return response({
          batch_id: batchId,
          revision: fixture.revision,
          processing: {
            questions: 0,
            failed: 0,
            running: 1,
            lots: 1,
            paused: false,
            steps: {
              examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              research: { jobs: 1, running: 1, failed: 0, questions: 0, ready_lots: 0 },
              images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            },
          },
        })
      }
      return baseServe(input, init)
    }
    if (path.endsWith('/bootstrap')) {
      bootstrapWaiting = true
      await legacyBootstrapGate
      const original = await baseServe(input, init)
      const { history_id: _omitted, ...legacy } = await original.json()
      return new Response(JSON.stringify(legacy), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
      markHistory404()
      return new Response(
        JSON.stringify({
          code: 'session_not_found',
          message: 'Session not found.',
          recovery: 'none',
          correlation_id: 'r-rollback-404',
        }),
        { status: 404, headers: { 'content-type': 'application/json' } },
      )
    }
    if (path.endsWith('/health')) {
      return new Response(JSON.stringify({ status: 'ok', api_version: 'bench-intake-app/1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const original = await baseServe(input, init)
    const headers = new Headers(original.headers)
    headers.delete('x-intake-history')
    return new Response(await original.text(), { status: original.status, headers })
  })

  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Unsaved draft across rollback 404')
    await waitFor(() => expect(HandSocket.opened.length).toBeGreaterThanOrEqual(1))

    // Roll back to pre-PR-B2: socket closes, unmarked 404 arrives BEFORE legacy bootstrap resolves.
    rolledBack = true
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    await sawHistory404
    await waitFor(() => expect(bootstrapWaiting).toBe(true))

    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message Research' })).toBe(composer)
    expect(composer).toHaveValue('Unsaved draft across rollback 404')

    releaseLegacyBootstrap()
    expect(
      await screen.findByText(/This app needs an update/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(composer).toHaveValue('Unsaved draft across rollback 404')

    // Even after update_required latches, another unmarked 404 GET still cannot unmount the draft.
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(composer).toHaveValue('Unsaved draft across rollback 404')
  } finally {
    releaseLegacyBootstrap()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a held chat send remains copyable in the restore handoff even after leaving the session page', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  const heldInbox = deferred<Response>()
  let restored = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const historyId = restored ? restoredHistory : fixtureHistory
    const headers = { 'content-type': 'application/json', 'x-intake-history': historyId }
    if (path.endsWith(`/batches/${batchId}/processing`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          capture_revision: fixture.revision,
          runner_status: 'native_unverified',
          cursor: fixture.cursor,
          jobs: [
            {
              id: H.job,
              subject_id: lotId,
              stage: 'research',
              revision: '2',
              state: 'running',
              session_state: 'running',
              attempt_id: H.attempt,
              input_sha256: 'a'.repeat(64),
              attempt_number: '1',
              qualification: 'native_unverified',
              proposals: [],
              questions: [],
            },
          ],
        }),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
      return new Response(
        JSON.stringify(sessionHistoryDto([sessionStatusEntry(1, 1, 'Working')])),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/attention`)) {
      return new Response(
        JSON.stringify({
          batch_id: batchId,
          revision: fixture.revision,
          processing: {
            questions: 0,
            failed: 0,
            running: 1,
            lots: 1,
            paused: false,
            steps: {
              examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              research: { jobs: 1, running: 1, failed: 0, questions: 0, ready_lots: 0 },
              images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            },
          },
        }),
        { status: 200, headers },
      )
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/inbox`)) {
      return heldInbox.promise
    }
    const original = await baseServe(input, init)
    if (!restored) {
      return original
    }
    let body = await original.text()
    try {
      const value = JSON.parse(body)
      if (value.history_id) {
        value.history_id = restoredHistory
      }
      body = JSON.stringify(value)
    } catch {
      // Non-JSON response.
    }
    return new Response(body, { status: original.status, headers })
  })

  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Copyable message after leaving session')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(sentWrites().some(([input]) => String(input).endsWith('/inbox'))).toBe(true),
    )

    // Operator leaves the session while the send is still unconfirmed.
    await user.click(screen.getByRole('link', { name: 'Back to Research' }))
    await waitFor(() => expect(location.hash).toBe(`#${batchId}/processing/research`))

    // Restore is detected away from the session page: the handoff shows the copyable message.
    restored = true
    act(() =>
      HandSocket.opened.at(-1)!.onmessage?.({
        data: JSON.stringify({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
          truncated: false,
          history_id: restoredHistory,
        }),
      }),
    )
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    const unconfirmedRegion = screen.getByRole('region', { name: 'Unconfirmed messages' })
    expect(
      within(unconfirmedRegion).getByText('Copyable message after leaving session'),
    ).toBeVisible()

    heldInbox.resolve(
      new Response(JSON.stringify({ item_id: 'inbox-late', seq: '2' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
      }),
    )
    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })
    await user.click(load)

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Unconfirmed messages' })).toBeNull(),
    )
  } finally {
    heldInbox.resolve(new Response('{}', { status: 500 }))
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a late history-A chat receipt arriving after rollback latches update_required does not clear Unconfirmed messages', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  const heldInbox = deferred<Response>()
  let rolledBack = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (!rolledBack) {
      if (path.endsWith(`/batches/${batchId}/processing`)) {
        return response({
          batch_id: batchId,
          capture_revision: fixture.revision,
          runner_status: 'native_unverified',
          cursor: fixture.cursor,
          jobs: [
            {
              id: H.job,
              subject_id: lotId,
              stage: 'research',
              revision: '2',
              state: 'running',
              session_state: 'running',
              attempt_id: H.attempt,
              input_sha256: 'a'.repeat(64),
              attempt_number: '1',
              qualification: 'native_unverified',
              proposals: [],
              questions: [],
            },
          ],
        })
      }
      if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
        return response(sessionHistoryDto([sessionStatusEntry(1, 1, 'Working')]))
      }
      if (path.endsWith(`/batches/${batchId}/attention`)) {
        return response({
          batch_id: batchId,
          revision: fixture.revision,
          processing: {
            questions: 0,
            failed: 0,
            running: 1,
            lots: 1,
            paused: false,
            steps: {
              examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              research: { jobs: 1, running: 1, failed: 0, questions: 0, ready_lots: 0 },
              images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
              match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            },
          },
        })
      }
      if (path.endsWith(`/batches/${batchId}/processing/${H.job}/inbox`)) {
        return heldInbox.promise
      }
      return baseServe(input, init)
    }
    if (path.endsWith('/bootstrap')) {
      const original = await baseServe(input, init)
      const { history_id: _omitted, ...legacy } = await original.json()
      return new Response(JSON.stringify(legacy), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const original = await baseServe(input, init)
    const headers = new Headers(original.headers)
    headers.delete('x-intake-history')
    return new Response(await original.text(), { status: original.status, headers })
  })

  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Late receipt must not vanish after rollback')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(sentWrites().some(([input]) => String(input).endsWith('/inbox'))).toBe(true),
    )

    // Roll back to pre-PR-B2 so unmarked bootstrap latches update_required BEFORE A's reply returns.
    rolledBack = true
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    expect(
      await screen.findByText(/This app needs an update/, undefined, { timeout: 8000 }),
    ).toBeVisible()

    // Now release the valid 200 receipt from history A: fenced as HistoryChanged, kept in Unconfirmed messages.
    heldInbox.resolve(
      new Response(JSON.stringify({ item_id: '99000000-0000-4000-8000-000000000001', seq: '2' }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
      }),
    )
    expect(await screen.findByText(/was not confirmed/)).toBeVisible()
    await pastSaveDebounce()
    const unconfirmedRegion = screen.getByRole('region', { name: 'Unconfirmed messages' })
    expect(
      within(unconfirmedRegion).getByText('Late receipt must not vanish after rollback'),
    ).toBeVisible()
  } finally {
    heldInbox.resolve(new Response('{}', { status: 500 }))
    clearPendingSends()
    clearPending('')
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a typed session chat message survives a fallback cancelled read after update_required and stays copyable', async () => {
  const user = userEvent.setup()
  history.replaceState(null, '', `#${batchId}/processing/research/sessions/${H.job}`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let cancelled = false
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith(`/batches/${batchId}/processing`)) {
      const state = cancelled ? 'cancelled' : 'running'
      return response({
        batch_id: batchId,
        capture_revision: fixture.revision,
        runner_status: 'native_unverified',
        cursor: fixture.cursor,
        jobs: [
          {
            id: H.job,
            subject_id: lotId,
            stage: 'research',
            revision: '2',
            state,
            session_state: state,
            attempt_id: H.attempt,
            input_sha256: 'a'.repeat(64),
            attempt_number: '1',
            qualification: 'native_unverified',
            proposals: [],
            questions: [],
          },
        ],
      })
    }
    if (path.endsWith(`/batches/${batchId}/processing/${H.job}/history`)) {
      const attempt = attemptHeader(
        cancelled ? { state: 'cancelled', session_state: 'cancelled' } : undefined,
      )
      return response(
        sessionHistoryDto([sessionStatusEntry(1, 1, cancelled ? 'Cancelled' : 'Working')], {
          attempts: [attempt],
        }),
      )
    }
    if (path.endsWith(`/batches/${batchId}/attention`)) {
      return response({
        batch_id: batchId,
        revision: fixture.revision,
        processing: {
          questions: 0,
          failed: 0,
          running: cancelled ? 0 : 1,
          lots: 1,
          paused: false,
          steps: {
            examine: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            research: {
              jobs: 1,
              running: cancelled ? 0 : 1,
              failed: 0,
              questions: 0,
              ready_lots: 0,
            },
            images: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
            match: { jobs: 0, running: 0, failed: 0, questions: 0, ready_lots: 0 },
          },
        },
      })
    }
    return baseServe(input, init)
  })

  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Unsent question kept across cancellation')

    // Latch update_required on the same history, then let fallback polling see the cancelled session.
    cancelled = true
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1002 }))
    expect(
      await screen.findByText(/This app needs an update/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    expect(
      await screen.findByText(/This session was cancelled, so it won.t continue\./, undefined, {
        timeout: 6000,
      }),
    ).toBeVisible()

    const box = screen.getByRole('textbox', { name: 'Message Research' })
    expect(box).toHaveAttribute('readonly')
    expect(box).not.toBeDisabled()
    expect(box).toHaveValue('Unsent question kept across cancellation')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    const draftsRegion = screen.getByRole('region', { name: 'Unsent drafts' })
    expect(within(draftsRegion).getByText('Unsent question kept across cancellation')).toBeVisible()

    // Discarding the kept draft from the cancelled session frees navigation off the session page.
    await user.click(screen.getByRole('button', { name: 'Discard draft' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsent drafts' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Message Research' })).toHaveValue('')
    expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeDisabled()
    await user.click(screen.getByRole('link', { name: 'Back to Research' }))
    await waitFor(() => expect(location.hash).toBe(`#${batchId}/processing/research`))
  } finally {
    clearPending('')
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a kept pending-messages draft hidden outside its composer stays copyable in the restore handoff until discarded', async () => {
  const user = userEvent.setup()
  const { view } = await batchWithSockets()
  try {
    // Simulate a TellExamine or hidden composer draft held in pending-messages when its UI hides.
    act(() => {
      editPending('examine:hidden:lot-1', 'Hidden examine instruction to copy')
    })

    const baseServe = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const original = await baseServe(input, init)
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', restoredHistory)
      const text = await original.text()
      try {
        const value = JSON.parse(text) as Record<string, unknown>
        if ('history_id' in value) {
          value.history_id = restoredHistory
        }
        return new Response(JSON.stringify(value), { status: original.status, headers })
      } catch {
        return new Response(text, { status: original.status, headers })
      }
    })

    act(() =>
      HandSocket.opened.at(-1)!.onmessage?.({
        data: JSON.stringify({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
          truncated: false,
          history_id: restoredHistory,
        }),
      }),
    )
    expect(
      await screen.findByText(/database was restored/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    const draftsRegion = screen.getByRole('region', { name: 'Unsent drafts' })
    expect(within(draftsRegion).getByText('Hidden examine instruction to copy')).toBeVisible()

    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })
    await user.click(load)

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsent drafts' })).toBeNull())
  } finally {
    clearPending('')
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)
