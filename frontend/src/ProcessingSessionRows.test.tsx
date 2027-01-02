import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IntakeRequestError } from '@invimport/contracts/client'
import { expect, test, vi } from 'vitest'
import {
  validate,
  type AgentSessionListDto,
  type AgentSessionQueryDto,
  type CaptureSnapshotDto,
  type ProcessingJobDto,
  type ProcessingSnapshotDto,
  type SessionHistoryDto,
  type StartFreshEligibilityDto,
} from '@invimport/contracts'
import { ProcessingWorkspace } from './components/processing/ProcessingWorkspace'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import type { QueryClient } from '@tanstack/react-query'
import { freshReads } from '#/queries/fresh-reads'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey, type ServerScope } from './queries/scope'
import type { ProcessingClient, ProcessingView } from './processing/types'
import { ApiClientsProvider, RetainedPollIntervalContext } from './context'
import { agentSettings } from '#/test/agent-settings'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import { H, attemptHeader, history } from '#/test/session-history'
import { invalidateStartFreshReads } from './processing/start-fresh'
import { deferred } from '#/test/deferred'
import {
  continuationFor,
  nextProcessing,
  EMPTY_CAPTURE,
  OPERATOR_LOT,
} from '@invimport/contracts/testing'

const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'a6000000-0000-4000-8000-000000000006',
  targetId: 'a7000000-0000-4000-8000-000000000007',
  targetContextId: 'a8000000-0000-4000-8000-000000000008',
}

const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: H.batch,
  source_id: 'a9000000-0000-4000-8000-000000000009',
  title: 'Heyyy',
  revision: '8',
  archived: false,
  updated_at: '2026-11-02T00:00:00Z',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  defaults: { location: { mode: 'clear' } },
  parts: [],
  notes: [],
  observations: [],
  lots: [
    {
      ...OPERATOR_LOT,
      id: H.lot,
      label: 'GE S2CN1 diodes',
      revision: '3',
      contribution_key: 'aa000000-0000-4000-8000-000000000001',
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
  // The batch's eight revisions and the job's nine (`failedJob`) each published an event on this
  // stream (`processing_changed` shares it).
  cursor: { stream_id: 'ab000000-0000-4000-8000-000000000002', sequence: '17' },
}

/**
 * A Research session on its third attempt that failed. The job was created at revision 1; each
 * attempt's running and failed states (`processing/state.service.ts`) and each replacement
 * (`session-replacement.service.ts`) raised it once.
 */
function failedJob(start_fresh: StartFreshEligibilityDto = { allowed: true }): ProcessingJobDto {
  return {
    id: H.job,
    subject_id: H.lot,
    stage: 'research',
    revision: '9',
    state: 'failed',
    attempt_id: H.attempt,
    input_sha256: 'a'.repeat(64),
    attempt_number: '3',
    qualification: 'native_unverified',
    // A failed attempt cannot be cancelled (`canCancelProcessingAttempt`, `processing/state.service.ts`).
    can_cancel: false,
    session_state: 'failed',
    chat_eligible: true,
    // The same facts give the history its continuation (`readContinuations`).
    continuation: continuationFor({
      session_state: 'failed',
      attempt_state: 'failed',
      current: true,
    }),
    earlier_sessions: 2,
    start_fresh,
    proposals: [],
    questions: [],
  }
}

function snapshotWith(job: ProcessingJobDto, captureRevision = '8'): ProcessingSnapshotDto {
  const read: ProcessingSnapshotDto = {
    batch_id: H.batch,
    capture_revision: captureRevision,
    runner_status: 'native_unverified',
    archived: false,
    cursor: batch.cursor,
    jobs: [job],
  }
  validate('ProcessingSnapshot', read)
  return read
}

const refused = {
  id: H.failure,
  category: 'configuration' as const,
  summary: 'The native session configuration was not accepted.',
  recovery: 'Check the supported CLI version.',
  details_available: false,
  failed_at: '2026-11-06T01:10:00.000Z',
  cause: { code: 'agent_admission_unavailable' as const, provider: 'claude' as const },
}

/**
 * The job's history metadata: attempts 1 and 2 failed before the current one. Start fresh
 * supersedes only live attempts (`processing/supersede.service.ts`), so failed ones stay failed. Each
 * failed at admission, before the provider started, so none recorded a model or its event.
 */
function threeAttempts() {
  return history([], {
    attempts: [
      attemptHeader({
        id: H.attempt,
        number: 3,
        state: 'failed',
        session_state: 'failed',
        actual_model: null,
      }),
      attemptHeader({
        id: H.attempt2,
        number: 2,
        state: 'failed',
        session_state: 'failed',
        ended: { at: '2026-11-24T02:29:00.000Z', source: 'transition' },
        failure: refused,
        actual_model: null,
      }),
      attemptHeader({
        id: 'ac000000-0000-4000-8000-00000000000c',
        number: 1,
        state: 'failed',
        session_state: 'failed',
        ended: { at: '2026-11-24T01:28:00.000Z', source: 'transition' },
        failure: refused,
        actual_model: null,
      }),
    ],
  })
}

function clients(job: ProcessingJobDto, list = sessionList()) {
  const processing = {
    read: vi.fn().mockResolvedValue(snapshotWith(job)),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn(),
    history: vi.fn().mockResolvedValue(threeAttempts()),
    chat: vi.fn(),
    replaceSession: vi
      .fn()
      .mockResolvedValue({ batch_id: H.batch, job_ids: [H.job], attempt_ids: [H.attempt2] }),
  } satisfies ProcessingClient
  const agents = {
    sessions: vi.fn<(query?: AgentSessionQueryDto) => Promise<AgentSessionListDto>>(
      async () => list,
    ),
    settings: vi.fn(async () => agentSettings('1', null)),
  }
  return { processing, agents }
}

function mount(
  { processing, agents }: ReturnType<typeof clients>,
  view: ProcessingView,
  sessionId?: string,
  sessionPageJobId?: string,
  shown: typeof batch = batch,
  cache = createServerQueryClient(),
) {
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <ApiClientsProvider value={{ agents }}>
        <ProcessingWorkspace
          batch={shown}
          client={processing}
          view={view}
          sessionId={sessionId}
          sessionPageJobId={sessionPageJobId}
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
  return cache
}

test('the overview’s rows and start time come from the batch’s session list, with retries folded', async () => {
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
    earlier_attempt_count: 2,
    earlier_attempts: [2, 1].map((number) => ({
      attempt_id: S.attempt(number),
      job_id: H.job,
      occupies_slot: false,
      number,
      state: 'failed' as const,
      session_state: 'failed' as const,
      queued_at: '2026-11-24T01:00:00.000Z',
      ended_at: `2026-11-24T0${number}:28:00.000Z`,
      failure: refused,
    })),
  })
  const later = sessionRow({ attempt_id: S.attempt(9), batch_id: H.batch, job_id: S.job(9) })
  const first = sessionList({
    sessions: [row],
    next_before: 'bmV4dA',
    batches: [
      {
        batch_id: H.batch,
        archived: false,
        sessions: 2,
        matching: 2,
        // A resumed turn rewrites `started_at`; the server keeps the earliest start.
        first_started_at: '2026-11-24T00:05:00.000Z',
      },
    ],
  })
  const api = clients(failedJob(), first)
  api.agents.sessions.mockImplementation(async (query?: AgentSessionQueryDto) =>
    query?.before ? sessionList({ ...first, sessions: [later], next_before: null }) : first,
  )
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  expect(api.agents.sessions).toHaveBeenCalledWith(
    expect.objectContaining({ filter: 'all', batch_id: H.batch }),
  )
  await within(card).findByText('2 earlier attempts failed')
  // A failed row leads with its cause, with the advice behind help, beside its fold.
  const item = within(card)
    .getByRole('button', { name: /^Open session:/ })
    .closest('li')!
  expect(within(item).getAllByText("The Claude CLI refused this session's setup")[0]).toBeVisible()
  expect(within(item).getByRole('button', { name: 'What to do' })).toBeVisible()
  const started = screen.getByText(/^Started/).parentElement!
  expect(started.querySelector('time')).toHaveAttribute('datetime', '2026-11-24T00:05:00.000Z')

  fireEvent.click(within(card).getByRole('button', { name: 'Load more' }))
  await waitFor(() =>
    expect(within(card).getAllByRole('button', { name: /^Open session:/ })).toHaveLength(2),
  )
})

