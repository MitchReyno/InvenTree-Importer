import { act, screen, waitFor, within } from '@testing-library/react'
import { fixtureHistory, render } from './test/render'
import { clearUnsavedDrafts, hasUnsavedDrafts, markUnsavedDraft } from './lifecycle/unsaved-drafts'
import { clearPending, editPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { HISTORY_HEADER, type CaptureSnapshotDto } from '@invimport/contracts'
import {
  continuationFor,
  healthReply,
  liveReady,
  nextCapture,
  processingJob,
  processingSnapshot,
} from '@invimport/contracts/testing'
import { agentSettings } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'
import { sessionList } from '#/test/agent-sessions'
import { snapshots } from './queries/snapshots'
import {
  attemptHeader,
  H,
  history as sessionHistoryDto,
  status as sessionStatusEntry,
} from '#/test/session-history'
import { deferred } from './test/deferred'
import { fail, networkFailure, raw, updateRequired, type FakeRequest } from './test/fake-intake'
import {
  appServer,
  attentionOf,
  batchId,
  bootstrapFor,
  bootstrapsServed,
  fakeSockets,
  fakeTime,
  FakeSocket,
  lotId,
  namesHistory,
  pastDebounce,
  restoredHistory,
  retitled,
  warmUpBatchRoute,
  writesSent,
  type AppServer,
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

/** Lets the page's timers run, such as its polling while no socket is open. */
async function elapse(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** Renders the batch page with fake sockets, none of which the server has accepted yet. */
async function batchWithSockets() {
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer()
  fakeSockets()
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
  return { server, view, title }
}

/** The server restarts on a restored database, where the batch has another title. */
function restore(server: AppServer, targetContextId?: string) {
  server.batch = retitled(server.batch, 'Restored title')
  if (targetContextId) {
    server.identity.target_context_id = targetContextId
  }
  server.setPhase('online', { history: restoredHistory })
}

/** The restored server announces itself on the page's socket. */
function announceRestore(read: CaptureSnapshotDto) {
  FakeSocket.opened.at(-1)!.receive(liveReady([read], { history_id: restoredHistory }))
}

/** The page probes health, as on refocus, and the reply names a history only another build would. */
function probeAnotherBuild(server: AppServer) {
  server.intake.on('GET /api/v1/health', () =>
    raw(
      new Response(JSON.stringify(healthReply()), {
        status: 200,
        headers: { 'content-type': 'application/json', [HISTORY_HEADER]: 'not-a-uuid' },
      }),
    ),
  )
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

const checkedAt = '2026-11-24T05:00:00.000Z'
const NO_KEY = { state: 'not_saved', version_id: null, saved_at: null, checked_at: null } as const

/** What the agent panes read: saved settings with their models, sign-in status and sessions. */
function agentRoutes(server: AppServer) {
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  return (
    server
      .on('GET /api/v1/agent-settings', () => settings)
      .on('GET /api/v1/agents/models', () => builtinModelCatalog(settings))
      // Asked for them, a VM profile adds its credential records under the settings revision
      // (`credentialStatus` in intake-server/src/agents/credentials/credential-status.service.ts).
      .on('GET /api/v1/agents/provider-status', ({ query }) => ({
        ...(query.get('credentials') === 'true'
          ? {
              credentials: {
                settings_revision: settings.revision,
                claude: { api_key: NO_KEY },
                codex: { api_key: NO_KEY },
              },
            }
          : {}),
        claude: { state: 'not_saved', checked_at: checkedAt, last_sign_in_failure: null },
        codex: {
          state: 'signed_out',
          checked_at: checkedAt,
          refreshing: false,
          last_sign_in_failure: null,
        },
        read_at: checkedAt,
      }))
      .on('GET /api/v1/agents/sign-in-failures', () => ({ claude: null, codex: null }))
      .on('GET /api/v1/agent-sessions', () => sessionList())
  )
}

const sessionPage = `#${batchId}/processing/research/sessions/${H.job}`

// The server finds a session by its batch and job together, and any other is not found
// (`agents/tools/history.service.ts`, `agents/tools/inbox.service.ts`).
const sessionNotFound = () => fail(404, 'session_not_found', 'none', 'Session not found.')

const isThisSession = (request: FakeRequest) =>
  request.params.id === batchId && request.params.jobId === H.job

/** The batch's Research session job, claimed by its attempt (`processing/read.service.ts`). */
function sessionJob(state: 'running' | 'cancelled' = 'running') {
  return processingJob({
    id: H.job,
    subject_id: lotId,
    stage: 'research',
    revision: '2',
    state,
    session_state: state,
    chat_eligible: state === 'running',
    continuation: continuationFor({ session_state: state, attempt_state: state, current: true }),
    attempt_id: H.attempt,
    // Only a live job can be cancelled (`processing/state.service.ts`).
    can_cancel: state === 'running',
  })
}

/**
 * Serves the session page: the batch's one Research session, its history and the attention that
 * counts it. `state` and `status` are read per request, so a test can change them.
 */
function sessionServer(
  live: { state: 'running' | 'cancelled'; status: () => string } = {
    state: 'running',
    status: () => 'Working',
  },
) {
  history.replaceState(null, '', sessionPage)
  const server = appServer()
  fakeSockets()
  agentRoutes(server)
    .on('GET /api/v1/batches/{id}/processing', () =>
      processingSnapshot(server.batch, {
        runner_status: 'native_unverified',
        jobs: [sessionJob(live.state)],
      }),
    )
    .on('GET /api/v1/batches/{id}/processing/{jobId}/history', (request) => {
      if (!isThisSession(request)) {
        return sessionNotFound()
      }
      const entries = [sessionStatusEntry(1, 1, live.status())]
      return live.state === 'cancelled'
        ? sessionHistoryDto(entries, {
            attempts: [attemptHeader({ state: 'cancelled', session_state: 'cancelled' })],
          })
        : sessionHistoryDto(entries)
    })
    .on('GET /api/v1/batches/{id}/attention', () => {
      const attention = attentionOf(server.batch)
      const running = live.state === 'running' ? 1 : 0
      const { steps } = attention.processing
      return {
        ...attention,
        processing: {
          ...attention.processing,
          running,
          steps: { ...steps, research: { ...steps.research, jobs: 1, running } },
        },
      }
    })
  return server
}

/**
 * Holds each chat send until the test releases it. The server that received it answers, under its
 * own history, so the route is not answered as a later rollback build would.
 */
function holdChatSends(server: AppServer) {
  const held = deferred<void>()
  server.intake.on('POST /api/v1/batches/{id}/processing/{jobId}/inbox', async (request) => {
    if (!namesHistory(request)) {
      return updateRequired()
    }
    if (!isThisSession(request)) {
      return sessionNotFound()
    }
    await held.promise
    return { item_id: H.inboxItem, seq: '9' }
  })
  return held
}

const chatSent = () =>
  writesSent().some((request) => request.path.endsWith(`/processing/${H.job}/inbox`))

test('a clean page that reads from a restored database starts again on its history, with a new socket', async () => {
  fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    const earlier = FakeSocket.opened.at(-1)!
    const readsBefore = bootstrapsServed()
    restore(server)
    // An ordinary read (the page polls until a socket is ready) sees the restored history first.
    await elapse(5000)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(bootstrapsServed()).toBeGreaterThan(readsBefore)
    await waitFor(() => expect(FakeSocket.opened.at(-1)).not.toBe(earlier))
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(server.accepted).toEqual([])
  } finally {
    view.unmount()
  }
})

test('unsaved input across a restore is kept, never sent onto the restored history, and left only on request', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    restore(server)
    await user.clear(title)
    await user.type(title, 'UNSAVED across a restore')
    await elapse(5000)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    const writesAtBoundary = writesSent().length
    await pastDebounce()
    expect(title).toHaveValue('UNSAVED across a restore')
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(server.accepted).toEqual([])
    expect(writesSent()).toHaveLength(writesAtBoundary)
    expect(
      writesSent().every((request) => request.headers.get(HISTORY_HEADER) !== restoredHistory),
    ).toBe(true)

    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(server.accepted).toEqual([])
    expect(writesSent()).toHaveLength(writesAtBoundary)
  } finally {
    view.unmount()
  }
})

test('a ready naming another history, or a head below the page’s cursor, starts the page again', async () => {
  fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    // Heads ahead of the page's read: one, then a lower one on the same history.
    const ahead = (events: number) => nextCapture(server.batch, { events })

    const first = FakeSocket.opened.at(-1)!
    first.open()
    first.receive(liveReady([ahead(5)], { history_id: fixtureHistory }))
    // The same history, but the stream's head moved backwards.
    first.receive(liveReady([ahead(4)], { history_id: fixtureHistory }))
    await waitFor(() => expect(FakeSocket.opened.at(-1)).not.toBe(first))
    expect(screen.queryByText(/This app needs an update/)).toBeNull()

    const second = FakeSocket.opened.at(-1)!
    second.open()
    restore(server)
    second.receive(liveReady([server.batch], { history_id: restoredHistory }))
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    // The new mount's socket opens in an Effect after the restored data renders.
    await waitFor(() => expect(FakeSocket.opened.at(-1)).not.toBe(second))
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
  }
})

