import { sessionList } from './agent-sessions'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { manualClient } from '@invimport/contracts/client'
import { fixtureHistory, render } from './render'
import userEvent from '@testing-library/user-event'
import { expect, vi } from 'vitest'
import App from '#/App'
import { type CaptureSnapshotDto } from '@invimport/contracts'
import { agentSettings } from './agent-settings'

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
export function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

export const batchId = '10000000-0000-4000-8000-000000000001'
export const partId = '20000000-0000-4000-8000-000000000002'
export const lotId = '30000000-0000-4000-8000-000000000003'
// TODO(#557): revision and cursor can't occur together, and the batch creation note is missing.
export const fixture: CaptureSnapshotDto = {
  id: batchId,
  source_id: '40000000-0000-4000-8000-000000000004',
  title: 'Separate packets',
  revision: '9007199254740993',
  archived: false,
  updated_at: '2026-11-01T12:00:00Z',
  actor_id: '50000000-0000-4000-8000-000000000005',
  target_context_id: '60000000-0000-4000-8000-000000000006',
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  parts: [{ id: partId, label: 'Shared resistor', revision: '1', choice: { mode: 'unset' } }],
  lots: [
    {
      id: lotId,
      label: 'Packet A',
      revision: '3',
      contribution_key: '70000000-0000-4000-8000-000000000007',
      part_subject_id: partId,
      quantity: { mode: 'set', value: '0.000001' },
      location: { mode: 'inherit' },
    },
  ],
  observations: [],
  notes: [
    {
      id: '80000000-0000-4000-8000-000000000008',
      subject_id: lotId,
      text: 'Original approx.20; human count differs.',
      actor_id: '50000000-0000-4000-8000-000000000005',
      created_at: '2026-11-01T12:00:00Z',
      producer: 'human',
    },
  ],
  cursor: { stream_id: '90000000-0000-4000-8000-000000000009', sequence: '3' },
}

export const inboxWorkflow = {
  lots: 1,
  ready: 0,
  needs_review: 1,
  blocked: 0,
  approved: 0,
  open_questions: 0,
  active_jobs: 0,
  latest_round: null,
  thumbnail: null,
}

export const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
  })

// TODO(#557): the queued import lists only its approval step; the server also sends dispatch and inventory.
export function headerRead(path: string) {
  if (path.endsWith('/health')) {
    return response({ status: 'ok', api_version: 'bench-intake-app/1' })
  }
  const identity = {
    actor_id: fixture.actor_id,
    target_id: 'a0000000-0000-4000-8000-00000000000a',
    target_context_id: fixture.target_context_id,
  }
  if (path.endsWith('/connection-status')) {
    return response({
      ...identity,
      target: {
        state: 'unconfigured',
        freshness: 'unobserved',
        observed_at: null,
        failure_code: null,
        navigation_url: null,
        label: null,
      },
    })
  }
  if (path.endsWith('/header-work')) {
    return response({
      ...identity,
      observed_at: new Date().toISOString(),
      work: [
        {
          kind: 'import',
          id: activityRunId,
          batch_id: batchId,
          stage: 'inventory',
          state: 'queued',
          steps: [{ name: 'approval', state: 'confirmed' }],
          steps_complete: false,
        },
      ],
      active_sessions: [],
      paused_batches: [],
      paused_truncated: false,
      work_truncated: false,
      sessions_truncated: false,
      lane_occupied: false,
    })
  }
  return undefined
}

// TODO(#418): five mocks below still copy this body, and one the 404 body, instead of these helpers.
export function bootstrapRead() {
  return response({
    mode: 'development-key',
    banner: 'Single-operator development mode — not a verified human session',
    status: 'configured',
    actor_id: fixture.actor_id,
    target_id: 'a0000000-0000-4000-8000-00000000000a',
    target_context_id: fixture.target_context_id,
    mutation_enabled: false,
    permission_gate: 'deferred_T11',
    csrf_token: 'a'.repeat(64),
    history_id: fixtureHistory,
  })
}

export const notFound = () =>
  response({ code: 'not_found', message: 'Not found', correlation_id: 'test' }, 404)