test('a step card on a direct visit folds its earlier attempts from the history metadata', async () => {
  // The job is on no loaded page of either list read.
  const api = clients(failedJob(), sessionList({ next_before: 'bW9yZQ' }))
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const fold = await within(outputs).findByText('2 earlier attempts')
  expect(api.processing.history).not.toHaveBeenCalled()
  fireEvent.click(fold)
  const details = fold.closest('details')!
  act(() => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
  })
  await waitFor(() => expect(api.processing.history).toHaveBeenCalledWith(H.batch, H.job))
  await within(details).findByText('2 earlier attempts failed')
  const attempts = within(details).getAllByRole('listitem')
  expect(attempts.map((item) => item.textContent)).toEqual([
    expect.stringContaining('Attempt 2'),
    expect.stringContaining('Attempt 1'),
  ])
  expect(attempts[0]).toHaveTextContent("The Claude CLI refused this session's setup")
})

test('a lot that joined a group anchored on a first attempt still folds its own earlier sessions', async () => {
  // The group numbers its attempts on its anchor lot, which is on its first.
  const api = clients(
    { ...failedJob(), attempt_number: '1', earlier_sessions: 2 },
    sessionList({ next_before: 'bW9yZQ' }),
  )
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  expect(await within(outputs).findByText('2 earlier attempts')).toBeVisible()
})

test('the drawer’s Start fresh is disabled with its reason while an earlier attempt holds a slot', async () => {
  const api = clients(failedJob({ allowed: false, reason: 'session_reap_pending' }))
  mount(api, 'research', H.job)

  const drawer = await screen.findByRole('dialog')
  const fresh = await within(drawer).findByRole('button', { name: 'Start a fresh session' })
  expect(fresh).toHaveAccessibleDescription(
    'An earlier attempt still holds its slot until its process is confirmed stopped.',
  )
  fireEvent.click(fresh)
  expect(api.processing.replaceSession).not.toHaveBeenCalled()
})

/** Presses Start a fresh session in the open drawer once the reads allow it. */
async function pressDrawerFresh() {
  const drawer = await screen.findByRole('dialog')
  const fresh = await within(drawer).findByRole('button', { name: 'Start a fresh session' })
  await waitFor(() => expect(fresh).toBeEnabled())
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(fresh)

  return drawer
}

const REFUSED_FRESH =
  'Start fresh was refused: No agent that is switched on is chosen for this step. Check Agent settings.'

