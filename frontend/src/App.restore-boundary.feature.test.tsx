import { sessionList } from '#/test/agent-sessions'
import { act, render as renderPage, screen, waitFor, within } from '@testing-library/react'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureHistory, fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import App from './App'
import {
  LIVE_PROTOCOL,
  projectRecords,
  validate,
  type BatchAttentionDto,
  type CaptureSnapshotDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { agentSettings } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'
import { freshReads } from './queries/fresh-reads'
import { snapshots } from './queries/snapshots'
import { captureFrom, type CaptureOrigin, type CaptureStep } from './test/capture-history'
import { deferred } from './test/deferred'
import {
  batchId,
  partId,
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

test('a head moving backwards drops stored snapshots at once, before any reload could show them', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await waitFor(() => expect(Object.keys(sessionStorage).length).toBeGreaterThan(0), {
      timeout: 5000,
    })
    await user.clear(title)
    await user.type(title, 'UNSAVED over a regression')
    const socket = HandSocket.opened.at(-1)!

    const ready = (sequence: string) =>
      JSON.stringify({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: fixture.cursor.stream_id, sequence, batch_id: batchId }],
        truncated: false,
        history_id: fixtureHistory,
      })

    act(() => socket.onmessage?.({ data: ready('8') }))
    act(() => socket.onmessage?.({ data: ready('7') }))
    // Unsaved input holds the page, but the snapshots are already gone.
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(Object.keys(sessionStorage).filter((key) => key.includes('snapshot'))).toEqual([])
    await pastSaveDebounce()
    expect(Object.keys(sessionStorage).filter((key) => key.includes('snapshot'))).toEqual([])
    expect(title).toHaveValue('UNSAVED over a regression')
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('late health and bootstrap responses from the earlier history start no second boundary after adoption', async () => {
  const { view } = await batchWithSockets()
  try {
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    const heldHealth = deferred<Response>()
    const heldBootstrap = deferred<Response>()
    let holdNextHealth = true
    let holdNextBootstrap = true
    let restored = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (!restored && holdNextHealth && path.endsWith('/health')) {
        holdNextHealth = false
        return heldHealth.promise
      }
      if (!restored && holdNextBootstrap && path.endsWith('/bootstrap')) {
        holdNextBootstrap = false
        return heldBootstrap.promise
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
        if (value.id === batchId && typeof value.title === 'string') {
          value.title = 'Restored title'
        }
        body = JSON.stringify(value)
      } catch {
        // Not JSON: served as it is.
      }
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', restoredHistory)
      return new Response(body, { status: original.status, headers })
    })

    // Start both a health probe and a bootstrap refetch under history A, then hold them.
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(holdNextHealth).toBe(false))
    await waitFor(() => expect(holdNextBootstrap).toBe(false))

    // Restore to B and adopt B via ordinary reads.
    restored = true
    expect(await screen.findByDisplayValue('Restored title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )

    // Release the held history-A health and bootstrap responses after B is already adopted.
    const earlierHealth = await baseServe('http://127.0.0.1/api/v1/health')
    const earlierBootstrap = await baseServe('http://127.0.0.1/api/v1/bootstrap')
    await act(async () => {
      heldHealth.resolve(
        new Response(await earlierHealth.text(), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
        }),
      )
      heldBootstrap.resolve(
        new Response(await earlierBootstrap.text(), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
        }),
      )
    })
    await pastSaveDebounce()
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(screen.getByLabelText('Batch title')).toHaveValue('Restored title')
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an open dirty tab rolled back to a legacy configured server keeps its workspace without remounting', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across legacy rollback')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    const writesBeforeRollback = sentWrites().length
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      const original = await baseServe(input, init)
      if (!path.endsWith('/bootstrap')) {
        return original
      }
      const { history_id: _omitted, ...legacy } = await original.json()
      return new Response(
        JSON.stringify({
          ...legacy,
          target_context_id: '60000000-0000-4000-8000-0000000000cc',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    // Trigger a bootstrap refetch while dirty input is on screen.
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastSaveDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED across legacy rollback')
    expect(sentWrites()).toHaveLength(writesBeforeRollback)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an invalid history_id in bootstrap latches update-required before decoding fails', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  const serve = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const response = await serve(input, init)
    if (!String(input).endsWith('/bootstrap')) {
      return response
    }
    const value = await response.json()
    return new Response(JSON.stringify({ ...value, history_id: 'not-a-uuid' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
  const view = render(<App />)
  try {
    expect(
      await screen.findByText(/This app needs an update/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    expect(sentWrites()).toEqual([])
  } finally {
    view.unmount()
  }
}, 30_000)

test('a second replacement observed during a dirty handoff invalidates the first prepared bootstrap', async () => {
  const user = userEvent.setup()
  const historyC = '70000000-0000-4000-8000-0000000000cc'
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across B then C')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let activeHistory = restoredHistory
    const holdCBootstrap = deferred<Response>()
    let holdNextCBootstrap = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (activeHistory === historyC && holdNextCBootstrap && path.endsWith('/bootstrap')) {
        holdNextCBootstrap = false
        return holdCBootstrap.promise
      }
      const original = await baseServe(input, init)
      let body = await original.text()
      try {
        const value = JSON.parse(body)
        if (value.history_id) {
          value.history_id = activeHistory
        }
        if (value.id === batchId && typeof value.title === 'string') {
          value.title = activeHistory === historyC ? 'History C title' : 'Restored title'
        }
        body = JSON.stringify(value)
      } catch {
        // Not JSON: served as it is.
      }
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', activeHistory)
      return new Response(body, { status: original.status, headers })
    })

    // Announce B and wait until B's bootstrap enables the Discard button.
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

    // Now the server restores again to C; a health probe reports C while C's bootstrap is held.
    activeHistory = historyC
    holdNextCBootstrap = true
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(load).toBeDisabled(), { timeout: 8000 })

    // Once C's bootstrap lands, Discard re-enables and adopts C rather than stale B.
    const baseBootstrap = await baseServe('http://127.0.0.1/api/v1/bootstrap')
    const cBootstrap = await baseBootstrap.json()
    holdCBootstrap.resolve(
      new Response(JSON.stringify({ ...cBootstrap, history_id: historyC }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': historyC },
      }),
    )
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })
    await user.click(load)
    expect(await screen.findByDisplayValue('History C title', undefined, { timeout: 8000 })).toBe(
      screen.getByLabelText('Batch title'),
    )
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a same-ID head regression cancels a queued throttled snapshot write and leaves no snapshot on cold reload', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await waitFor(
      () =>
        expect(
          Object.keys(sessionStorage).filter((key) => key.includes('snapshot')).length,
        ).toBeGreaterThan(0),
      { timeout: 5000 },
    )
    // Queue a throttled snapshot write inside the 1 s write interval.
    snapshots.write('batch', { ...fixtureScope, historyId: fixtureHistory }, batchId, fixture)
    await user.clear(title)
    await user.type(title, 'UNSAVED over a regression')

    const socket = HandSocket.opened.at(-1)!

    const ready = (sequence: string) =>
      JSON.stringify({
        type: 'ready',
        protocol: LIVE_PROTOCOL,
        cursors: [{ stream_id: fixture.cursor.stream_id, sequence, batch_id: batchId }],
        truncated: false,
        history_id: fixtureHistory,
      })

    act(() => socket.onmessage?.({ data: ready('8') }))
    act(() => socket.onmessage?.({ data: ready('7') }))
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(Object.keys(sessionStorage).filter((key) => key.includes('snapshot'))).toEqual([])

    // Even after the throttle window expires, the cancelled write does not land in storage.
    await pastSaveDebounce()
    expect(Object.keys(sessionStorage).filter((key) => key.includes('snapshot'))).toEqual([])
    view.unmount()

    // Cold reload with the batch GET held: no stale snapshot from before the regression appears.
    const heldBatch = deferred<Response>()
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname.endsWith(`/batches/${batchId}`)) {
        return heldBatch.promise
      }
      return baseServe(input, init)
    })
    const reloaded = render(<App />)
    try {
      expect(await screen.findByText('Loading')).toBeInTheDocument()
      expect(screen.queryByDisplayValue('Separate packets')).toBeNull()
    } finally {
      heldBatch.resolve(response(fixture))
      reloaded.unmount()
    }
  } finally {
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a hard reload shows nothing restored until bootstrap, then the open tab fenced until Capture’s read lands', async () => {
  // What the tab stored: the batch built, then the Research job's queue and claim
  // (`processing/commands.ts:149`, `processing/runner.ts:148`).
  const origin: CaptureOrigin = {
    id: batchId,
    source_id: fixture.source_id,
    actor_id: fixture.actor_id,
    target_context_id: fixture.target_context_id,
    stream_id: fixture.cursor.stream_id,
    start: Date.UTC(2026, 10, 1, 9),
  }
  const storedHistory: CaptureStep[] = [
    { kind: 'create', title: 'Packets before renaming', note: 'Packets from the parts bin.' },
    { kind: 'defaults', defaults: fixture.defaults },
    { kind: 'add_part', id: partId, label: 'Shared resistor' },
    {
      kind: 'add_lot',
      id: lotId,
      label: 'Packet A',
      partId,
      note: 'Original approx.20; human count differs.',
    },
    { kind: 'lot', id: lotId, quantity: { mode: 'set', value: '0.000001' } },
    { kind: 'event', what: 'queue' },
    { kind: 'event', what: 'claim' },
  ]
  const restored = captureFrom(origin, storedHistory)
  // The live batch, renamed while the tab was closed.
  const live = captureFrom(origin, [...storedHistory, { kind: 'batch', title: fixture.title }])
  const processing: ProcessingSnapshotDto = {
    batch_id: batchId,
    capture_revision: restored.revision,
    runner_status: 'fixture_only',
    cursor: restored.cursor,
    jobs: [
      {
        id: 'c0000000-0000-4000-8000-00000000000c',
        subject_id: lotId,
        stage: 'research',
        // Inserted at 1 (migration 0006:28), +1 when claimed (`processing/state.ts:162`).
        revision: '2',
        state: 'running',
        // A running job can be cancelled (`processing/state.ts:15-46`, `processing/read.ts:495`).
        can_cancel: true,
        attempt_id: 'd0000000-0000-4000-8000-00000000000d',
        input_sha256: 'a'.repeat(64),
        attempt_number: '1',
        qualification: 'fixture_only',
        proposals: [],
        questions: [],
      },
    ],
  }
  validate('CaptureSnapshot', restored)
  validate('CaptureSnapshot', live)
  validate('ProcessingSnapshot', processing)
  // What the server answers now, after the rename: every reply this page asks for, and only those.
  const identity = {
    actor_id: fixture.actor_id,
    target_id: 'a0000000-0000-4000-8000-00000000000a',
    target_context_id: fixture.target_context_id,
  }
  // A configured development server always sends `media_enabled` (`intake-server/src/config.ts:62-83`).
  const bootstrapReply = {
    mode: 'development-key',
    banner: 'Single-operator development mode — not a verified human session',
    status: 'configured',
    ...identity,
    mutation_enabled: false,
    media_enabled: false,
    permission_gate: 'deferred_T11',
    csrf_token: 'a'.repeat(64),
    history_id: fixtureHistory,
  }
  const healthReply = { status: 'ok', api_version: 'bench-intake-app/1' } // `api/server.ts:179-182`
  // A configured server probes its target (`header/routes.ts:30-41`, `header/connection.ts:194-235,284-293`);
  // only a format-2 read keeps `root_responded` (`header/routes.ts:14-21`). The URL and version are
  // free values.
  const connectionReply = {
    ...identity,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: new Date().toISOString(),
      root_responded: true,
      failure_code: null,
      navigation_url: 'http://inventree.test/',
      label: 'inventree.test',
      version: '0.17.0',
      kind: 'configured',
      credential_source: 'environment',
      credential_saved_at: null,
    },
  }
  const liveProcessing: ProcessingSnapshotDto = {
    ...processing,
    capture_revision: live.revision,
    cursor: live.cursor,
  }
  // The operator projection (`operator-review/projection.ts:137-191`): the unchosen Part is the
  // lot's one blocking issue (`review/model.ts:393-400`), its note spares it the evidence warning
  // (`review/model.ts:167-186,494-497`), and nothing has been reviewed or approved.
  const operatorReview: OperatorReviewDto = {
    batch_id: batchId,
    revision: live.revision,
    lots: [
      {
        lot_id: lotId,
        label: 'Packet A',
        part_subject_id: partId,
        shared_lot_ids: [],
        review_state: 'unreviewed',
        approved: false,
        issues: [
          {
            code: 'part_choice_required',
            severity: 'blocking',
            message: 'Explicitly choose a new Part or an observed existing Part for this lot.',
            subject_id: lotId,
            lot_id: lotId,
            run_id: null,
            dependency_digest: null,
            disposition: null,
          },
        ],
        predecessor_lot_ids: [],
      },
    ],
    retired_lots: [],
    instructions: [],
    cursor: live.cursor,
  }
  // With media off, the records are those `projectRecords` makes (`attention/reader.ts:22-33`).
  const { records } = projectRecords({ capture: live, processing: liveProcessing, lotGroups: null })
  const decisions = records.filter((record) => record.state === 'choose')
  expect(decisions.map((record) => record.key)).toEqual([`part:${partId}`])
  const idleStep = {
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    questions: 0,
    failed: 0,
    ready_lots: 0,
  }
  const steps = {
    examine: idleStep,
    research: { ...idleStep, jobs: 1, running: 1 },
    images: idleStep,
    inventory: idleStep,
  }
  // Counted as `attention/projection.ts:185-235` counts them; the decision item is :142-157.
  const attention: BatchAttentionDto = {
    batch_id: batchId,
    revision: live.revision,
    processing: { questions: 0, failed: 0, running: 1, lots: 1, paused: false, steps },
    review: {
      to_check: 1,
      changed_after_review: 0,
      needs_answer: 0,
      to_decide: 1,
      records: records.length,
    },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: [
      {
        key: `decision:part:${partId}`,
        group: 'decision',
        tab: 'review',
        title: decisions[0].decision!.detail,
        detail: 'Shared resistor',
        route: `${batchId}/review/records/part/${partId}`,
      },
    ],
    items_truncated: false,
  }
  // The runner holds the lane with this attempt (`header/work.ts:20-54`,
  // `processing/read.ts:586-600,688-690`); a rename keeps its input current
  // (`processing/authority.ts:178-220`); the batch's steps count it (`header/processing.ts:27-35`).
  const [job] = processing.jobs

  const headerWork = () => ({
    ...identity,
    observed_at: new Date().toISOString(),
    work: [
      {
        kind: 'processing',
        id: job.id,
        batch_id: batchId,
        attempt_id: job.attempt_id,
        stage: job.stage,
        state: job.state,
        input_current: true,
        occupies_lane: true,
        blocked_code: null,
        steps: [{ stage: job.stage, state: job.state }],
        steps_complete: false,
      },
    ],
    // A runner attempt has no agent session (`header/active-sessions.ts:24-37`).
    active_sessions: [],
    batch_steps: [{ batch_id: batchId, paused: false, lots: 1, steps }],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    lane_occupied: true,
  })

  // A runner job keeps no session history (`agents/tools/activity.ts:113-146`), and the runner's
  // profile runs no sessions (`agents/session/sessions.ts:46-48,602-620`).
  const activityReply = { entries: [] }
  const sessionsReply = sessionList({ paused_batch_ids: [], sessions_supported: false })
  // No settings saved (`agents/settings.ts:51-65,116-118`), so each provider has its built-in list
  // (`agents/model-catalog/api.ts:78-96,108-117`).
  const settingsReply = agentSettings('0', null)
  const modelsReply = builtinModelCatalog(settingsReply)
  validate('Bootstrap', bootstrapReply)
  validate('Health', healthReply)
  validate('ConnectionStatus', connectionReply)
  validate('ProcessingSnapshot', liveProcessing)
  validate('OperatorReview', operatorReview)
  validate('BatchAttention', attention)
  validate('HeaderWork', headerWork())
  validate('BatchActivity', activityReply)
  validate('AgentSessionList', sessionsReply)
  validate('AgentSettings', settingsReply)
  validate('AgentModelCatalog', modelsReply)

  const scope = { ...fixtureScope, origin: location.origin, historyId: fixtureHistory }
  // The warm-up's earlier writes would otherwise hold these back behind the write throttle.
  snapshots.clear()
  snapshots.write('batch', scope, batchId, restored)
  snapshots.write('processing', scope, batchId, processing)
  location.hash = `${batchId}/processing/research`
  const bootstrap = deferred<void>()
  const batchRead = deferred<void>()
  const processingRead = deferred<void>()
  // Settled after the test, so no read is left hanging.
  onTestFinished(() => processingRead.resolve())
  let bootstrapRequested = false
  let batchRequested = false
  let processingRequested = false
  const unexpected: string[] = []
  // Live updates open a socket once bootstrap gives a CSRF token (`components/operations/LiveUpdates.tsx:213-222`).
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const api = '/api/v1'
  const batchPath = `${api}/batches/${batchId}`
  const replies: Record<string, (headers: Headers) => unknown> = {
    [`${api}/health`]: () => healthReply,
    [`${api}/connection-status`]: (headers) => {
      if (headers.get('x-intake-health-format') === '2') {
        return connectionReply
      }
      const { root_responded: _dropped, ...target } = connectionReply.target
      return { ...connectionReply, target }
    },
    [`${api}/header-work`]: headerWork,
    [`${batchPath}/attention`]: () => attention,
    [`${batchPath}/operator-review`]: () => operatorReview,
    [`${batchPath}/processing/activity`]: () => activityReply,
    [`${api}/agent-sessions`]: () => sessionsReply,
    [`${api}/agent-settings`]: () => settingsReply,
    [`${api}/agents/models`]: () => modelsReply,
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const method = init?.method ?? 'GET'
    // Each request gets its own response body once released.
    if (method === 'GET' && path === `${api}/bootstrap`) {
      bootstrapRequested = true
      return bootstrap.promise.then(() => response(bootstrapReply))
    }
    if (method === 'GET' && path === batchPath) {
      batchRequested = true
      return batchRead.promise.then(() => response(live))
    }
    if (method === 'GET' && path === `${batchPath}/processing`) {
      processingRequested = true
      return processingRead.promise.then(() => response(liveProcessing))
    }
    const reply = method === 'GET' ? replies[path] : undefined
    if (!reply) {
      unexpected.push(`${method} ${path}`)
      throw new Error(`unexpected request: ${method} ${path}`)
    }
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    )
    return response(reply(headers))
  })
  // As main.tsx mounts it: App's own scope, once bootstrap names it, is the only one.
  renderPage(
    <ServerStateProvider>
      <App />
    </ServerStateProvider>,
  )

  // Bootstrap is held, so no scope is confirmed and nothing stored is shown. The batch page's
  // chunk is loaded and React's work flushed first, so a page mounted too early would have
  // rendered or read Capture by now.
  await waitFor(() => expect(bootstrapRequested).toBe(true))
  await act(async () => {
    await import('./components/batches/Batch')
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(batchRequested).toBe(false)
  // No page yet, not even one that failed for want of a scope.
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(restored.title)).toBeNull()
  expect(screen.queryByText('Packet A')).toBeNull()
  expect(document.querySelector('[data-display-only]')).toBeNull()

  await act(async () => bootstrap.resolve())
  await waitFor(() => expect(batchRequested).toBe(true), { timeout: 8000 })
  expect(
    await screen.findByRole('heading', { name: restored.title }, { timeout: 8000 }),
  ).toBeInTheDocument()
  const fence = document.querySelector('[data-display-only]')
  expect(fence).toHaveAttribute('inert')
  // The saved Research job itself, which only the restored Processing snapshot can draw.
  expect(within(fence as HTMLElement).getByText('Packet A · research')).toBeInTheDocument()
  expect(fence).toContainElement(
    screen.getByRole('button', { name: 'Queue new processing attempts', hidden: true }),
  )

  await act(async () => batchRead.resolve())
  expect(
    await screen.findByRole('heading', { name: live.title }, { timeout: 8000 }),
  ).toBeInTheDocument()
  expect(document.querySelector('[data-display-only]')).toBeNull()
  // The live page, still waiting for Processing's own read before its commands open.
  // TODO(#570): the restored tab's own read can set this flag before the live page exists.
  await waitFor(() => expect(processingRequested).toBe(true))
  expect(screen.getByText('Packet A · research')).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Queue new processing attempts', hidden: true }),
  ).toHaveAttribute('aria-disabled', 'true')
  expect(unexpected).toEqual([])
}, 30_000)