test('a restored server with another context replaces nothing under unsaved input until the operator chooses', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    restore(server, '60000000-0000-4000-8000-0000000000cc')
    await user.clear(title)
    await user.type(title, 'UNSAVED before another context')
    await elapse(5000)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Discard unsaved input and load the restored data' }),
      ).toBeEnabled(),
    )
    // The restored bootstrap is read, but the workspace and its input stay as they were.
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED before another context')
    expect(server.accepted).toEqual([])
  } finally {
    view.unmount()
  }
})

test('when the restored bootstrap can’t be read the page offers a retry and adopts nothing until it is', async () => {
  const user = fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    let failing = true
    // The server always answers bootstrap with a body; a 503 here is a proxy's, sent raw.
    server.on('GET /api/v1/bootstrap', (request) =>
      failing
        ? raw(
            new Response('{}', {
              status: 503,
              headers: { [HISTORY_HEADER]: restoredHistory },
            }),
          )
        : bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf }),
    )
    restore(server)
    await elapse(5000)
    const retry = await screen.findByRole('button', { name: 'Retry connection' })
    expect(screen.getByText(/database was restored/)).toBeVisible()
    failing = false
    await user.click(retry)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    view.unmount()
  }
})

test('an unsent message the navigation guard doesn’t track still holds the page for the operator', async () => {
  const user = fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    markUnsavedDraft('composer', true)
    restore(server)
    await elapse(5000)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    expect(screen.queryByDisplayValue('Restored title')).toBeNull()
    await user.click(load)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    expect(hasUnsavedDrafts()).toBe(false)
  } finally {
    markUnsavedDraft('composer', false)
    view.unmount()
  }
})