test('a Start fresh refused from the drawer is said in the drawer alone, until the next attempt', async () => {
  const api = clients(failedJob())
  const refusal = new IntakeRequestError(409, 'agent_settings_required')
  api.processing.replaceSession.mockRejectedValueOnce(refusal)
  mount(api, 'research', H.job)
  const drawer = await pressDrawerFresh()

  expect(await within(drawer).findByRole('alert')).toHaveTextContent(REFUSED_FRESH)
  expect(screen.getAllByText(REFUSED_FRESH)).toHaveLength(1)

  const again = deferred<never>()
  api.processing.replaceSession.mockReturnValueOnce(again.promise)
  await pressDrawerFresh()
  await waitFor(() => expect(api.processing.replaceSession).toHaveBeenCalledTimes(2))
  expect(screen.queryByText(REFUSED_FRESH)).not.toBeInTheDocument()
  // A second refusal in the same words is a new alert, so it is announced again.
  await act(async () => again.reject(refusal))
  expect(await within(drawer).findByRole('alert')).toHaveTextContent(REFUSED_FRESH)

  // Closing the drawer ends it: the page doesn't repeat what was read there.
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText(REFUSED_FRESH)).not.toBeInTheDocument()
})

test('a refused Start fresh whose read then fails says both in the drawer', async () => {
  const api = clients(failedJob())
  api.processing.replaceSession.mockImplementationOnce(async () => {
    api.processing.read.mockRejectedValue(new Error('read failed'))
    throw new IntakeRequestError(409, 'agent_settings_required')
  })
  mount(api, 'research', H.job)
  const drawer = await pressDrawerFresh()
  await waitFor(() =>
    expect(within(drawer).getByRole('alert')).toHaveTextContent(
      `${REFUSED_FRESH} Current status is unavailable`,
    ),
  )
  expect(screen.getAllByText(/Start fresh was refused/)).toHaveLength(1)
})

test('a drawer refusal moves to the page when its session leaves the read and the drawer closes', async () => {
  const api = clients(failedJob())
  api.processing.replaceSession.mockImplementationOnce(async () => {
    // Another tab replaced the session, which is why this press is stale.
    api.processing.read.mockResolvedValue(
      snapshotWith({
        ...failedJob(),
        attempt_id: '30000000-0000-4000-8000-00000000000d',
        attempt_number: '4',
        revision: '11',
      }),
    )
    throw new IntakeRequestError(412, 'stale_attempt')
  })
  mount(api, 'research', H.job)
  await pressDrawerFresh()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Start fresh was refused: The session changed since this page read it.',
  )
})

test('a drawer refusal that lands after the drawer was closed is said on the page', async () => {
  const api = clients(failedJob())
  const out = deferred<never>()
  api.processing.replaceSession.mockReturnValueOnce(out.promise)
  mount(api, 'research', H.job)
  const drawer = await pressDrawerFresh()
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await act(async () => out.reject(new IntakeRequestError(409, 'agent_settings_required')))
  expect(await screen.findByRole('alert')).toHaveTextContent(REFUSED_FRESH)
})

test.each([
  ['closes chat once Processing says the batch is archived', false, true],
  ['opens chat once Processing says it was resumed', true, false],
])('the drawer %s, though Capture’s read lags', async (_what, capture, processing) => {
  const api = clients(failedJob())
  // An archived batch takes no message, so none of its jobs is eligible.
  const read = snapshotWith({ ...failedJob(), chat_eligible: !processing })
  // Archiving and resuming are Capture edits, so the read that saw it names a newer revision.
  const capture_revision = String(BigInt(batch.revision) + 1n)
  api.processing.read.mockResolvedValue({ ...read, capture_revision, archived: processing })
  mount(api, 'research', H.job, undefined, { ...batch, archived: capture })
  const drawer = await screen.findByRole('dialog')
  const box = await within(drawer).findByRole('textbox', { name: /^Message/ })
  fireEvent.change(box, { target: { value: 'Again' } })
  const send = within(drawer).getByRole('button', { name: 'Send' })
  await waitFor(() => expect(send.hasAttribute('disabled')).toBe(processing))
  const reason = within(drawer).queryByText('Resume the batch to send messages.')
  expect(reason !== null).toBe(processing)
  // The header still offers what the page's own batch allows, so the banner doesn't name Resume yet.
  expect(screen.queryByText(/archived elsewhere/) !== null).toBe(processing)
  expect(screen.queryByText(/read-only while this batch is archived/)).toBeNull()
})

test('the drawer closes Send while the Processing read has failed', async () => {
  const api = clients(failedJob())
  const cache = mount(api, 'research', H.job)
  const drawer = await screen.findByRole('dialog')
  const message = await within(drawer).findByLabelText(/^Message /)
  fireEvent.change(message, { target: { value: 'Check the reel' } })
  const send = within(drawer).getByRole('button', { name: 'Send' })
  await waitFor(() => expect(send).toBeEnabled())
  api.processing.read.mockRejectedValue(new Error('read failed'))
  await act(() => cache.invalidateQueries())
  await waitFor(() => expect(send).toBeDisabled())
  expect(message).toHaveValue('Check the reel')
  // Drafts outlive a mount, and one would hold the next test's drawer open.
  fireEvent.change(message, { target: { value: '' } })
})