/** The warm-up's own wait: it pays the cost that findBy's 1 s default no longer has to. */
export const WARM_UP_TIMEOUT_MS = 8000

/**
 * The file's first App mount on a batch compiles contract validators and injects its component
 * styles, which jsdom re-parses per rule. Paying that here keeps it out of the first App test's
 * findBy and test timeouts.
 */
export async function warmUpBatchRoute() {
  location.hash = batchId
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('bootstrap')) {
      return bootstrapRead()
    }
    if (path.endsWith(batchId)) {
      return response(fixture)
    }
    return headerRead(path) ?? notFound()
  })
  try {
    render(<App />)
    await screen.findByRole('heading', { name: fixture.title }, { timeout: WARM_UP_TIMEOUT_MS })
  } finally {
    cleanup()
    fetchSpy.mockRestore()
    sessionStorage.clear()
    history.replaceState(null, '', location.pathname + location.search)
  }
}

export async function clickOriginalRun(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByRole('link', { name: 'Open original run' })) {
    await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  }
  await user.click(await screen.findByRole('link', { name: 'Open original run' }))
}

export const activityRunId = 'a0000000-0000-4000-8000-00000000000a'
export const activityDestination = `${batchId}/changes/added/${activityRunId}`

export function navigationServer(conflict = false, gate?: Promise<void>) {
  let saved = fixture
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const header = headerRead(path)
    if (header) {
      return header
    }
    if (path.endsWith('/processing-activity')) {
      return response({ jobs: [], lane_occupied: false, truncated: false })
    }
    if (path.endsWith('/bootstrap')) {
      return response({
        mode: 'development-key',
        banner: 'Single-operator development mode — not a verified human session',
        status: 'configured',
        actor_id: fixture.actor_id,
        target_id: activityRunId,
        target_context_id: fixture.target_context_id,
        mutation_enabled: false,
        permission_gate: 'deferred_T11',
        csrf_token: 'a'.repeat(64),
        history_id: fixtureHistory,
      })
    }
    if (path.endsWith('/activity')) {
      return response({
        runs: [{ batch_id: batchId, run_id: activityRunId, state: 'queued' }],
        truncated: false,
      })
    }
    if (path.endsWith('/inbox/identities')) {
      return response({
        batches: [
          {
            id: batchId,
            source_id: fixture.source_id,
            title: fixture.title,
            revision: fixture.revision,
            archived: false,
            updated_at: fixture.updated_at,
          },
        ],
        truncated: false,
      })
    }
    if (path.endsWith('/batches') || path.endsWith('/inbox')) {
      return response({
        batches: [
          {
            id: batchId,
            source_id: fixture.source_id,
            title: fixture.title,
            revision: fixture.revision,
            archived: false,
            updated_at: fixture.updated_at,
            workflow: inboxWorkflow,
          },
        ],
        truncated: false,
      })
    }
    if (path.endsWith('/manual')) {
      return response({
        batch_id: batchId,
        revision: saved.revision,
        supported: true,
        capability: 'owned-fake-stock/1',
        lots: [{ lot_id: lotId, reviewed: false, issues: [] }],
        runs: [],
        preparations: [],
        preparations_truncated: false,
        cursor: saved.cursor,
      })
    }
    if (path.endsWith('/edits')) {
      const body = JSON.parse(String(init?.body))
      await gate
      saved = {
        ...fixture,
        title: conflict ? 'Another saved title' : body.change.title,
        revision: '9007199254740994',
      }
      if (conflict) {
        return response(
          {
            code: 'revision_conflict',
            message: 'Conflict',
            recovery: 'refresh',
            correlation_id: 'test',
          },
          412,
        )
      }
    }
    return response(saved)
  })
}

export function reviewManual() {
  return manualClient(location.origin, 'a'.repeat(64), async (input) => {
    if (new URL(String(input)).pathname.endsWith('/manual')) {
      return response({
        batch_id: batchId,
        revision: fixture.revision,
        supported: true,
        capability: 'owned-fake-stock/1',
        lots: [{ lot_id: lotId, reviewed: false, issues: [] }],
        runs: [],
        preparations: [],
        preparations_truncated: false,
        cursor: fixture.cursor,
      })
    }
    throw new Error('unexpected_manual_call')
  })
}