test('an update needed while the restored data waits keeps the page and its input, and withdraws the restored data', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across a restore and an update')
    restore(server)
    announceRestore(server.batch)
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())

    probeAnotherBuild(server)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(screen.queryByRole('button', { name: /load the restored data/ })).toBeNull()

    await pastDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED across a restore and an update')
    expect(server.accepted).toEqual([])
    expect(screen.getByText(/This app needs an update/)).toBeVisible()
  } finally {
    view.unmount()
  }
})

test('once an update is needed, restored data already read is not adopted when the last unsaved input goes', async () => {
  fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    markUnsavedDraft('composer', true)
    restore(server)
    announceRestore(server.batch)
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    probeAnotherBuild(server)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()

    act(() => markUnsavedDraft('composer', false))
    await pastDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(screen.queryByDisplayValue('Restored title')).toBeNull()
    expect(screen.getByText(/This app needs an update/)).toBeVisible()
  } finally {
    markUnsavedDraft('composer', false)
    view.unmount()
  }
})

test('a socket of the earlier history closing with 1002 after a restore doesn’t latch the restored page', async () => {
  fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    const earlier = FakeSocket.opened.at(-1)!
    restore(server)
    await elapse(5000)
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )
    earlier.drop(1002)
    await pastDebounce()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
  } finally {
    view.unmount()
  }
})