test('a restored-history boundary revokes FreshReadRegistry verification synchronously while keeping cached data', () => {
  const client = createServerQueryClient()
  const registry = freshReads(client)
  registry.attach()
  const key = serverQueryKey(fixtureScope, 'capture', batchId)
  const observer = Symbol('observer')
  const mountOrder = registry.nextOrder()
  registry.observe(key, observer, mountOrder)

  let startOrder = 0
  const tracked = registry.track(key, async () => {
    startOrder = registry.nextOrder()
    return fixture
  })

  return (async () => {
    await client.fetchQuery({ queryKey: key, queryFn: tracked })
    expect(startOrder).toBeGreaterThan(mountOrder)
    expect(registry.verified(key, mountOrder)).toBe(true)

    registry.revokeAllVerification()
    expect(registry.verified(key, mountOrder)).toBe(false)
    expect(client.getQueryData(key)).toEqual(fixture)
    registry.detach()
  })()
})

test('an in-flight tracked read finishing after revokeAllVerification never restores command proof', async () => {
  const client = createServerQueryClient()
  const registry = freshReads(client)
  registry.attach()
  const key = serverQueryKey(fixtureScope, 'capture', batchId)
  const observer = Symbol('observer')
  const mountOrder = registry.nextOrder()
  registry.observe(key, observer, mountOrder)

  const read = deferred<CaptureSnapshotDto>()
  const tracked = registry.track(key, () => read.promise)
  const inflight = client.fetchQuery({ queryKey: key, queryFn: tracked })

  registry.revokeAllVerification()
  read.resolve(fixture)
  await inflight
  expect(registry.verified(key, mountOrder)).toBe(false)
  registry.detach()
})

