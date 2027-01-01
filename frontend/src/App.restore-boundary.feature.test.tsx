import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
import { sessionList, sessionRow } from '#/test/agent-sessions'
import { act, render as renderPage, screen, waitFor, within } from '@testing-library/react'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureHistory, fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import App from './App'
import {
  projectRecords,
  validate,
  type BatchAttentionDto,
  type BatchMatchDto,
  type CaptureSnapshotDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { continuationFor, healthReply, liveReady } from '@invimport/contracts/testing'
import { agentSettings } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'
import { freshReads } from './queries/fresh-reads'
import { snapshots } from './queries/snapshots'
import {
  captureFrom,
  events,
  timeOf,
  type CaptureOrigin,
  type CaptureStep,
} from './test/capture-history'
import { deferred } from './test/deferred'
import { fakeIntake, raw, type FakeRequest } from './test/fake-intake'
import {
  appServer,
  batchId,
  bootstrapFor,
  fakeSockets,
  fakeTime,
  FakeSocket,
  fixture,
  lotId,
  partId,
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

const historyC = '70000000-0000-4000-8000-0000000000cc'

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

/** The page probes health, as it does when the tab regains focus. */
function refocus() {
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

/** The shared batch as a stream read `ahead` events past its own cursor. */
function headAt(ahead: bigint) {
  return {
    id: batchId,
    cursor: {
      ...fixture.cursor,
      sequence: String(BigInt(fixture.cursor.sequence) + ahead),
    },
  }
}

/** The server restores its database to `history`, where the batch has `title`. */
function restore(server: AppServer, history: string, title: string) {
  server.batch = retitled(fixture, title)
  server.setPhase('online', { history })
}

/** The bootstrap the server sends under the request's history. */
function bootstrapOf(server: AppServer, request: FakeRequest) {
  return bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf })
}

const storedSnapshots = () => Object.keys(sessionStorage).filter((key) => key.includes('snapshot'))

test('a head moving backwards drops stored snapshots at once, before any reload could show them', async () => {
  const user = fakeTime()
  const { view, title } = await batchWithSockets()
  try {
    await waitFor(() => expect(Object.keys(sessionStorage).length).toBeGreaterThan(0))
    await user.clear(title)
    await user.type(title, 'UNSAVED over a regression')
    const socket = FakeSocket.opened.at(-1)!

    socket.receive(liveReady([headAt(5n)], { history_id: fixtureHistory }))
    socket.receive(liveReady([headAt(4n)], { history_id: fixtureHistory }))
    // Unsaved input holds the page, but the snapshots are already gone.
    expect(await screen.findByText(/database was restored/)).toBeVisible()
    expect(storedSnapshots()).toEqual([])
    await pastDebounce()
    expect(storedSnapshots()).toEqual([])
    expect(title).toHaveValue('UNSAVED over a regression')
  } finally {
    view.unmount()
  }
})

test('late health and bootstrap responses from the earlier history start no second boundary after adoption', async () => {
  fakeTime()
  const { server, view } = await batchWithSockets()
  try {
    const heldHealth = deferred<void>()
    const heldBootstrap = deferred<void>()
    let holdNextHealth = true
    let holdNextBootstrap = true
    server.on('GET /api/v1/health', async (request) => {
      if (request.history === fixtureHistory && holdNextHealth) {
        holdNextHealth = false
        await heldHealth.promise
      }
      return {}
    })
    server.on('GET /api/v1/bootstrap', async (request) => {
      if (request.history === fixtureHistory && holdNextBootstrap) {
        holdNextBootstrap = false
        await heldBootstrap.promise
      }
      return bootstrapOf(server, request)
    })

    // Start both a health probe and a bootstrap refetch under history A, then hold them.
    FakeSocket.opened.at(-1)!.drop(1006)
    refocus()
    await waitFor(() => expect(holdNextHealth).toBe(false))
    await waitFor(() => expect(holdNextBootstrap).toBe(false))

    // Restore to B and adopt B via ordinary reads.
    restore(server, restoredHistory, 'Restored title')
    expect(await screen.findByDisplayValue('Restored title')).toBe(
      screen.getByLabelText('Batch title'),
    )

    // Release the held history-A health and bootstrap responses after B is already adopted.
    await act(async () => {
      heldHealth.resolve()
      heldBootstrap.resolve()
    })
    await pastDebounce()
    expect(screen.queryByText(/database was restored/)).toBeNull()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(screen.getByLabelText('Batch title')).toHaveValue('Restored title')
  } finally {
    view.unmount()
  }
})

test('an open dirty tab rolled back to a legacy configured server keeps its workspace without remounting', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across legacy rollback')
    const writesBeforeRollback = writesSent().length
    server.legacy = true
    server.identity.target_context_id = '60000000-0000-4000-8000-0000000000cc'

    // Trigger a bootstrap refetch while dirty input is on screen.
    FakeSocket.opened.at(-1)!.drop(1006)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED across legacy rollback')
    expect(writesSent()).toHaveLength(writesBeforeRollback)
  } finally {
    view.unmount()
  }
})