test('a refusal that lands behind another session’s drawer is still said once that one closes', async () => {
  const images: ProcessingJobDto = {
    ...failedJob(),
    id: '30000000-0000-4000-8000-00000000000e',
    stage: 'images',
    attempt_id: '40000000-0000-4000-8000-00000000000e',
  }
  const shared = {
    batch_id: H.batch,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    chat_eligible: true,
  } as const
  const rows = [
    sessionRow({ ...shared, attempt_id: H.attempt, job_id: H.job, failure: refused }),
    sessionRow({
      ...shared,
      attempt_id: images.attempt_id!,
      job_id: images.id,
      stage: 'images',
      failure: { ...refused, id: S.job(9) },
    }),
  ]
  const api = clients(failedJob(), sessionList({ sessions: rows }))
  const read = { ...snapshotWith(failedJob()), jobs: [failedJob(), images] }
  validate('ProcessingSnapshot', read)
  api.processing.read.mockResolvedValue(read)
  const out = deferred<never>()
  api.processing.replaceSession.mockReturnValueOnce(out.promise)
  mount(api, 'overview')

  const close = () =>
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))

  fireEvent.click(await screen.findByRole('button', { name: /^Open session: Research/ }))
  await pressDrawerFresh()
  close()
  fireEvent.click(await screen.findByRole('button', { name: /^Open session: Images/ }))
  await act(async () => out.reject(new IntakeRequestError(409, 'agent_settings_required')))
  // It is not about the session this drawer shows.
  await waitFor(() => expect(screen.getAllByText(REFUSED_FRESH)).toHaveLength(1))
  expect(within(screen.getByRole('dialog')).queryByText(REFUSED_FRESH)).not.toBeInTheDocument()
  close()
  expect(screen.getByRole('alert')).toHaveTextContent(REFUSED_FRESH)
})

test('a stale Start fresh is refused with its reason and every read carrying eligibility is read again', async () => {
  const api = clients(failedJob())
  api.processing.replaceSession.mockRejectedValueOnce(
    new IntakeRequestError(409, 'agent_settings_required'),
  )
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const fresh = within(outputs).getByRole('button', { name: 'Start fresh' })
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  const reads = api.processing.read.mock.calls.length
  const lists = api.agents.sessions.mock.calls.length
  fireEvent.click(fresh)

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Start fresh was refused: No agent that is switched on is chosen for this step. Check Agent settings.',
  )
  await waitFor(() => expect(api.processing.read.mock.calls.length).toBeGreaterThan(reads))
  await waitFor(() => expect(api.agents.sessions.mock.calls.length).toBeGreaterThan(lists))
})

test('a step card offers Start fresh disabled with its reason for a retired lot', async () => {
  const api = clients(failedJob({ allowed: false, reason: 'subject_retired' }))
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const fresh = within(outputs).getByRole('button', { name: 'Start fresh' })
  expect(fresh).toHaveAccessibleDescription(
    'This lot was retired, so its session can’t start again.',
  )
})

test('Start fresh from the Agents page runs only on the session page, under its own Processing read', async () => {
  const api = clients(failedJob())
  const read = deferred<ProcessingSnapshotDto>()
  api.processing.read.mockReturnValueOnce(read.promise)
  mount(api, 'research', undefined, H.job)

  const fresh = await screen.findByRole('button', { name: 'Start a fresh session' })
  // Until this page's own read lands the command waits, whatever the Agents page showed.
  expect(fresh).toHaveAccessibleDescription('Updating…')
  fireEvent.click(fresh)
  expect(api.processing.replaceSession).not.toHaveBeenCalled()

  await act(async () => {
    read.resolve(snapshotWith(failedJob()))
    await read.promise
  })
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  expect(fresh).toBeEnabled()
  fireEvent.click(fresh)
  await waitFor(() =>
    expect(api.processing.replaceSession).toHaveBeenCalledWith(
      H.batch,
      H.job,
      { expected_capture_revision: '8', expected_revision: '9', attempt_id: H.attempt },
      expect.any(String),
    ),
  )
})

test.each([
  { place: 'a step card', view: 'research' as const, page: undefined, name: 'Start fresh' },
  {
    place: 'the session page',
    view: 'research' as const,
    page: H.job,
    name: 'Start a fresh session',
  },
])('a settings save in this tab refreshes $place’s Start fresh', async ({ view, page, name }) => {
  const api = clients(failedJob({ allowed: false, reason: 'agent_settings_required' }))
  const cache = mount(api, view, undefined, page)
  const fresh = await screen.findByRole('button', { name })
  await waitFor(() =>
    expect(fresh).toHaveAccessibleDescription(
      'No agent that is switched on is chosen for this step. Check Agent settings.',
    ),
  )

  // A provider is chosen and saved: the save re-reads what carries eligibility.
  api.processing.read.mockResolvedValue(snapshotWith(failedJob({ allowed: true })))
  api.processing.history.mockResolvedValue({
    ...threeAttempts(),
    session: { ...threeAttempts().session, start_fresh: { allowed: true } },
  })
  act(() => invalidateStartFreshReads(cache, scope))
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  expect(fresh).toBeEnabled()
})

test('a failed row in Processing’s session list offers Start fresh, its failure details and its lot', async () => {
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const api = clients(failedJob(), sessionList({ sessions: [row] }))
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', {
    name: 'Recover Research · GE S2CN1 diodes',
  })
  expect(
    within(recovery).getByRole('link', { name: 'Open lot in Review: GE S2CN1 diodes' }),
  ).toHaveAttribute('href', `#${H.batch}/review/lots/${H.lot}`)
  fireEvent.click(within(recovery).getByRole('button', { name: 'Failure details' }))
  expect(within(card).getByRole('region', { name: 'Session failure' })).toBeVisible()
  expect(api.processing.replaceSession).not.toHaveBeenCalled()

  const fresh = within(recovery).getByRole('button', { name: 'Start fresh' })
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(fresh)
  await waitFor(() => expect(api.processing.replaceSession).toHaveBeenCalledTimes(1))
})

