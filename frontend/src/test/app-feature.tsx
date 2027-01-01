import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
import { act, cleanup, screen } from '@testing-library/react'
import { fixtureHistory, fixtureScope, render } from './render'
import userEvent from '@testing-library/user-event'
import { onTestFinished, vi } from 'vitest'
import App from '#/App'
import {
  HISTORY_HEADER,
  LIVE_PROTOCOL,
  projectRecords,
  validate,
  type BatchAttentionDto,
  type BootstrapDto,
  type DevelopmentKeyBootstrapDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type HeaderWorkDto,
  type LiveFrameDto,
  type LiveSubscribeDto,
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
import { strictJson } from '@invimport/contracts/json'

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
    defaults: { location: { mode: 'clear' } },
  }))
  const withPart = nextCapture(defaults, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: minute(2),
    parts: [{ id: partId, label: 'Shared resistor', revision: '1', choice: { mode: 'unset' } }],
  }))
  const withLot = nextCapture(withPart, { events: 1, batch: 1 }, (read) => ({
    ...read,
    updated_at: minute(3),
    // The database stamps a lot when it is formed (`0027_lot_formed_at.sql`).
    lots: [
      captureLot({ id: lotId, label: 'Packet A', part_subject_id: partId, formed_at: minute(3) }),
    ],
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
  const counted = nextCapture(withLot, { events: 1, batch: 1, lots: { [lotId]: 1 } }, (read) => ({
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

/**
 * A batch's inbox counts, as the inbox derives them from the operator projection
 * (`inbox/projection.ts`): a lot with a blocking issue is blocked, an unreviewed one needs review.
 */
export function inboxWorkflowOf(read: CaptureSnapshotDto) {
  const { lots } = operatorReviewOf(read)
  return {
    lots: lots.length,
    ready: 0,
    needs_review: lots.length,
    blocked: lots.filter((lot) => lot.issues.length > 0).length,
    approved: 0,
    open_questions: 0,
    active_jobs: 0,
    possible_duplicates: 0,
    latest_round: null,
    thumbnail: null,
  }
}

export const inboxWorkflow = inboxWorkflowOf(fixture)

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

export const restoredHistory = '70000000-0000-4000-8000-0000000000bb'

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
    batch_steps: [],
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
    capability: 'owned-fake-effects/5',
    lots: read.lots.map((lot) => ({
      lot_id: lot.id,
      reviewed: false,
      issues: lotIssues(read, lot),
    })),
    runs: [],
    preparations: [],
    preparations_truncated: false,
    cursor: read.cursor,
  }
}

/**
 * The issues materialization gives a lot (`materialize` in `review/model.ts`): only an unchosen
 * Part, as the fake's batches set nothing else that raises one. The manual workspace carries them
 * through (`review/manual.service.ts`) and the operator projection marks them blocking.
 */
function lotIssues(read: CaptureSnapshotDto, lot: CaptureSnapshotDto['lots'][number]) {
  const part = read.parts.find((candidate) => candidate.id === lot.part_subject_id)
  const chosen = part && (part.choice.mode === 'set' || part.choice.mode === 'create')
  return chosen
    ? []
    : [
        {
          code: 'part_choice_required',
          message: 'Explicitly choose a new Part or an observed existing Part for this lot.',
          lot_id: lot.id,
          run_id: null,
        },
      ]
}

/**
 * The operator projection of the shared batch (`operator-review/projection.service.ts`): each lot's
 * materialization issues are blocking, and nothing is reviewed or approved.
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
      issues: lotIssues(read, lot).map((issue) => ({
        ...issue,
        severity: 'blocking' as const,
        subject_id: lot.id,
        dependency_digest: null,
        disposition: null,
      })),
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
    settings: DEFAULT_DECISION_SETTINGS,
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
      steps: { examine: idleStep, research: idleStep, images: idleStep },
    },
    review: {
      to_check: read.lots.length,
      changed_after_review: 0,
      needs_answer: 0,
      to_decide: decisions.length,
      records: records.length,
    },
    changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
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
  overrides: Partial<DevelopmentKeyBootstrapDto> = {},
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
/** Routes that look the batch up first, so another batch is not found (`batch` in `capture/capture.service.ts`). */
const BATCH_LOOKUPS = new Set(['GET /api/v1/batches/{id}', 'POST /api/v1/batches/{id}/edits'])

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
  /** Refuses a request before its route runs, as a gate does. */
  guard?: (request: FakeRequest) => unknown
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
      const otherBatch = route.includes('/batches/{id}') && request.params.id !== app.batch.id
      const refused = app.guard?.(request)
      if (refused) {
        return refused
      }
      const given = otherBatch ? anotherBatch(route, request) : await handler(request)
      return app.legacy ? legacyReply(request, given) : given
    })

  // The fake holds one batch. A write naming another history is refused before any route
  // (`api/server.ts`); then only a route whose not-found reply is modelled answers for another
  // batch, and any other route fails the test rather than guess the server's reply.
  const anotherBatch = (route: string, request: FakeRequest) => {
    if (request.method !== 'GET' && !namesHistory(request)) {
      return updateRequired()
    }
    if (BATCH_LOOKUPS.has(route)) {
      return batchNotFound()
    }
    throw new Error(`the fake holds only batch ${app.batch.id}: ${request.method} ${request.path}`)
  }

  intake.on('GET /api/v1/health', (request) =>
    app.legacy ? legacyReply(request, healthReply()) : healthReply(),
  )

  on('GET /api/v1/bootstrap', (request) =>
    bootstrapFor(request.history, { ...app.identity, csrf_token: app.csrf }),
  )
  // `projectReadiness` (intake-server `agents/agent-readiness.service.ts`): ready unless a known
  // fact stops every provider or the default one. A test replaces the route to show the strip.
  on('GET /api/v1/agents/readiness', () => ({ state: 'ready' }))
  on('GET /api/v1/connection-status', () => ({
    ...app.identity,
    target: {
      state: 'unconfigured',
      freshness: 'unobserved',
      observed_at: null,
      failure_code: null,
      navigation_url: null,
      kind: 'configured',
      label: null,
    },
  }))
  on('GET /api/v1/header-work', () => ({ ...headerWork(), ...app.identity }))
  on('GET /api/v1/processing-activity', () => ({
    jobs: [],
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
    batches: [{ ...summaryOf(app.batch), workflow: inboxWorkflowOf(app.batch) }],
    truncated: false,
  }))
  on('GET /api/v1/batches/{id}', () => app.batch)
  on('GET /api/v1/batches/{id}/manual', () => manualWorkspace(app.batch))
  on('GET /api/v1/batches/{id}/operator-review', () => operatorReviewOf(app.batch))
  on('GET /api/v1/batches/{id}/attention', () => attentionOf(app.batch))
  on('GET /api/v1/batches/{id}/processing', () => processingSnapshot(app.batch))
  // `fieldQuestionsRead` in `processing/field-questions.service.ts`; no field is asked here.
  on('GET /api/v1/batches/{id}/field-questions', () => ({
    batch_id: app.batch.id,
    capture_revision: app.batch.revision,
    questions: [],
  }))
  on('GET /api/v1/batches/{id}/processing/activity', () => ({
    entries: [],
    stream_cursor: app.batch.cursor,
  }))
  on('GET /api/v1/batches/{id}/flags', () => ({ batch_id: batchId, flags: [] }))
  on('POST /api/v1/batches/{id}/edits', async (request) => {
    if (!namesHistory(request)) {
      return updateRequired()
    }
    const body = request.body as CaptureEditDto
    // Only the batch's title saves are modelled: the settings form sends its other fields as they
    // stand. Any other change, such as a lot's, fails the test rather than be acknowledged unapplied.
    const { kind, ...fields } = body.change
    if (!['batch', 'settings', 'batch_settings'].includes(kind) || !('title' in fields)) {
      throw new Error(`the fake models only title saves: ${JSON.stringify(body.change)}`)
    }
    await options.gate
    // The repository refuses a stale expected revision (`capture/capture.service.ts`).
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
    const { title } = fields as { title: string }
    app.batch = editedRead(app.batch, (read) => ({ ...read, title }))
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
/**
 * The URL a browser's `WebSocket` constructor connects to: resolved against the page, with `http(s):`
 * mapped to `ws(s):`. Like the browser, it throws a `SyntaxError` for another scheme or a fragment.
 */
function socketUrl(input: string | URL) {
  const url = new URL(input, location.href)
  url.protocol =
    ({ 'http:': 'ws:', 'https:': 'wss:' } as Record<string, string>)[url.protocol] ?? url.protocol
  if (!['ws:', 'wss:'].includes(url.protocol) || url.hash || String(input).includes('#')) {
    throw new DOMException(`The URL '${String(input)}' is invalid.`, 'SyntaxError')
  }
  return url
}

/** The page's own origin, over the socket scheme its page scheme maps to, at the live path. */
function isLiveRoute(url: URL) {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.protocol === scheme && url.host === location.host && url.pathname === '/api/v1/live'
}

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
  /** The subscription the server accepted, if it accepted one. */
  subscription?: LiveSubscribeDto
  #framed = false
  /** The process that took the upgrade: its token, and the restart count it ran under. */
  readonly #server = current && { csrf: current.csrf, restarts: current.phases.length }

  constructor(input: string | URL) {
    const url = socketUrl(input)
    FakeSocket.opened.push(this)
    this.afterRequests = current?.intake.requests.length ?? 0
    // The server registers its live route only with a database, at one path (`live/routes.ts`).
    this.refused = current?.phase === 'no_database' || !isLiveRoute(url)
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
    if (this.#retired()) {
      throw new Error('fake_socket_retired: the server that took this upgrade has restarted')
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

  /** The App sends a frame; a refused subscription closes the socket, as the server closes it. */
  send(value?: string) {
    if (value === undefined) {
      return
    }
    this.sent.push(value)
    const refusal =
      this.isOpen && this.#server && !this.#retired()
        ? this.#subscribe(value, this.#server.csrf)
        : undefined
    if (refusal !== undefined) {
      setTimeout(() => this.drop(refusal), 0)
    }
  }

  /** A restart terminates the process's sockets (`preClose` in `live/routes.ts`). */
  #retired() {
    return this.#server !== undefined && current?.phases.length !== this.#server.restarts
  }

  /**
   * The live route's checks on a frame, in its order: one frame only
   * (`intake-server/src/live/routes.ts`), the protocol, the `LiveSubscribe` contract, then the CSRF
   * token and unique cursor streams (`live/subscription.ts`). Returns the close code of a refusal.
   */
  #subscribe(frame: string, csrf: string): number | undefined {
    if (this.#framed) {
      return 1008
    }
    this.#framed = true
    try {
      const value = strictJson(frame)
      if (
        value &&
        typeof value === 'object' &&
        'protocol' in value &&
        value.protocol !== LIVE_PROTOCOL
      ) {
        return 1002
      }
      validate('LiveSubscribe', value)
      const subscription = value as LiveSubscribeDto
      const streams = new Set(subscription.cursors.map((cursor) => cursor.stream_id))
      if (subscription.csrf_token !== csrf || streams.size !== subscription.cursors.length) {
        return 1008
      }
      this.subscription = subscription
      return undefined
    } catch {
      return 1008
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