test('an invalid history_id in bootstrap latches update-required before decoding fails', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer()
  // The contract refuses a history that is not a UUID, so only a raw reply can carry one.
  server.on('GET /api/v1/bootstrap', (request) =>
    raw(
      new Response(JSON.stringify({ ...bootstrapOf(server, request), history_id: 'not-a-uuid' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  )
  const view = render(<App />)
  try {
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    expect(writesSent()).toEqual([])
  } finally {
    view.unmount()
  }
})

test('a second replacement observed during a dirty handoff invalidates the first prepared bootstrap', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across B then C')
    const holdCBootstrap = deferred<void>()
    let holdNextCBootstrap = false
    server.on('GET /api/v1/bootstrap', async (request) => {
      if (request.history === historyC && holdNextCBootstrap) {
        holdNextCBootstrap = false
        await holdCBootstrap.promise
      }
      return bootstrapOf(server, request)
    })
    restore(server, restoredHistory, 'Restored title')

    // Announce B and wait until B's bootstrap enables the Discard button.
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())

    // Now the server restores again to C; a health probe reports C while C's bootstrap is held.
    holdNextCBootstrap = true
    restore(server, historyC, 'History C title')
    refocus()
    await waitFor(() => expect(load).toBeDisabled())

    // Once C's bootstrap lands, Discard re-enables and adopts C rather than stale B.
    holdCBootstrap.resolve()
    await waitFor(() => expect(load).toBeEnabled())
    await user.click(load)
    expect(await screen.findByDisplayValue('History C title')).toBe(
      screen.getByLabelText('Batch title'),
    )
  } finally {
    view.unmount()
  }
})

test('a same-ID head regression cancels a queued throttled snapshot write and leaves no snapshot on cold reload', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  await waitFor(() => expect(storedSnapshots().length).toBeGreaterThan(0))
  // Queue a throttled snapshot write inside the 1 s write interval.
  snapshots.write('batch', { ...fixtureScope, historyId: fixtureHistory }, batchId, fixture)
  await user.clear(title)
  await user.type(title, 'UNSAVED over a regression')

  const socket = FakeSocket.opened.at(-1)!
  socket.receive(liveReady([headAt(5n)], { history_id: fixtureHistory }))
  socket.receive(liveReady([headAt(4n)], { history_id: fixtureHistory }))
  expect(await screen.findByText(/database was restored/)).toBeVisible()
  expect(storedSnapshots()).toEqual([])

  // Even after the throttle window expires, the cancelled write does not land in storage.
  await pastDebounce()
  expect(storedSnapshots()).toEqual([])
  view.unmount()

  // Cold reload with the batch GET held: no stale snapshot from before the regression appears.
  const heldBatch = deferred<void>()
  server.on('GET /api/v1/batches/{id}', async () => {
    await heldBatch.promise
    return server.batch
  })
  const reloaded = render(<App />)
  try {
    // The route's own fallback replaces the first one, so re-query the current element.
    await waitFor(() => expect(screen.getByText('Loading')).toBeInTheDocument())
    expect(screen.queryByDisplayValue('Separate packets')).toBeNull()
  } finally {
    heldBatch.resolve()
    reloaded.unmount()
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
})