test('a failed group’s row in Processing names the lot its Review link opens', async () => {
  const other = 'f7000000-0000-4000-8000-00000000000f'
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    lots: [
      { job_id: H.job, lot_id: H.lot, state: 'failed', membership: 'failed', held: false },
      { job_id: other, lot_id: other, state: 'failed', membership: 'failed', held: false },
    ],
  })
  mount(clients(failedJob(), sessionList({ sessions: [row] })), 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: 'Recover Research · 2 lots' })
  expect(
    within(recovery).getByRole('link', { name: 'Open lot in Review: GE S2CN1 diodes' }),
  ).toHaveAttribute('href', `#${H.batch}/review/lots/${H.lot}`)
})

test('Start fresh sends the capture revision of the read that gave the job’s revision', async () => {
  const api = clients(failedJob())
  // The batch prop still holds revision 8; this mount's Processing read is at 9.
  api.processing.read.mockResolvedValue(snapshotWith(failedJob(), '9'))
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const fresh = within(outputs).getByRole('button', { name: 'Start fresh' })
  await waitFor(() => expect(fresh).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(fresh)
  await waitFor(() =>
    expect(api.processing.replaceSession).toHaveBeenCalledWith(
      H.batch,
      H.job,
      expect.objectContaining({ expected_capture_revision: '9' }),
      expect.any(String),
    ),
  )
})

test('a stale Cancel is not reported as a refused Start fresh', async () => {
  const running: ProcessingJobDto = {
    ...failedJob(),
    state: 'running',
    session_state: 'running',
    chat_eligible: true,
    can_cancel: true,
  }
  const api = clients(running)
  api.processing.cancel = vi.fn().mockRejectedValue(new IntakeRequestError(412, 'stale_attempt'))
  mount(api, 'research')

  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const cancel = within(outputs).getByRole('button', { name: 'Cancel this attempt' })
  await waitFor(() => expect(cancel).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(cancel)
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('The session changed since this page read it')
  expect(alert).not.toHaveTextContent(/Start fresh/)
})

test('a row and the Processing read showing different attempts keep Start fresh waiting', async () => {
  // The list still shows attempt 2; this mount's read already holds attempt 3.
  const row = sessionRow({
    attempt_id: H.attempt2,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const api = clients(failedJob(), sessionList({ sessions: [row] }))
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  const fresh = within(recovery).getByRole('button', { name: 'Start fresh' })
  expect(fresh).toHaveAccessibleDescription('Updating…')
  fireEvent.click(fresh)
  expect(api.processing.replaceSession).not.toHaveBeenCalled()
})

test('without the session list a failed row says where its cause is, and still offers recovery', async () => {
  const api = clients(failedJob())
  api.agents.sessions.mockRejectedValue(new Error('offline'))
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  expect(
    await within(card).findByText('Failed · its cause shows on the full session page'),
  ).toBeVisible()
  expect(within(card).queryByText('Failed · the cause wasn’t recorded')).not.toBeInTheDocument()
  expect(within(card).getByRole('link', { name: /^Open full session:/ })).toHaveAttribute(
    'href',
    `#${H.batch}/processing/research/sessions/${H.job}/${H.attempt}`,
  )
  const recovery = within(card).getByRole('group', { name: /^Recover/ })
  expect(within(recovery).getByRole('button', { name: 'Start fresh' })).toBeVisible()
})

test('a failed row stays offering Start fresh, unavailable, while the Processing read shows a later running attempt', async () => {
  const row = sessionRow({
    attempt_id: H.attempt2,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const running: ProcessingJobDto = {
    ...failedJob(),
    state: 'running',
    session_state: 'running',
    chat_eligible: true,
  }
  const api = clients(running, sessionList({ sessions: [row] }))
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  const fresh = within(recovery).getByRole('button', { name: 'Start fresh' })
  expect(fresh).toHaveAccessibleDescription('Updating…')
  fireEvent.click(fresh)
  expect(api.processing.replaceSession).not.toHaveBeenCalled()
})

test('open failure details keep their cause when the session list stops reading, and the card says it did', async () => {
  const row = sessionRow({
    attempt_id: H.attempt,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const api = clients(failedJob(), sessionList({ sessions: [row] }))
  const cache = mount(api, 'overview')
  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  fireEvent.click(within(recovery).getByRole('button', { name: 'Failure details' }))
  expect(within(card).getByRole('region', { name: 'Session failure' })).toBeVisible()

  api.agents.sessions.mockRejectedValue(new Error('offline'))
  await act(async () => {
    await cache.refetchQueries({ queryKey: ['intake'] }).catch(() => {})
  })
  expect(await within(card).findByText('Status unavailable')).toBeVisible()
  expect(within(card).getByRole('region', { name: 'Session failure' })).toBeVisible()
  expect(within(card).queryByText(/its cause shows on the full session page/)).toBeNull()
  expect(within(card).queryByText('Failed · the cause wasn’t recorded')).not.toBeInTheDocument()
})

test('an archived batch’s failed row gives the archive as the reason while the reads disagree', async () => {
  const row = sessionRow({
    attempt_id: H.attempt2,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const api = clients(failedJob(), sessionList({ sessions: [row] }))
  const read = snapshotWith({ ...failedJob(), chat_eligible: false })
  api.processing.read.mockResolvedValue({ ...read, archived: true })
  const cache = createServerQueryClient()
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <ApiClientsProvider value={{ agents: api.agents }}>
        <ProcessingWorkspace
          batch={{ ...batch, archived: true }}
          client={api.processing}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  expect(within(recovery).getByRole('button', { name: 'Start fresh' })).toHaveAccessibleDescription(
    'The batch is archived. Press Resume archived batch to start a fresh session.',
  )
})

test('a retired lot’s failed row gives the retirement as the reason while the reads disagree', async () => {
  const row = sessionRow({
    attempt_id: H.attempt2,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  const api = clients(
    failedJob({ allowed: false, reason: 'subject_retired' }),
    sessionList({ sessions: [row] }),
  )
  mount(api, 'overview')

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  expect(within(recovery).getByRole('button', { name: 'Start fresh' })).toHaveAccessibleDescription(
    'This lot was retired, so its session can’t start again.',
  )
})

test('a retired lot’s reason holds while the Processing read shows a running attempt or is still landing', async () => {
  const row = sessionRow({
    attempt_id: H.attempt2,
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
    failure: refused,
  })
  // A running attempt's eligibility names only that it isn't replaceable.
  const running: ProcessingJobDto = {
    ...failedJob({ allowed: false, reason: 'session_not_replaceable' }),
    state: 'running',
    session_state: 'running',
    chat_eligible: true,
  }
  const api = clients(running, sessionList({ sessions: [row] }))
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ApiClientsProvider value={{ agents: api.agents }}>
        <ProcessingWorkspace
          batch={batch}
          client={api.processing}
          view="overview"
          retiredLotIds={new Set([H.lot])}
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )

  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  expect(within(recovery).getByRole('button', { name: 'Start fresh' })).toHaveAccessibleDescription(
    'This lot was retired, so its session can’t start again.',
  )
})

/**
 * The Processing read after another tab's Start fresh and the worker's claim. Each commits one
 * event and raises the job's revision: the replacement queues the new attempt
 * (`processing/sessions/session-replacement.service.ts`), and the claim marks it running
 * (`agents/session/turn/turn-claim.service.ts`).
 * A running session cannot be replaced (`start-fresh-eligibility.service.ts`).
 */
function startedFresh(attemptId: string): ProcessingSnapshotDto {
  return nextProcessing(snapshotWith(failedJob()), { events: 2, jobs: { [H.job]: 2 } }, (read) => ({
    ...read,
    jobs: read.jobs.map((job) => ({
      ...job,
      attempt_id: attemptId,
      attempt_number: '4',
      earlier_sessions: 3,
      state: 'running' as const,
      session_state: 'running' as const,
      chat_eligible: true,
      can_cancel: true,
      start_fresh: { allowed: false, reason: 'session_not_replaceable' as const },
    })),
  }))
}

/**
 * The poll adopted the server's read after Start fresh: replacing the session raised the job's
 * revision and committed an event, so the stream head moved too.
 */
function expectAdopted(cache: QueryClient, replaced: ProcessingSnapshotDto) {
  const adopted = cache.getQueryData<ProcessingSnapshotDto>(
    serverQueryKey(scope, 'processing', H.batch),
  )
  expect(adopted).toEqual(replaced)
  expect(adopted!.jobs[0].revision).toBe('11')
  expect(adopted!.cursor.sequence).toBe('19')
}

test('an open earlier-attempts fold polls at the retained interval on a truncated channel, pauses while closed, and refreshes on reopen', async () => {
  vi.useFakeTimers()
  const cache = createServerQueryClient()
  try {
    const attempt4Id = 'ac000000-0000-4000-8000-00000000000d'
    const replacementSnapshot = startedFresh(attempt4Id)
    const fourAttempts = history([], {
      attempts: [
        // Claimed, before the provider reports a model (`onStarted` records it with an event).
        attemptHeader({
          id: attempt4Id,
          number: 4,
          state: 'running',
          session_state: 'running',
          actual_model: null,
        }),
        attemptHeader({
          id: H.attempt,
          number: 3,
          state: 'failed',
          session_state: 'failed',
          ended: { at: '2026-11-24T03:30:00.000Z', source: 'transition' },
          failure: refused,
          actual_model: null,
        }),
        attemptHeader({
          id: H.attempt2,
          number: 2,
          state: 'failed',
          session_state: 'failed',
          ended: { at: '2026-11-24T02:29:00.000Z', source: 'transition' },
          failure: refused,
          actual_model: null,
        }),
        attemptHeader({
          id: 'ac000000-0000-4000-8000-00000000000c',
          number: 1,
          state: 'failed',
          session_state: 'failed',
          ended: { at: '2026-11-24T01:28:00.000Z', source: 'transition' },
          failure: refused,
          actual_model: null,
        }),
      ],
      // The same eligibility Processing serves for the running attempt (`startedFresh`).
      startFresh: { allowed: false, reason: 'session_not_replaceable' },
    })
    const api = clients(failedJob(), sessionList({ next_before: 'bW9yZQ' }))
    render(
      <RetainedPollIntervalContext.Provider value={15_000}>
        <ServerStateProvider scope={scope} client={cache}>
          <ApiClientsProvider value={{ agents: api.agents }}>
            <ProcessingWorkspace
              batch={batch}
              client={api.processing}
              view="research"
              navigate={vi.fn()}
              onDirtyChange={vi.fn()}
              onSaved={vi.fn().mockResolvedValue(undefined)}
            />
          </ApiClientsProvider>
        </ServerStateProvider>
      </RetainedPollIntervalContext.Provider>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })

    const outputs = screen.getByRole('region', { name: 'Outputs' })
    const fold = within(outputs).getByText('2 earlier attempts')
    expect(api.processing.history).not.toHaveBeenCalled()
    const details = fold.closest('details')!
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(api.processing.history).toHaveBeenCalledTimes(1)
    expect(within(details).getByText('2 earlier attempts failed')).toBeInTheDocument()

    // Another tab runs Start fresh on this untracked older batch, advancing the job without live hints.
    // The history read is held, so for a moment Processing names attempt 4 and history doesn't.
    const heldHistory = deferred<SessionHistoryDto>()
    api.processing.read.mockResolvedValue(replacementSnapshot)
    api.processing.history.mockReturnValueOnce(heldHistory.promise)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    expect(api.processing.history).toHaveBeenCalledTimes(2)
    expect(within(details).getByText('3 earlier attempts')).toBeInTheDocument()
    expectAdopted(cache, replacementSnapshot)
    expect(within(details).getByRole('status')).toHaveTextContent('Loading earlier attempts…')
    expect(within(details).queryAllByRole('listitem')).toHaveLength(0)

    api.processing.history.mockResolvedValue(fourAttempts)
    await act(async () => {
      heldHistory.resolve(fourAttempts)
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(within(details).getByText('3 earlier attempts failed')).toBeInTheDocument()
    const attempts = within(details).getAllByRole('listitem')
    expect(attempts.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Attempt 3'),
      expect.stringContaining('Attempt 2'),
      expect.stringContaining('Attempt 1'),
    ])

    // Collapsing the fold pauses polling while closed.
    act(() => {
      details.open = false
      details.dispatchEvent(new Event('toggle'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })
    expect(api.processing.history).toHaveBeenCalledTimes(2)

    // Reopening refetches immediately and resumes retained polling while open.
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(api.processing.history).toHaveBeenCalledTimes(3)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(api.processing.history).toHaveBeenCalledTimes(4)
  } finally {
    vi.useRealTimers()
  }
})

test('an open earlier-attempts fold whose refresh fails retries on its own with routine polling off', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const attempt4Id = 'ac000000-0000-4000-8000-00000000000d'
    const replacementSnapshot = snapshotWith({
      ...failedJob(),
      attempt_id: attempt4Id,
      attempt_number: '4',
      earlier_sessions: 3,
      state: 'running',
      session_state: 'running',
      chat_eligible: true,
    })
    const api = clients(failedJob(), sessionList({ next_before: 'bW9yZQ' }))
    const cache = createServerQueryClient()
    // A healthy live channel: routine polling is off.
    render(
      <RetainedPollIntervalContext.Provider value={false}>
        <ServerStateProvider scope={scope} client={cache}>
          <ApiClientsProvider value={{ agents: api.agents }}>
            <ProcessingWorkspace
              batch={batch}
              client={api.processing}
              view="research"
              navigate={vi.fn()}
              onDirtyChange={vi.fn()}
              onSaved={vi.fn().mockResolvedValue(undefined)}
            />
          </ApiClientsProvider>
        </ServerStateProvider>
      </RetainedPollIntervalContext.Provider>,
    )
    const outputs = await screen.findByRole('region', { name: 'Outputs' })
    const details = (await within(outputs).findByText('2 earlier attempts')).closest('details')!
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    await within(details).findByText('2 earlier attempts failed')

    // A session transition refreshes Processing and the fold; the history read fails once.
    api.processing.read.mockResolvedValue(replacementSnapshot)
    api.processing.history.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      await cache.invalidateQueries({ queryKey: serverQueryKey(scope) })
    })
    expect(await within(details).findByRole('alert')).toHaveTextContent(
      'Earlier attempts couldn’t be loaded.',
    )

    // No further frame: the fold reads again on its own.
    api.processing.history.mockResolvedValue(
      history([], {
        attempts: [
          attemptHeader({ id: attempt4Id, number: 4, state: 'running', session_state: 'running' }),
          ...threeAttempts().session!.attempts,
        ],
      }),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(await within(details).findByText('3 earlier attempts failed')).toBeInTheDocument()
    expect(within(details).queryByRole('alert')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test('a closed earlier-attempts fold counts a new attempt from Processing, not cached history', async () => {
  vi.useFakeTimers()
  const cache = createServerQueryClient()
  try {
    const api = clients(failedJob(), sessionList({ next_before: 'bW9yZQ' }))
    render(
      <RetainedPollIntervalContext.Provider value={15_000}>
        <ServerStateProvider scope={scope} client={cache}>
          <ApiClientsProvider value={{ agents: api.agents }}>
            <ProcessingWorkspace
              batch={batch}
              client={api.processing}
              view="research"
              navigate={vi.fn()}
              onDirtyChange={vi.fn()}
              onSaved={vi.fn().mockResolvedValue(undefined)}
            />
          </ApiClientsProvider>
        </ServerStateProvider>
      </RetainedPollIntervalContext.Provider>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    const outputs = screen.getByRole('region', { name: 'Outputs' })
    const details = within(outputs).getByText('2 earlier attempts').closest('details')!
    act(() => {
      details.open = true
      details.dispatchEvent(new Event('toggle'))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(within(details).getByText('2 earlier attempts failed')).toBeInTheDocument()
    act(() => {
      details.open = false
      details.dispatchEvent(new Event('toggle'))
    })

    // Another tab starts attempt 4; only the retained Processing poll sees it.
    const attempt4 = startedFresh('ac000000-0000-4000-8000-00000000000d')
    api.processing.read.mockResolvedValue(attempt4)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    expect(api.processing.history).toHaveBeenCalledTimes(1)
    expect(within(outputs).getByText('3 earlier attempts')).toBeInTheDocument()
    expectAdopted(cache, attempt4)
  } finally {
    vi.useRealTimers()
  }
})

test('Start fresh waits while what allowed it may have changed, at display and at the press', async () => {
  const api = clients(failedJob())
  const cache = mount(api, 'research', H.job)
  const drawer = await screen.findByRole('dialog')

  const button = () => within(drawer).getByRole('button', { name: 'Start a fresh session' })

  await waitFor(() => expect(button()).not.toHaveAttribute('aria-disabled'))

  const held = deferred<never>()
  api.processing.read.mockReturnValue(held.promise)
  act(() => freshReads(cache).noteHint())
  expect(button()).toHaveAccessibleDescription('Updating…')
  fireEvent.click(button())
  expect(api.processing.replaceSession).not.toHaveBeenCalled()
})

test('a decision made with other settings waits for the page to read them', async () => {
  const api = clients(failedJob({ allowed: true, settings_revision: '2' }))
  const settings = deferred<ReturnType<typeof agentSettings>>()
  api.agents.settings
    .mockResolvedValueOnce(agentSettings('1', null))
    .mockReturnValue(settings.promise)
  mount(api, 'research', H.job)
  const drawer = await screen.findByRole('dialog')
  const button = await within(drawer).findByRole('button', { name: 'Start a fresh session' })
  // The page's settings are the older side, so they are read again.
  await waitFor(() => expect(api.agents.settings).toHaveBeenCalledTimes(2))
  expect(button).toHaveAccessibleDescription('Updating…')
  await act(async () => settings.resolve(agentSettings('2', null)))
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
})

test('Start fresh is offered from Processing while the history can’t be read', async () => {
  const api = clients(failedJob())
  api.processing.history.mockReturnValue(deferred<never>().promise)
  mount(api, 'research', undefined, H.job)
  const button = await screen.findByRole('button', { name: 'Start a fresh session' })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(button)
  await waitFor(() => expect(api.processing.replaceSession).toHaveBeenCalledOnce())
})

test('a press that a live hint beats is not sent', async () => {
  const api = clients(failedJob())
  const cache = mount(api, 'research', H.job)
  const drawer = await screen.findByRole('dialog')
  const button = await within(drawer).findByRole('button', { name: 'Start a fresh session' })
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  api.processing.read.mockReturnValue(deferred<never>().promise)
  // Both in one batch, so the press runs before the page shows the hint.
  act(() => {
    freshReads(cache).noteHint()
    fireEvent.click(button)
  })
  expect(api.processing.replaceSession).not.toHaveBeenCalled()
})

test('settings another page was already reading let Start fresh run once they land', async () => {
  const api = clients(failedJob({ allowed: true, settings_revision: '1' }))
  const cache = createServerQueryClient()
  const settings = deferred<ReturnType<typeof agentSettings>>()
  // This page's own read never answers; only the one below does.
  api.agents.settings.mockReturnValue(deferred<never>().promise)
  // As the Agents page leaves it: a request still out when this page opens.
  const key = serverQueryKey(scope, 'agent-settings')
  void cache.fetchQuery({
    queryKey: key,
    queryFn: freshReads(cache).track(key, () => settings.promise),
  })
  mount(api, 'research', H.job, undefined, batch, cache)
  const drawer = await screen.findByRole('dialog')
  const button = await within(drawer).findByRole('button', { name: 'Start a fresh session' })
  expect(button).toHaveAccessibleDescription('Updating…')
  await act(async () => settings.resolve(agentSettings('1', null)))
  await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'))
  fireEvent.click(button)
  await waitFor(() => expect(api.processing.replaceSession).toHaveBeenCalledOnce())
})

test('a row doesn’t give a refusal made with settings that have since changed', async () => {
  const refusal = {
    allowed: false,
    reason: 'agent_settings_required',
    settings_revision: '1',
  } as const
  // The row still shows an earlier attempt than Processing does.
  const row = sessionRow({
    attempt_id: S.attempt(9),
    batch_id: H.batch,
    job_id: H.job,
    subject_id: H.lot,
    state: 'failed',
    session_state: 'failed',
  })
  const api = clients(failedJob(refusal), sessionList({ sessions: [row] }))
  api.agents.settings.mockResolvedValue(agentSettings('2', null))
  api.processing.read
    .mockResolvedValueOnce(snapshotWith(failedJob(refusal)))
    .mockReturnValue(deferred<never>().promise)
  mount(api, 'overview')
  const card = await screen.findByRole('region', { name: 'Agent sessions' })
  const recovery = await within(card).findByRole('group', { name: /^Recover/ })
  const button = within(recovery).getByRole('button', { name: 'Start fresh' })
  // Processing is read again for the newer settings; until then no reason stands.
  await waitFor(() => expect(api.processing.read).toHaveBeenCalledTimes(2))
  expect(button).toHaveAccessibleDescription('Updating…')
})