/** Agent settings and sessions for the Settings › Agents page; empty reads elsewhere. */
export function agentSettingsServer() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/agent-settings')) {
      return response(
        agentSettings('7', { provider: 'claude', authentication: 'subscription', model: 'sonnet' }),
      )
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList())
    }
    return headerRead(path) ?? navigationFallback(path)
  })
}

/** Bootstrap and empty reads for routes that open no batch. */
export function navigationFallback(path: string) {
  if (path.endsWith('/bootstrap')) {
    return response({
      mode: 'development-key',
      banner: 'Single-operator development mode — not a verified human session',
      status: 'configured',
      actor_id: fixture.actor_id,
      target_id: activityRunId,
      target_context_id: fixture.target_context_id,
      mutation_enabled: false,
      permission_gate: 'deferred_T11',
      csrf_token: 'a'.repeat(64),
      history_id: fixtureHistory,
    })
  }
  return response({ code: 'not_found', message: 'Not found', correlation_id: 'test' }, 404)
}

/** A browser socket each test drives by hand; every one the app opens is kept, in order. */
export class HandSocket {
  static opened: HandSocket[] = []
  onopen?: () => void
  onmessage?: ((event: { data: string }) => void) | null
  onclose?: ((event: { code: number }) => void) | null
  onerror?: (() => void) | null
  sent: string[] = []
  closed = false

  constructor() {
    HandSocket.opened.push(this)
  }

  send(value?: string) {
    if (value !== undefined) {
      this.sent.push(value)
    }
  }

  close() {
    this.closed = true
  }
}

/** Every request sent with a method other than GET or HEAD. */
export function sentWrites() {
  return vi
    .mocked(fetch)
    .mock.calls.filter(
      ([input, init]) =>
        !['GET', 'HEAD'].includes(
          (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
        ),
    )
}

/** Renders the batch page with hand-driven sockets, once its first socket is open. */
export async function batchWithSockets() {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer()
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await waitFor(() => expect(HandSocket.opened.length).toBeGreaterThan(0))
  return { view, title }
}

/** Lets an idle-debounced save fire, if anything would still send one. */
export async function pastSaveDebounce() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
  })
}

export const restoredHistory = '70000000-0000-4000-8000-0000000000bb'

/**
 * From now on the same batch is served from a restored database: every response names its
 * history, the batch has another title, and a write naming the earlier history is refused as the
 * server refuses it. Returns the writes the restored server accepted.
 */
export function restoreServer({
  targetContextId,
  failBootstrap = false,
}: { targetContextId?: string; failBootstrap?: boolean } = {}) {
  const serve = vi.mocked(fetch).getMockImplementation()!
  const accepted: string[] = []
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : undefined
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    const sent = new Headers(init?.headers ?? request?.headers).get('x-intake-history')
    if (!['GET', 'HEAD'].includes(method) && sent !== restoredHistory) {
      return new Response(
        JSON.stringify({
          code: 'update_required',
          message: 'This page is out of date. Reload it before saving changes.',
          recovery: 'none',
          correlation_id: 'test',
        }),
        {
          status: 409,
          headers: {
            'content-type': 'application/json',
            'x-intake-history': restoredHistory,
            'x-intake-update-required': '1',
          },
        },
      )
    }
    if (!['GET', 'HEAD'].includes(method)) {
      accepted.push(new URL(String(request?.url ?? input)).pathname)
    }
    if (failBootstrap && String(input).endsWith('/bootstrap')) {
      return new Response('{}', { status: 503, headers: { 'x-intake-history': restoredHistory } })
    }
    const original = await serve(input, init)
    let body = await original.text()
    try {
      const value = JSON.parse(body)
      if (value.history_id) {
        value.history_id = restoredHistory
        if (targetContextId) {
          value.target_context_id = targetContextId
        }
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
  return {
    accepted,
    /** The bootstrap read succeeds again. */
    recover: () => {
      failBootstrap = false
    },
  }
}

/** The bootstrap reads sent so far. */
export function bootstrapReads() {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/bootstrap'))
    .length
}