test('a hard reload shows nothing restored until bootstrap, then the open tab fenced until Capture’s read lands', async () => {
  // What the tab stored: the batch built, then its lot matched and its Research session made and
  // claimed, one event each. With no photo the batch has no Examine lead (`selectExamineCandidates`
  // in `processing/attempts/attempt-state.repository.ts`), and the lot has no identifier, so Check
  // again asks about it (`checkMatches` in `processing/match/match.service.ts`, `nextStep` in
  // `processing/match/outcome.ts`). Answering new Part queues Research and Images (`applyAnswers` in
  // `processing/match/answers.service.ts`). Research gets a session (`claimGroup` in
  // `processing/lot-claim.service.ts`), whose turn takes the account's one slot (`runSessionTurn` in
  // `agents/session/session-runner.service.ts`), so Images waits (`groupPace`).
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
    ...events('check', 'asked', 'new_part', 'group_claim', 'claim'),
  ]
  const restored = captureFrom(origin, storedHistory)
  // The live batch, renamed while the tab was closed.
  const live = captureFrom(origin, [...storedHistory, { kind: 'batch', title: fixture.title }])
  const jobId = 'c0000000-0000-4000-8000-00000000000c'
  const attemptId = 'd0000000-0000-4000-8000-00000000000d'
  const processing: ProcessingSnapshotDto = {
    batch_id: batchId,
    capture_revision: restored.revision,
    // The synthetic profile with its channel secret set (`configuredRunnerStatus` in
    // `processing/read.service.ts`).
    runner_status: 'fixture_only',
    cursor: restored.cursor,
    jobs: [
      {
        id: jobId,
        subject_id: lotId,
        stage: 'research',
        // Inserted at 1 (`processingJobs` in `processing/schema.ts`), +1 when its session is made
        // (`updateJobClaimed` in `processing/jobs/lot-jobs.repository.ts`), +1 when claimed
        // (`transitionAttempt` in `processing/state.service.ts`).
        revision: '3',
        state: 'running',
        // A running job can be cancelled (`canCancelProcessingAttempt` in
        // `processing/state.service.ts`).
        can_cancel: true,
        attempt_id: attemptId,
        input_sha256: 'a'.repeat(64),
        attempt_number: '1',
        qualification: 'fixture_only',
        // What the batch's read adds for a session (`processingSnapshot` in
        // `processing/read.service.ts`): its turn is in flight, no earlier session took the job
        // (`earlierSessions`), and only a stopped session can start fresh (`startFreshEligibility`
        // in `processing/start-fresh-eligibility.service.ts`).
        session_state: 'running',
        continuation: continuationFor({
          session_state: 'running',
          attempt_state: 'running',
          current: true,
        }),
        earlier_sessions: 0,
        start_fresh: { allowed: false, reason: 'session_not_replaceable' },
        proposals: [],
        questions: [],
      },
      {
        id: 'c0000000-0000-4000-8000-00000000000e',
        subject_id: lotId,
        stage: 'images',
        revision: '1',
        state: 'unclaimed',
        can_cancel: true,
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
  const bootstrapReply = bootstrapFor(fixtureHistory, { ...identity, csrf_token: 'a'.repeat(64) })
  // A configured server probes its target (`registerHeader` in `header/routes.ts`,
  // `connectionStatus` in `header/connection.ts`); only a format-2 read keeps `root_responded`
  // (`formatObservation` in `header/routes.ts`). The URL and version are free values.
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
  // The operator projection (`operatorReview` in `operator-review/projection.service.ts`): the
  // unchosen Part is the lot's one blocking issue (`materialize` in `review/model.ts`), its note
  // spares it the evidence warning (`hasSupportingEvidence` in `review/model.ts`), and nothing has
  // been reviewed or approved.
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
  // The lot as Match has it after the answer (`lotOf` in `processing/match/read.service.ts`). The
  // answered question is left out: the records don't read it.
  const match: BatchMatchDto = {
    batch_id: batchId,
    capture_revision: live.revision,
    lots: [
      {
        lot_id: lotId,
        identity: { kind: 'operator', revision: '1' },
        identity_revision: '1',
        state: 'decided',
        generation: '1',
        settled_generation: '1',
        keys: [],
        searchable: false,
        verdict: 'none',
        candidates: [],
        outcome: {
          schema_version: 'bench-intake-match-outcome/1',
          lot_id: lotId,
          // Opening the question took revision 1 (`openMatchQuestion` in
          // `processing/match/settle.service.ts`).
          revision: '2',
          basis: { kind: 'decision', decision: 'new_part' },
          research: { stage: 'research', mode: 'full' },
          images: { stage: 'images', mode: 'full' },
        },
        waits: [],
        searched_at: timeOf(origin, storedHistory, 'asked'),
        decided_at: timeOf(origin, storedHistory, 'new_part'),
      },
    ],
    questions: [],
  }
  validate('BatchMatch', match)
  // With media off, the records are those `projectRecords` makes (`recordsReader` in
  // `records/reader.service.ts`).
  const { records } = projectRecords({
    settings: DEFAULT_DECISION_SETTINGS,
    capture: live,
    processing: liveProcessing,
    match,
    lotGroups: null,
  })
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
    images: { ...idleStep, jobs: 1, queued: 1 },
  }
  // Match has settled the lot, so it asks, searches and holds nothing (`matchWork` in
  // `processing/match/work.service.ts`).
  const noMatch = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
  const match_work = {
    examine: noMatch,
    research: noMatch,
    open_questions: 0,
    held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
  }
  // Counted as `projectAttention` in `attention/projection.ts` counts them; the decision item is
  // `decisionItems`.
  const attention: BatchAttentionDto = {
    batch_id: batchId,
    revision: live.revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 1,
      lots: 1,
      paused: false,
      steps,
      match: { questions: 0, searching: 0 },
      match_work,
    },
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
  // The header lists the job as active work (`processingHeaderWork` in
  // `header/processing.service.ts`, `processingActivity` and `activityJob` in
  // `processing/read.service.ts`). A rename keeps the session's input current (`inputCurrency` in
  // `processing/jobs/job-state.service.ts`); the batch's steps count it and the waiting
  // Images job, which has no attempt to list (`countStageWork` in `processing/steps.ts`).
  const [job] = processing.jobs
  const queuedAt = timeOf(origin, storedHistory, 'group_claim')
  const claimedAt = timeOf(origin, storedHistory, 'claim')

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
        blocked_code: null,
        steps: [{ stage: job.stage, state: job.state }],
        steps_complete: false,
      },
    ],
    // The session holds a slot from its claim (`claimSessionSlot` in
    // `agents/session/slots.service.ts`). The synthetic profile seals no agent selection
    // (`sessionLotInputManifest` in `processing/session-input.ts`), and its provider has not
    // started or posted a status yet (`activeHeaderSessions` in `header/active-sessions.service.ts`).
    active_sessions: [
      {
        attempt_id: job.attempt_id,
        batch_id: batchId,
        job_id: job.id,
        stage: job.stage,
        state: job.state,
        selection: null,
        actual_model: null,
        progress: 'queued',
        occupies_lane: true,
        session_state: job.session_state,
        latest_status: null,
        current: true,
      },
    ],
    batch_steps: [{ batch_id: batchId, paused: false, lots: 1, steps, match_work }],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
  })

  // The session has recorded no action yet (`readBatchActivity` in
  // `agents/tools/activity.service.ts`).
  const activityReply = { entries: [], stream_cursor: fixture.cursor }
  // The batch's own session list, as the Processing page asks for it: its one session, working in
  // a slot since its claim (`listAgentSessions` and `sessionRow` in
  // `agents/session/sessions.service.ts`, `selectSessionCounts` in
  // `agents/session/session-list.repository.ts`). The synthetic profile runs as the fixture, with
  // no web access (`runsOn` and `sealedWeb` in `agents/tools/history.service.ts`).
  const sessionsReply = sessionList({
    sessions: [
      sessionRow({
        attempt_id: job.attempt_id,
        batch_id: batchId,
        job_id: job.id,
        subject_id: lotId,
        stage: job.stage,
        state: job.state,
        latest_on_job: true,
        attempt_number: 1,
        selection: null,
        settings_revision: null,
        queued_at: queuedAt,
        started_at: null,
        finished_at: null,
        state_since: claimedAt,
        native_session_id: null,
        actual_model: null,
        progress: 'queued',
        occupies_lane: true,
        session_state: job.session_state,
        continuation: job.continuation,
        latest_status: null,
        archived: false,
        runs_on: 'fixture',
        web: null,
        start_fresh: job.start_fresh,
        earlier_attempts: [],
        earlier_attempt_count: 0,
        // Every lot session is a group, here of one (`readSessionLots` in
        // `agents/session/session-lots.service.ts`).
        lots: [
          {
            job_id: job.id,
            lot_id: lotId,
            state: job.state,
            membership: 'active',
            held: false,
            continuation: job.continuation,
          },
        ],
      }),
    ],
    filter: 'all',
    counts: { needs_attention: 0, working: 1, waiting: 0, queued: 0, done_today: 0, all: 1 },
    totals: { slots_in_use: 1, queued: 0, waiting: 0 },
    batches: [
      { batch_id: batchId, archived: false, sessions: 1, matching: 1, first_started_at: claimedAt },
    ],
    paused_batch_ids: [],
    next_before: null,
  })
  // Saved with one session at a time and both providers off, so each provider has its built-in list
  // (`providerCatalog` in `agents/model-catalog/api.service.ts`).
  const settingsReply = agentSettings('1', null, { session_concurrency: 1 })
  const modelsReply = builtinModelCatalog(settingsReply)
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
  // Live updates open a socket once bootstrap gives a CSRF token (`LiveUpdates` in
  // `components/operations/LiveUpdates.tsx`).
  fakeSockets()
  // Only these routes answer: any other request this page made would fail the fake's check.
  const intake = fakeIntake({ history: fixtureHistory })
  vi.stubGlobal('fetch', intake.fetch)
  const routes: Record<string, (request: FakeRequest) => unknown> = {
    'GET /api/v1/connection-status': ({ headers }) => {
      if (headers.get('x-intake-health-format') === '2') {
        return connectionReply
      }
      const { root_responded: _dropped, ...target } = connectionReply.target
      return { ...connectionReply, target }
    },
    'GET /api/v1/header-work': headerWork,
    'GET /api/v1/batches/{id}/attention': () => attention,
    'GET /api/v1/batches/{id}/operator-review': () => operatorReview,
    'GET /api/v1/batches/{id}/processing/activity': () => activityReply,
    'GET /api/v1/agent-sessions': ({ query }) => {
      // Only the page's own read is modelled: this batch, unfiltered, newest page, with the day
      // bounds that make the server count Done today (`countSessions` in
      // `agents/session/sessions.service.ts`).
      const own =
        query.get('filter') === 'all' &&
        query.get('batch_id') === batchId &&
        query.has('day_start') &&
        query.has('day_end') &&
        !query.has('before') &&
        !query.has('include_display')
      if (!own) {
        throw new Error(`unexpected session list read: ${query.toString()}`)
      }
      return sessionsReply
    },
    'GET /api/v1/agent-settings': () => settingsReply,
    'GET /api/v1/agents/models': () => modelsReply,
    // `projectReadiness` (intake-server `agents/agent-readiness.service.ts`) for `settingsReply`,
    // which has both providers off.
    'GET /api/v1/agents/readiness': () => ({
      state: 'no_provider_can_run',
      reasons: { claude: 'off', codex: 'off' },
    }),
  }

  // A read of any other batch is a request this page should not make; the fake fails the test.
  const forThisBatch = (request: FakeRequest) => {
    if (request.params.id !== undefined && request.params.id !== batchId) {
      throw new Error(`unexpected request: ${request.method} ${request.path}`)
    }
  }

  for (const [route, reply] of Object.entries(routes)) {
    intake.on(route, (request) => {
      forThisBatch(request)
      return reply(request) as never
    })
  }
  // Each request gets its own reply once released.
  intake
    .on('GET /api/v1/health', () => healthReply())
    .on('GET /api/v1/bootstrap', async () => {
      bootstrapRequested = true
      await bootstrap.promise
      return bootstrapReply
    })
    .on('GET /api/v1/batches/{id}', async (request) => {
      forThisBatch(request)
      batchRequested = true
      await batchRead.promise
      return live
    })
    .on('GET /api/v1/batches/{id}/processing', async (request) => {
      forThisBatch(request)
      processingRequested = true
      await processingRead.promise
      return liveProcessing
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
  await waitFor(() => expect(batchRequested).toBe(true))
  expect(await screen.findByRole('heading', { name: restored.title })).toBeInTheDocument()
  const fence = document.querySelector('[data-display-only]')
  expect(fence).toHaveAttribute('inert')
  // The saved Research job itself, which only the restored Processing snapshot can draw.
  expect(within(fence as HTMLElement).getByText('Packet A · research')).toBeInTheDocument()
  expect(fence).toContainElement(
    screen.getByRole('button', { name: 'Queue new processing attempts', hidden: true }),
  )

  await act(async () => batchRead.resolve())
  expect(await screen.findByRole('heading', { name: live.title })).toBeInTheDocument()
  expect(document.querySelector('[data-display-only]')).toBeNull()
  // The live page, still waiting for Processing's own read before its commands open.
  // TODO(#570): the restored tab's own read can set this flag before the live page exists.
  await waitFor(() => expect(processingRequested).toBe(true))
  expect(screen.getByText('Packet A · research')).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Queue new processing attempts', hidden: true }),
  ).toHaveAttribute('aria-disabled', 'true')
  // Processing's read is still held: the test ends before it lands.
  intake.abandon()
})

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
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across superseded malformed bootstrap')
    const decodeInspection = deferred<unknown>()
    const inspectionStarted = deferred<void>()
    const decoded: unknown[] = []
    let malformedBody: unknown
    let interceptFirstBootstrap = true
    // The contract refuses a history that is not a UUID, and the race needs the reply's own
    // clones, so this one reply is raw.
    server.on('GET /api/v1/bootstrap', (request) => {
      if (!interceptFirstBootstrap) {
        return bootstrapOf(server, request)
      }
      interceptFirstBootstrap = false
      malformedBody = { ...bootstrapOf(server, request), history_id: 'not-a-uuid' }
      const response = new Response(JSON.stringify(malformedBody), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-intake-history': request.history! },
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
        } else if (cloneCalls === 2) {
          const read = copy.json.bind(copy)
          copy.json = async () => {
            const value: unknown = await read()
            decoded.push(value)
            return value
          }
        }
        return copy
      }
      return raw(response)
    })
    restore(server, restoredHistory, 'Restored title')

    // Start boundary B and wait until B enters await hasInvalidConfiguredHistory(rawOkResponse).
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))
    await inspectionStarted.promise
    // The malformed body reached the client's own decoder.
    await waitFor(() => expect(decoded).toEqual([malformedBody]))

    // While B's malformed-body inspection is awaiting, advance generation to C via health probe.
    restore(server, historyC, 'History C title')
    refocus()
    const load = await screen.findByRole('button', {
      name: 'Discard unsaved input and load the restored data',
    })
    await waitFor(() => expect(load).toBeEnabled())

    // Now B's delayed inspection resolves; because it is superseded it must not latch update_required.
    await act(async () => {
      decodeInspection.resolve(malformedBody)
    })
    await pastDebounce()
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(load).toBeEnabled()
  } finally {
    view.unmount()
  }
})