test('an in-flight chat send through the session composer holds the boundary until discarded', async () => {
  const user = fakeTime()
  let restored = false
  const server = sessionServer({
    state: 'running',
    status: () => (restored ? 'Restored session status' : 'Original session status'),
  })
  const heldInbox = holdChatSends(server)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    FakeSocket.opened.at(-1)!.open()
    await user.type(composer, 'Hold this message across restore')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(chatSent()).toBe(true))
    expect(composer).toHaveValue('')
    expect(screen.getByText('Hold this message across restore')).toBeVisible()

    // Announce the restored history while the inbox send is still in flight.
    restored = true
    server.setPhase('online', { history: restoredHistory })
    announceRestore(server.batch)

    expect(await screen.findByText(/database was restored/)).toBeVisible()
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
    expect(await screen.findByText('Restored session status')).toBe(
      screen.getByText('Restored session status'),
    )
    expect(screen.queryByText('Hold this message across restore')).toBeNull()
    // The earlier server's receipt lands after the restore was adopted.
    heldInbox.resolve()
    await pastDebounce()
    expect(screen.queryByText(/database was restored/)).toBeNull()
  } finally {
    heldInbox.resolve()
    view.unmount()
  }
})

test('navigating away from the session page while holding a chat draft across a restore is blocked and keeps the draft', async () => {
  const user = fakeTime()
  const server = sessionServer()
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    FakeSocket.opened.at(-1)!.open()
    await user.type(composer, 'Keep this draft across Back to Research')

    server.setPhase('online', { history: restoredHistory })
    announceRestore(server.batch)
    expect(await screen.findByText(/database was restored/)).toBeVisible()

    // Clicking Back to Research cannot silently unmount the composer and drop the draft.
    await user.click(screen.getByRole('link', { name: 'Back to Research' }))
    expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
    expect(composer).toHaveValue('Keep this draft across Back to Research')
    expect(location.hash).toBe(sessionPage)
  } finally {
    view.unmount()
  }
})