test('a superseded malformed bootstrap landing after a newer generation does not latch update-required', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across superseded malformed bootstrap')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    const historyC = '70000000-0000-4000-8000-0000000000cc'
    let activeHistory = restoredHistory
    const decodeInspection = deferred<unknown>()
    const inspectionStarted = deferred<void>()
    let interceptFirstBootstrap = true
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/bootstrap') && interceptFirstBootstrap) {
        interceptFirstBootstrap = false
        const baseBootstrap = await (await baseServe(input, init)).json()
        const malformedBody = { ...baseBootstrap, history_id: 'not-a-uuid' }
        const response = new Response(JSON.stringify(malformedBody), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': restoredHistory },
        })
        const originalClone = response.clone.bind(response)
        let cloneCalls = 0
        response.clone = () => {
          cloneCalls += 1
          const copy = originalClone()
          // First clone is App's hasInvalidConfiguredHistory inspection (held across the generation
          // advance to C); second clone is client-policy's decoder (throws on invalid UUID).
          if (cloneCalls === 1) {
            copy.json = () => {
              inspectionStarted.resolve()
              return decodeInspection.promise
            }
          }
          return copy
        }
        return response
      }
      const original = await baseServe(input, init)
      let body = await original.text()
      try {
        const value = JSON.parse(body)
        if (value.history_id) {
          value.history_id = activeHistory
        }
        if (value.id === batchId && typeof value.title === 'string') {
          value.title = activeHistory === historyC ? 'History C title' : 'Restored title'
        }
        body = JSON.stringify(value)
      } catch {
        // Not JSON: served as it is.
      }
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', activeHistory)
      return new Response(body, { status: original.status, headers })
    })

    // Start boundary B and wait until B enters await hasInvalidConfiguredHistory(rawOkResponse).
    const readyB = JSON.stringify({
      type: 'ready',
      protocol: LIVE_PROTOCOL,
      cursors: [{ stream_id: fixture.cursor.stream_id, sequence: '3', batch_id: batchId }],
      truncated: false,
      history_id: restoredHistory,
    })
    act(() => HandSocket.opened.at(-1)!.onmessage?.({ data: readyB }))
    await inspectionStarted.promise

    // While B's malformed-body inspection is awaiting, advance generation to C via health probe.
    activeHistory = historyC
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled(), { timeout: 8000 })

    // Now B's delayed inspection resolves; because it is superseded it must not latch update_required.
    const baseBootstrap = await (await baseServe('http://127.0.0.1/api/v1/bootstrap')).json()
    await act(async () => {
      decodeInspection.resolve({ ...baseBootstrap, history_id: 'not-a-uuid' })
    })
    await pastSaveDebounce()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(load).toBeEnabled()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('an open dirty tab rolled back to a legacy setup_required server latches update_required without remounting', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across legacy setup rollback')
    const baseServe = vi.mocked(fetch).getMockImplementation()!
    const writesBeforeRollback = sentWrites().length
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      const original = await baseServe(input, init)
      if (!path.endsWith('/bootstrap')) {
        return original
      }
      const { history_id: _omitted, ...legacy } = await original.json()
      return new Response(
        JSON.stringify({ ...legacy, status: 'setup_required', csrf_token: null }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastSaveDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED across legacy setup rollback')
    expect(sentWrites()).toHaveLength(writesBeforeRollback)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a health-probe boundary while the first bootstrap is pending starts a fresh bootstrap and drops the stale one without poisoning state', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)

  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let currentHistory = fixtureHistory
  let bootstrapCalls = 0
  let releaseFirst!: () => void
  const firstPending = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let firstStarted!: () => void
  const firstSawRequest = new Promise<void>((resolve) => {
    firstStarted = resolve
  })
  let releaseSecond!: () => void
  const secondPending = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  let secondStarted!: () => void
  const secondSawRequest = new Promise<void>((resolve) => {
    secondStarted = resolve
  })

  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const active = currentHistory
    const headers = { 'content-type': 'application/json', 'x-intake-history': active }
    if (path.endsWith('/health')) {
      return new Response(JSON.stringify({ status: 'ok', api_version: 'bench-intake-app/1' }), {
        status: 200,
        headers,
      })
    }
    const original = await baseServe(input, init)
    if (!path.endsWith('/bootstrap')) {
      return new Response(await original.text(), { status: original.status, headers })
    }
    bootstrapCalls += 1
    if (bootstrapCalls === 1) {
      firstStarted()
      await firstPending
      return new Response(await original.text(), {
        status: original.status,
        headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
      })
    }
    secondStarted()
    await secondPending
    const payload = await original.json()
    return new Response(JSON.stringify({ ...payload, history_id: restoredHistory }), {
      status: original.status,
      headers: { 'content-type': 'application/json', 'x-intake-history': restoredHistory },
    })
  })

  const view = render(<App />)
  try {
    await firstSawRequest
    // Observe the initial history via focus probe, then cross a boundary while the first bootstrap is still pending.
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([input]) => new URL(String(input)).pathname.endsWith('/health')),
      ).toBe(true),
    )

    currentHistory = restoredHistory
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await secondSawRequest

    // Release the stale initial bootstrap first: it must not commit or poison cache/writeGate.
    releaseFirst()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    releaseSecond()

    const title = await screen.findByLabelText('Batch title')
    expect(title).toHaveValue(fixture.title)
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(bootstrapCalls).toBe(2)
  } finally {
    releaseFirst()
    releaseSecond()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('repeated unmarked fallback reads while legacy bootstrap is in flight coalesce instead of restarting bootstrap', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  let releaseLegacyBootstrap!: () => void
  const legacyBootstrapGate = new Promise<void>((resolve) => {
    releaseLegacyBootstrap = resolve
  })
  try {
    await user.clear(title)
    await user.type(title, 'Unsaved during repeated rollback polls')

    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let legacyBootstrapStarts = 0
    let abortedBootstrapCount = 0
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/bootstrap')) {
        legacyBootstrapStarts += 1
        init?.signal?.addEventListener('abort', () => {
          abortedBootstrapCount += 1
        })
        await legacyBootstrapGate
        const original = await baseServe(input, init)
        const { history_id: _omitted, ...legacy } = await original.json()
        return new Response(JSON.stringify(legacy), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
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

    // Socket closes -> unmarked fallback reads and repeated focus/online probes fire while bootstrap is held.
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1006 }))
    await waitFor(() => expect(legacyBootstrapStarts).toBe(1), { timeout: 8000 })

    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('focus'))
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })

    expect(legacyBootstrapStarts).toBe(1)
    expect(abortedBootstrapCount).toBe(0)

    releaseLegacyBootstrap()
    expect(
      await screen.findByText(/This app needs an update/, undefined, { timeout: 8000 }),
    ).toBeVisible()
    expect(title).toHaveValue('Unsaved during repeated rollback polls')
  } finally {
    releaseLegacyBootstrap()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a superseded health probe from history A after a boundary to B is dropped and re-probed', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  let releaseHeldHealth!: () => void
  const heldHealth = new Promise<void>((resolve) => {
    releaseHeldHealth = resolve
  })
  try {
    await user.clear(title)
    await user.type(title, 'Keep draft while stale health probe drops')

    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let healthCalls = 0
    let staleStarted!: () => void
    const sawStaleHealth = new Promise<void>((resolve) => {
      staleStarted = resolve
    })
    let historyOnHealth = fixtureHistory
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/health')) {
        healthCalls += 1
        const callNumber = healthCalls
        if (callNumber === 1) {
          staleStarted()
          await heldHealth
          return new Response(JSON.stringify({ status: 'ok', api_version: 'bench-intake-app/1' }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
          })
        }
        return new Response(JSON.stringify({ status: 'ok', api_version: 'bench-intake-app/1' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': historyOnHealth },
        })
      }
      const original = await baseServe(input, init)
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', historyOnHealth)
      return new Response(await original.text(), { status: original.status, headers })
    })

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await sawStaleHealth

    // Boundary to restoredHistory happens before the held health probe returns.
    historyOnHealth = restoredHistory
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

    // Release the superseded health reply: IntakeConnection drops its stale outcome and re-probes.
    releaseHeldHealth()
    await waitFor(() => expect(healthCalls).toBeGreaterThanOrEqual(2), { timeout: 5000 })
    expect(title).toHaveValue('Keep draft while stale health probe drops')
  } finally {
    releaseHeldHealth()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)