test('an open dirty tab rolled back to a legacy setup_required server latches update_required without remounting', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED across legacy setup rollback')
    const writesBeforeRollback = writesSent().length
    server.legacy = true
    server.on('GET /api/v1/bootstrap', (request) =>
      bootstrapFor(request.history, {
        ...server.identity,
        status: 'setup_required',
        csrf_token: null,
      }),
    )

    FakeSocket.opened.at(-1)!.drop(1006)
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastDebounce()
    expect(screen.getByLabelText('Batch title')).toBe(title)
    expect(title).toHaveValue('UNSAVED across legacy setup rollback')
    expect(writesSent()).toHaveLength(writesBeforeRollback)
  } finally {
    view.unmount()
  }
})

test('a health-probe boundary while the first bootstrap is pending starts a fresh bootstrap and drops the stale one without poisoning state', async () => {
  fakeTime()
  history.replaceState(null, '', `#${batchId}/batch`)
  const server = appServer()
  fakeSockets()
  let bootstrapCalls = 0
  const first = deferred<void>()
  const firstSawRequest = deferred<void>()
  const second = deferred<void>()
  const secondSawRequest = deferred<void>()
  server.on('GET /api/v1/bootstrap', async (request) => {
    bootstrapCalls += 1
    if (bootstrapCalls === 1) {
      firstSawRequest.resolve()
      await first.promise
    } else {
      secondSawRequest.resolve()
      await second.promise
    }
    return bootstrapOf(server, request)
  })

  const healthProbes = () =>
    server.intake.requests.filter((request) => request.path === '/api/v1/health').length

  const view = render(<App />)
  try {
    await firstSawRequest.promise
    // Observe the initial history via focus probe, then cross a boundary while the first bootstrap is still pending.
    const probesBefore = healthProbes()
    refocus()
    await waitFor(() => expect(healthProbes()).toBeGreaterThan(probesBefore))

    // The database is restored to B with the same batch.
    server.setPhase('online', { history: restoredHistory })
    refocus()
    await secondSawRequest.promise

    // Release the stale initial bootstrap first: it must not commit or poison cache/writeGate.
    first.resolve()
    await act(async () => vi.advanceTimersByTimeAsync(20))
    second.resolve()

    const title = await screen.findByLabelText('Batch title')
    expect(title).toHaveValue(fixture.title)
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
    expect(bootstrapCalls).toBe(2)
  } finally {
    first.resolve()
    second.resolve()
    view.unmount()
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
})

test('repeated unmarked fallback reads while legacy bootstrap is in flight coalesce instead of restarting bootstrap', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  const legacyBootstrapGate = deferred<void>()
  try {
    await user.clear(title)
    await user.type(title, 'Unsaved during repeated rollback polls')

    let legacyBootstrapStarts = 0
    let abortedBootstrapCount = 0
    server.legacy = true
    server.on('GET /api/v1/bootstrap', async (request) => {
      legacyBootstrapStarts += 1
      await legacyBootstrapGate.promise
      return bootstrapOf(server, request)
    })
    // Watches the page's own abort signal on each bootstrap it sends; the fake answers.
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (new URL(url, location.href).pathname === '/api/v1/bootstrap') {
        init?.signal?.addEventListener('abort', () => {
          abortedBootstrapCount += 1
        })
      }
      return server.intake.fetch(input, init)
    })

    // Socket closes -> unmarked fallback reads and repeated focus/online probes fire while bootstrap is held.
    FakeSocket.opened.at(-1)!.drop(1006)
    await waitFor(() => expect(legacyBootstrapStarts).toBe(1))

    act(() => {
      window.dispatchEvent(new Event('focus'))
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('focus'))
    })
    await act(async () => vi.advanceTimersByTimeAsync(60))

    expect(legacyBootstrapStarts).toBe(1)
    expect(abortedBootstrapCount).toBe(0)

    legacyBootstrapGate.resolve()
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    expect(title).toHaveValue('Unsaved during repeated rollback polls')
  } finally {
    legacyBootstrapGate.resolve()
    view.unmount()
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
})

