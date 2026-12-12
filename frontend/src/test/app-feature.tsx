import { sessionList } from './agent-sessions'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { manualClient } from '@invimport/contracts/client'
import { fixtureHistory, fixtureScope, render } from './render'
import userEvent from '@testing-library/user-event'
import { expect, onTestFinished, vi } from 'vitest'
import App from '#/App'
import {
  HISTORY_HEADER,
  projectRecords,
  type BatchAttentionDto,
  type BootstrapDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type LiveFrameDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import {
  bootstrapReply,
  captureLot,
  healthReply,
  successStatus,
  captureNote,
  captureSnapshot,
  nextCapture,
  processingSnapshot,
} from '@invimport/contracts/testing'
import {
  fail,
  fakeIntake,
  raw,
  updateRequired,
  type FakeIntake,
  type FakePhase,
  type FakeRequest,
} from './fake-intake'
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
const streamId = '90000000-0000-4000-8000-000000000009'

/** A configured server's identity: the scope the page reads under (`fixtureScope`). */
export const identity = {
  actor_id: fixtureScope.actorId,
  target_id: fixtureScope.targetId,
  target_context_id: fixtureScope.targetContextId,
} as const

const minute = (n: number) => new Date(Date.UTC(2026, 10, 1, 11, n)).toISOString()

/**
 * The shared batch, built as the server builds it: created, given defaults, a Part and a lot with
 * its note, and the lot's quantity set, one event per edit. Further edits then take its revision
 * past 2^53, so revision strings must stay exact.
 */
function sharedBatch(): CaptureSnapshotDto {
  const created = captureSnapshot({
    id: batchId,
    source_id: '40000000-0000-4000-8000-000000000004',
    title: 'Separate packets',
    actor_id: identity.actor_id,
    target_context_id: identity.target_context_id,
    updated_at: minute(0),
    cursor: { stream_id: streamId, sequence: '1' },
  })
  const defaults = nextCapture(created, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: minute(1),
    defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  }))
  const withPart = nextCapture(defaults, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: minute(2),
    parts: [{ id: partId, label: 'Shared resistor', revision: '1', choice: { mode: 'unset' } }],
  }))
  const withLot = nextCapture(withPart, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: minute(3),
    lots: [captureLot({ id: lotId, label: 'Packet A', part_subject_id: partId })],
    notes: [
      ...read.notes,
      captureNote({
        id: '80000000-0000-4000-8000-000000000008',
        subject_id: lotId,
        text: 'Original approx.20; human count differs.',
        actor_id: identity.actor_id,
        created_at: minute(3),
      }),
    ],
  }))
  const counted = nextCapture(withLot, { events: 1, batch: 1, lots: { [lotId]: 2 } }, (read) => ({
    ...read,
    updated_at: minute(4),
    lots: [{ ...read.lots[0], quantity: { mode: 'set', value: '0.000001' } }],
  }))
  // 9007199254740993 is 2^53 + 1, the first revision a JavaScript number cannot hold.
  const edits = Number(9007199254740993n - BigInt(counted.revision))
  return nextCapture(counted, { events: edits, batch: edits })
}

export const fixture: CaptureSnapshotDto = sharedBatch()

/** The read the server returns after one accepted edit: one event, one batch revision. */
export function editedRead(
  read: CaptureSnapshotDto,
  change: (read: CaptureSnapshotDto) => CaptureSnapshotDto,
): CaptureSnapshotDto {
  return nextCapture(read, { events: 1, batch: 1 }, change)
}