test('a health response whose body finishes decoding after a boundary is still dropped and re-probed', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()

  let finishHealthBody = () => undefined

  try {
    await user.clear(title)
    await user.type(title, 'Keep draft while stale health body drops')

    const baseServe = vi.mocked(fetch).getMockImplementation()!
    let healthCalls = 0
    let headersSent!: () => void
    const sawHealthHeaders = new Promise<void>((resolve) => {
      headersSent = resolve
    })
    let historyOnHealth = fixtureHistory
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/health')) {
        healthCalls += 1
        if (healthCalls === 1) {
          let closed = false
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"status":"ok",'))
              finishHealthBody = () => {
                if (closed) {
                  return
                }
                closed = true
                controller.enqueue(new TextEncoder().encode('"api_version":"bench-intake-app/1"}'))
                controller.close()
              }
            },
          })
          headersSent()
          return new Response(stream, {
            status: 200,
            headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
          })
        }
        return new Response(JSON.stringify({ status: 'ok', api_version: 'bench-intake-app/1' }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': historyOnHealth },
        })
      }
      const original = await baseServe(input, init)
      const headers = new Headers(original.headers)
      headers.set('x-intake-history', historyOnHealth)
      return new Response(await original.text(), { status: original.status, headers })
    })

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await sawHealthHeaders

    // Headers already arrived with fixtureHistory; boundary lands while body decode is still pending.
    historyOnHealth = restoredHistory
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

    finishHealthBody()
    await waitFor(() => expect(healthCalls).toBeGreaterThanOrEqual(2), { timeout: 5000 })
    expect(title).toHaveValue('Keep draft while stale health body drops')
  } finally {
    finishHealthBody()
    view.unmount()
    vi.unstubAllGlobals()
  }
}, 30_000)