test('a superseded health probe from history A after a boundary to B is dropped and re-probed', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()
  const heldHealth = deferred<void>()
  try {
    await user.clear(title)
    await user.type(title, 'Keep draft while stale health probe drops')

    let healthCalls = 0
    const sawStaleHealth = deferred<void>()
    server.on('GET /api/v1/health', async () => {
      healthCalls += 1
      if (healthCalls === 1) {
        sawStaleHealth.resolve()
        await heldHealth.promise
      }
      return {}
    })

    refocus()
    await sawStaleHealth.promise

    // Boundary to restoredHistory happens before the held health probe returns.
    server.setPhase('online', { history: restoredHistory })
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))
    expect(await screen.findByText(/database was restored/)).toBeVisible()

    // Release the superseded health reply: IntakeConnection drops its stale outcome and re-probes.
    heldHealth.resolve()
    await waitFor(() => expect(healthCalls).toBeGreaterThanOrEqual(2))
    expect(title).toHaveValue('Keep draft while stale health probe drops')
  } finally {
    heldHealth.resolve()
    view.unmount()
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
})

test('a health response whose body finishes decoding after a boundary is still dropped and re-probed', async () => {
  const user = fakeTime()
  const { server, view, title } = await batchWithSockets()

  let finishHealthBody = () => undefined

  try {
    await user.clear(title)
    await user.type(title, 'Keep draft while stale health body drops')

    let healthCalls = 0
    const sawHealthHeaders = deferred<void>()
    // A body still streaming is not one a checked reply can send, so the first probe is raw.
    server.on('GET /api/v1/health', (request) => {
      healthCalls += 1
      if (healthCalls > 1) {
        return {}
      }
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
      sawHealthHeaders.resolve()
      return raw(
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json', 'x-intake-history': request.history! },
        }),
      )
    })

    refocus()
    await sawHealthHeaders.promise

    // Headers already arrived with fixtureHistory; boundary lands while body decode is still pending.
    server.setPhase('online', { history: restoredHistory })
    FakeSocket.opened.at(-1)!.receive(liveReady([fixture], { history_id: restoredHistory }))
    expect(await screen.findByText(/database was restored/)).toBeVisible()

    finishHealthBody()
    await waitFor(() => expect(healthCalls).toBeGreaterThanOrEqual(2))
    expect(title).toHaveValue('Keep draft while stale health body drops')
  } finally {
    finishHealthBody()
    view.unmount()
  }
})