/** The read a restored database serves for the same batch: renamed since the earlier history. */
export function retitled(read: CaptureSnapshotDto, title: string) {
  return editedRead(read, (next) => ({ ...next, title }))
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
  const { intake } = appServer({ check: 'manual' })
  try {
    render(<App />)
    await screen.findByRole('heading', { name: fixture.title }, { timeout: WARM_UP_TIMEOUT_MS })
  } finally {
    cleanup()
    intake.abandon()
    intake.check()
    current = undefined
    vi.unstubAllGlobals()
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

/** The import run the header lists as queued: confirmed, not dispatched (`header/imports.ts`). */
function headerWork(): HeaderWorkDto {
  return {
    ...identity,
    observed_at: minute(5),
    work: [
      {
        kind: 'import',
        id: activityRunId,
        batch_id: batchId,
        stage: 'inventory',
        state: 'queued',
        steps: [
          { name: 'approval', state: 'confirmed' },
          { name: 'dispatch', state: 'queued' },
          { name: 'inventory', state: 'none' },
        ],
        steps_complete: false,
      },
    ],
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
    lane_occupied: false,
  }
}

function summaryOf(read: CaptureSnapshotDto) {
  const { id, source_id, title, revision, archived, updated_at } = read
  return { id, source_id, title, revision, archived, updated_at }
}

/** The shared batch's manual workspace: its one lot, unreviewed, and no runs. */
export function manualWorkspace(read: CaptureSnapshotDto = fixture): ManualWorkspaceDto {
  return {
    batch_id: read.id,
    revision: read.revision,
    supported: true,
    capability: 'owned-fake-stock/1',
    lots: read.lots.map((lot) => ({ lot_id: lot.id, reviewed: false, issues: [] })),
    runs: [],
    preparations: [],
    preparations_truncated: false,
    cursor: read.cursor,
  }
}

/**
 * The operator projection of the shared batch (`operator-review/projection.ts`): its unchosen Part
 * is each lot's one blocking issue (`review/model.ts`), and nothing is reviewed or approved.
 */
export function operatorReviewOf(read: CaptureSnapshotDto): OperatorReviewDto {
  return {
    batch_id: read.id,
    revision: read.revision,
    lots: read.lots.map((lot) => ({
      lot_id: lot.id,
      label: lot.label,
      part_subject_id: lot.part_subject_id,
      shared_lot_ids: [],
      review_state: 'unreviewed',
      approved: false,
      issues: [
        {
          code: 'part_choice_required',
          severity: 'blocking',
          message: 'Explicitly choose a new Part or an observed existing Part for this lot.',
          subject_id: lot.id,
          lot_id: lot.id,
          run_id: null,
          dependency_digest: null,
          disposition: null,
        },
      ],
      predecessor_lot_ids: [],
    })),
    retired_lots: [],
    instructions: [],
    cursor: read.cursor,
  }
}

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

/**
 * The batch's attention with no processing jobs, counted as `attention/projection.ts` counts them;
 * with media off its records are those `projectRecords` makes (`attention/reader.ts`).
 */
export function attentionOf(read: CaptureSnapshotDto): BatchAttentionDto {
  const { records } = projectRecords({
    capture: read,
    processing: processingSnapshot(read),
    lotGroups: null,
  })
  const decisions = records.filter((record) => record.state === 'choose')
  return {
    batch_id: read.id,
    revision: read.revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 0,
      lots: read.lots.length,
      paused: false,
      steps: { examine: idleStep, research: idleStep, images: idleStep, inventory: idleStep },
    },
    review: {
      to_check: read.lots.length,
      changed_after_review: 0,
      needs_answer: 0,
      to_decide: decisions.length,
      records: records.length,
    },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: decisions.map((record) => ({
      key: `decision:${record.key}`,
      group: 'decision',
      tab: 'review',
      title: record.decision!.detail,
      detail: read.parts.find((part) => `part:${part.id}` === record.key)?.label ?? record.key,
      route: `${read.id}/review/records/${record.key.replace(':', '/')}`,
    })),
    items_truncated: false,
  }
}

/** The bootstrap a server of this identity sends: with its history, or none with no database. */
export function bootstrapFor(
  history: string | null,
  overrides: Partial<BootstrapDto> = {},
): BootstrapDto {
  return history === null
    ? bootstrapReply({ ...identity, ...overrides }, { database: false })
    : bootstrapReply({ ...identity, history_id: history, ...overrides })
}

/**
 * Whether a write names the history the server serves. The server refuses an explicit mismatch,
 * and a write naming none except a receipt replay (`onRequest` in `intake-server/src/api/server.ts`,
 * `writeCurrent` in `api/client-level.ts`); the fake models only the client-level half online.
 */
export function namesHistory(request: FakeRequest) {
  const named = request.headers.get(HISTORY_HEADER)
  return request.history === null || named === request.history
}

export interface AppServer {
  intake: FakeIntake
  /** The batch as the server holds it now. */
  batch: CaptureSnapshotDto
  /** The token this server's bootstrap issues; set it before a restart to rotate it. */
  csrf: string
  /** The identity its bootstrap and header reads name. */
  identity: { actor_id: string; target_id: string; target_context_id: string }
  phase: FakePhase
  /** The online history, kept across a restart that names none. */
  history: string
  /** Each phase change, with how many requests the server had received before it. */
  phases: { phase: FakePhase; history: string; requests: number }[]
  /** Writes the server accepted, by path. */
  accepted: string[]
  /** The server is from a build before database histories. */
  legacy: boolean
  /** Adds or replaces a route; it answers as a legacy build while `legacy` is set. */
  on(route: string, handler: Handler): AppServer
  /** Restarts the server in a phase, on `history` or the one it served before. */
  setPhase(phase: FakePhase, options?: { history?: string }): void
}

let current: AppServer | undefined

/** The server the test runs against; one per test. */
export function server(): AppServer {
  if (!current) {
    throw new Error('app_server_missing: call appServer() first')
  }
  return current
}

/**
 * The intake server the App runs against, on `fetch`: the shared batch, its manual workspace and
 * the header reads, with saves of the batch title. A test adds or replaces routes on `intake`.
 */
export function appServer(
  options: {
    phase?: FakePhase
    history?: string
    /** A save waits for it before the server applies it. */
    gate?: Promise<void>
    /** Another client saves first: a save is refused with a revision conflict. */
    conflict?: boolean
    /** For a warm-up outside a test, which checks the fake itself. */
    check?: 'manual'
  } = {},
): AppServer {
  const history = options.history ?? fixtureHistory
  const intake = fakeIntake({ phase: options.phase, history, check: options.check })
  vi.stubGlobal('fetch', intake.fetch)
  const app: AppServer = {
    intake,
    batch: fixture,
    csrf: 'c'.repeat(64),
    identity: { ...identity },
    phase: options.phase ?? 'online',
    history,
    phases: [],
    accepted: [],
    legacy: false,
    on(route, handler) {
      on(route, handler)
      return app
    },
    setPhase(phase, change = {}) {
      app.history = change.history ?? app.history
      intake.setPhase(phase, { history: app.history })
      app.phase = phase
      app.phases.push({ phase, history: app.history, requests: intake.requests.length })
    },
  }
  current = app
  if (options.check !== 'manual') {
    onTestFinished(() => {
      current = undefined
    })
  }

  // A build from before histories sends no history, in a header or a bootstrap (`legacy`).
  const on = (route: string, handler: Handler) =>
    intake.on(route, async (request) => {
      const given = await handler(request)
      return app.legacy ? legacyReply(request, given) : given
    })

  intake.on('GET /api/v1/health', (request) =>
    app.legacy ? legacyReply(request, healthReply()) : healthReply(),
  )

  on('GET /api/v1/bootstrap', (request) =>
    bootstrapFor(request.history, { ...app.identity, csrf_token: app.csrf }),
  )
  on('GET /api/v1/connection-status', () => ({
    ...app.identity,
    target: {
      state: 'unconfigured',
      freshness: 'unobserved',
      observed_at: null,
      failure_code: null,
      navigation_url: null,
      label: null,
    },
  }))
  on('GET /api/v1/header-work', () => ({ ...headerWork(), ...app.identity }))
  on('GET /api/v1/processing-activity', () => ({
    jobs: [],
    lane_occupied: false,
    truncated: false,
  }))
  on('GET /api/v1/activity', () => ({
    runs: [{ batch_id: batchId, run_id: activityRunId, state: 'queued' }],
    truncated: false,
  }))
  on('GET /api/v1/inbox/identities', () => ({
    batches: [summaryOf(app.batch)],
    truncated: false,
  }))
  on('GET /api/v1/batches', () => ({ batches: [summaryOf(app.batch)], truncated: false }))
  on('GET /api/v1/inbox', () => ({
    batches: [{ ...summaryOf(app.batch), workflow: inboxWorkflow }],
    truncated: false,
  }))
  on('GET /api/v1/batches/{id}', (request) =>
    request.params.id === app.batch.id ? app.batch : batchNotFound(),
  )
  on('GET /api/v1/batches/{id}/manual', () => manualWorkspace(app.batch))
  on('GET /api/v1/batches/{id}/operator-review', () => operatorReviewOf(app.batch))
  on('GET /api/v1/batches/{id}/attention', () => attentionOf(app.batch))
  on('GET /api/v1/batches/{id}/processing', () => processingSnapshot(app.batch))
  on('GET /api/v1/batches/{id}/processing/activity', () => ({ entries: [] }))
  on('POST /api/v1/batches/{id}/edits', async (request) => {
    if (!namesHistory(request)) {
      return updateRequired()
    }
    const body = request.body as CaptureEditDto
    await options.gate
    // The repository refuses a stale expected revision (`capture/repository.ts`).
    const stale = body.expected_revision !== app.batch.revision
    if (options.conflict || stale) {
      if (options.conflict) {
        app.batch = retitled(app.batch, 'Another saved title')
      }
      return fail(
        412,
        'revision_conflict',
        'refresh',
        'Another client saved first. Your unsaved input has not been applied.',
      )
    }
    app.accepted.push(request.path)
    const title = 'title' in body.change ? body.change.title : undefined
    app.batch = editedRead(app.batch, (read) => (title ? { ...read, title } : read))
    return app.batch
  })
  return app
}

type Handler = (request: FakeRequest) => unknown

/**
 * The reply a build from before database histories sends: the same body without `history_id`, and
 * no history header. Its replies are sent raw, as the fake sends every reply with a history.
 */
function legacyReply(request: FakeRequest, given: unknown) {
  const reply = given as { kind?: string; status?: number; body?: unknown }
  const status =
    reply.kind === 'reply' ? reply.status! : successStatus(request.method, request.template!)
  const { history_id: _dropped, ...body } = (reply.kind === 'reply' ? reply.body : given) as Record<
    string,
    unknown
  >
  return raw(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

/** The 404 the server sends for a batch outside its scope (`capture/routes.ts`). */
export const batchNotFound = () => fail(404, 'not_found', 'none', 'Batch not found.')

/**
 * The browser socket the App opens, driven by the test. It records how many requests the server
 * had received when it was opened, so a test can order it against them. The server registers its
 * live route only with a database (`registerLive` in `intake-server/src/main.ts`), so with none the
 * upgrade is refused: as a browser does, the socket fires `error`, then `close` with 1006, and
 * never `open`.
 */
export class FakeSocket {
  static opened: FakeSocket[] = []
  onopen?: (() => void) | null
  onmessage?: ((event: { data: string }) => void) | null
  onclose?: ((event: { code: number }) => void) | null
  onerror?: (() => void) | null
  sent: string[] = []
  closed = false
  /** Whether `open` fired: the server accepted the upgrade. */
  isOpen = false
  readonly afterRequests: number
  readonly refused: boolean

  constructor() {
    FakeSocket.opened.push(this)
    this.afterRequests = current?.intake.requests.length ?? 0
    this.refused = current?.phase === 'no_database'
    if (this.refused) {
      setTimeout(() => {
        this.onerror?.()
        this.onclose?.({ code: 1006 })
      }, 0)
    }
  }

  /** The server accepts the upgrade. */
  open() {
    if (this.refused) {
      throw new Error('fake_socket_refused: the server refused this upgrade')
    }
    act(() => {
      this.isOpen = true
      this.onopen?.()
    })
  }

  /** The server sends a frame. */
  receive(frame: LiveFrameDto | string) {
    act(() => this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) }))
  }

  /** The server closes the socket. */
  drop(code: number) {
    act(() => this.onclose?.({ code }))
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

/** Opens sockets with `FakeSocket` from now on. */
export function fakeSockets() {
  FakeSocket.opened = []
  vi.stubGlobal('WebSocket', FakeSocket)
}

/** Every request sent with a method other than GET or HEAD. */
export function writesSent() {
  return server().intake.requests.filter((request) => !['GET', 'HEAD'].includes(request.method))
}

/** The bootstrap reads the server has received. */
export function bootstrapsServed() {
  return server().intake.requests.filter((request) => request.path === '/api/v1/bootstrap').length
}

/** Lets an idle-debounced save fire, if anything would still send one. Needs fake timers. */
export async function pastDebounce() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
}

/** Fake timers that also follow the real clock, so testing-library's waits still run. */
export function fakeTime() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}