test('a settings save with no answer is never sent to the restored database, and its draft stays until discarded', async () => {
  const user = fakeTime()
  history.replaceState(null, '', '#settings/agents/defaults')
  const server = appServer()
  fakeSockets()
  agentRoutes(server)
    .on('PUT /api/v1/agent-settings', () => networkFailure())
    .on('GET /api/v1/readiness', () => ({
      status: 'ready',
      api_version: 'bench-intake-app/1',
      deployment: 'restricted-local-development',
      identity: 'development_key',
      web: 'unavailable',
      media: 'disabled',
      updates: 'websocket-with-polling-fallback',
      apply: 'separately-supervised',
      apply_target: 'owned_test',
    }))
  const view = render(<App />)

  const saves = () => writesSent().filter(({ path }) => path === '/api/v1/agent-settings')

  const tags = () =>
    screen.findByRole<HTMLInputElement>('switch', { name: 'Suggest tags for new batches' })

  try {
    const before = (await tags()).checked
    await user.click(await tags())
    const edited = (await tags()).checked
    expect(edited).not.toBe(before)
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Couldn’t confirm the save.')).toBeVisible()
    expect(saves()).toHaveLength(1)

    // The backup was taken after another change.
    const restoredSettings = { ...agentSettings('9', null), auto_tags_default: edited }
    server.on('GET /api/v1/agent-settings', () => restoredSettings)
    server.setPhase('online', { history: restoredHistory })
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    const discard = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(discard).toBeEnabled())
    await elapse(30_000)
    expect((await tags()).checked).toBe(edited)
    expect(saves()).toHaveLength(1)

    await user.click(discard)
    await waitFor(() => expect(screen.queryByText(/database was restored/)).toBeNull())
    await elapse(30_000)
    await waitFor(() =>
      expect(
        server.intake.requests.some(
          (request) =>
            request.method === 'GET' &&
            request.path === '/api/v1/agent-settings' &&
            request.headers.get(HISTORY_HEADER) === restoredHistory,
        ),
      ).toBe(true),
    )
    expect(screen.queryByText('Couldn’t confirm the save.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
    expect((await tags()).checked).toBe(edited)
    expect(saves()).toHaveLength(1)
  } finally {
    view.unmount()
  }
})

test('an open Claude subscription token dialog keeps entered token across a restore until discarded from the modal', async () => {
  const user = fakeTime()
  history.replaceState(null, '', '#settings/agents/providers')
  const server = appServer()
  fakeSockets()
  vi.stubGlobal('isSecureContext', true)
  agentRoutes(server)

  const view = render(<App />)
  try {
    const trigger = await screen.findByRole('button', { name: 'Add subscription token…' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Claude subscription token' })
    const tokenInput = within(dialog).getByLabelText('Subscription token')
    await user.type(tokenInput, 'sk-ant-oat01-abcdefghijklmnop')
    expect(tokenInput).toHaveValue('sk-ant-oat01-abcdefghijklmnop')
    // The typed token alone holds the restore: nothing else on the page is unsaved.
    expect(hasUnsavedDrafts()).toBe(true)

    server.setPhase('online', { history: restoredHistory })
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })

    const discard = await within(dialog).findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(discard).toBeEnabled())
    expect(tokenInput).toHaveValue('sk-ant-oat01-abcdefghijklmnop')
    // Neither Close nor Cancel drops the pasted token while the restore's notice offers the discard.
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Check token' })).toBeDisabled()

    await user.click(discard)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Claude subscription token' })).toBeNull(),
    )
  } finally {
    view.unmount()
  }
})

test('an unmarked rollback 404 arriving before legacy bootstrap resolves keeps an unsent session draft copyable', async () => {
  const user = fakeTime()
  const server = sessionServer()
  const legacyBootstrap = deferred<void>()
  const sawHistory404 = deferred<void>()
  let bootstrapWaiting = false
  server.on('GET /api/v1/bootstrap', async (request) => {
    if (server.legacy) {
      bootstrapWaiting = true
      await legacyBootstrap.promise
    }
    return bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf })
  })

  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await user.type(composer, 'Unsaved draft across rollback 404')
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThanOrEqual(1))

    // Roll back to a build before histories: the socket closes, and the session read's unmarked
    // 404 arrives before the legacy bootstrap resolves.
    server.on('GET /api/v1/batches/{id}/processing/{jobId}/history', (request) => {
      if (isThisSession(request)) {
        sawHistory404.resolve()
      }
      return sessionNotFound()
    })
    server.legacy = true
    FakeSocket.opened.at(-1)!.drop(1006)
    await elapse(5000)
    await sawHistory404.promise
    await waitFor(() => expect(bootstrapWaiting).toBe(true))

    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message Research' })).toBe(composer)
    expect(composer).toHaveValue('Unsaved draft across rollback 404')

    legacyBootstrap.resolve()
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(composer).toHaveValue('Unsaved draft across rollback 404')

    // Even after update_required latches, another unmarked 404 GET still cannot unmount the draft.
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await elapse(30)
    expect(screen.queryByText(/This session was not found/)).toBeNull()
    expect(composer).toHaveValue('Unsaved draft across rollback 404')
  } finally {
    legacyBootstrap.resolve()
    view.unmount()
  }
})

test('a held chat send remains copyable in the restore handoff even after leaving the session page', async () => {
  const user = fakeTime()
  const server = sessionServer()
  const heldInbox = holdChatSends(server)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    FakeSocket.opened.at(-1)!.open()
    await user.type(composer, 'Copyable message after leaving session')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(chatSent()).toBe(true))

    // Operator leaves the session while the send is still unconfirmed.
    await user.click(screen.getByRole('link', { name: 'Back to Research' }))
    await waitFor(() => expect(location.hash).toBe(`#${batchId}/processing/research`))

    // Restore is detected away from the session page: the handoff shows the copyable message.
    server.setPhase('online', { history: restoredHistory })
    announceRestore(server.batch)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    const unconfirmedRegion = screen.getByRole('region', { name: 'Unconfirmed messages' })
    expect(
      within(unconfirmedRegion).getByText('Copyable message after leaving session'),
    ).toBeVisible()

    heldInbox.resolve()
    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Unconfirmed messages' })).toBeNull(),
    )
  } finally {
    heldInbox.resolve()
    view.unmount()
  }
})

test('a late history-A chat receipt arriving after rollback latches update_required does not clear Unconfirmed messages', async () => {
  const user = fakeTime()
  const server = sessionServer()
  const heldInbox = holdChatSends(server)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    await user.type(composer, 'Late receipt must not vanish after rollback')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(chatSent()).toBe(true))

    // Roll back to a build before histories, so its unmarked bootstrap latches update_required
    // before history A's reply returns.
    server.legacy = true
    FakeSocket.opened.at(-1)!.drop(1006)
    await elapse(5000)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()

    // Now release the valid receipt from history A: fenced as HistoryChanged, kept in Unconfirmed messages.
    heldInbox.resolve()
    expect(await screen.findByText(/was not confirmed/)).toBeVisible()
    await pastDebounce()
    const unconfirmedRegion = screen.getByRole('region', { name: 'Unconfirmed messages' })
    expect(
      within(unconfirmedRegion).getByText('Late receipt must not vanish after rollback'),
    ).toBeVisible()
  } finally {
    heldInbox.resolve()
    clearPendingSends()
    clearPending('')
    view.unmount()
  }
})

test('a typed session chat message survives a fallback cancelled read after update_required and stays copyable', async () => {
  const user = fakeTime()
  const live = { state: 'running' as 'running' | 'cancelled', status: () => 'Working' }
  sessionServer(live)
  const view = render(<App />)
  try {
    const composer = await screen.findByRole('textbox', { name: 'Message Research' })
    await waitFor(() => expect(FakeSocket.opened.length).toBeGreaterThan(0))
    await user.type(composer, 'Unsent question kept across cancellation')

    // Latch update_required on the same history, then let fallback polling see the cancelled session.
    live.state = 'cancelled'
    live.status = () => 'Cancelled'
    FakeSocket.opened.at(-1)!.drop(1002)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await elapse(6000)
    expect(
      await screen.findByText(/This session was cancelled, so it won.t continue\./),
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
  }
})

test('a kept pending-messages draft hidden outside its composer stays copyable in the restore handoff until discarded', async () => {
  const user = fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    FakeSocket.opened.at(-1)!.open()
    // Simulate a TellExamine or hidden composer draft held in pending-messages when its UI hides.
    act(() => {
      editPending('examine:hidden:lot-1', 'Hidden examine instruction to copy')
    })

    server.setPhase('online', { history: restoredHistory })
    announceRestore(server.batch)
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    const draftsRegion = screen.getByRole('region', { name: 'Unsent drafts' })
    expect(within(draftsRegion).getByText('Hidden examine instruction to copy')).toBeVisible()

    const load = screen.getByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsent drafts' })).toBeNull())
  } finally {
    clearPending('')
    view.unmount()
  }
})
