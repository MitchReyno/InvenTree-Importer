import { sessionList } from '#/test/agent-sessions'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import {
  BUILT_IN_MODEL_CATALOG,
  validate,
  type AgentModelCatalogDto,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { builtinCatalog, CLAUDE_MODELS, modelCatalog, providerCatalog } from '#/test/model-catalog'
import { ProcessingWorkspace } from './ProcessingWorkspace'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider, RetainedPollIntervalContext } from '#/context'
import { agentSettings } from '#/test/agent-settings'
import { H, at, proposal } from '#/test/session-history'
import {
  attemptId,
  batch,
  batchId,
  clientFixture,
  jobId,
  mountView,
  questionId,
  scope,
  snapshot,
  subjectId,
  waitingHistory,
} from '#/test/processing-workspace'

afterEach(() => {
  onlineManager.setOnline(true)
})

test('Processing’s recent activity comes from the batch activity read, in the app’s words', async () => {
  const [proposed] = proposal(3, 10, {
    lotLink: { kind: 'lot', lot_id: H.lot, label: 'GE S2CN1 diodes' },
  })
  const batchActivity = vi.fn().mockResolvedValue({
    entries: [
      {
        job_id: H.job,
        stage: 'research',
        subject_id: H.lot,
        entry: proposed,
        agent_note: { text: 'no public datasheet found', at: at(20) },
      },
    ],
  })
  mountView({ ...clientFixture(), batchActivity } as ProcessingClient, 'overview')

  const card = await screen.findByRole('region', { name: 'Recent activity' })
  expect(
    await within(card).findByText('Research proposed Part details', { exact: false }),
  ).toBeVisible()
  expect(within(card).getByText('Agent: no public datasheet found')).toBeVisible()
  expect(batchActivity).toHaveBeenCalledWith(batchId)
})

test('recent activity whose refresh fails reads again on its own with routine polling off', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const [proposed] = proposal(3, 10, {
    lotLink: { kind: 'lot', lot_id: H.lot, label: 'GE S2CN1 diodes' },
  })
  const entry = { job_id: H.job, stage: 'research', subject_id: H.lot, entry: proposed }
  const batchActivity = vi.fn().mockResolvedValue({
    entries: [entry],
    stream_cursor: { stream_id: H.stream, sequence: '1' },
  })
  const queryClient = createServerQueryClient()
  // A healthy live channel: routine polling is off.
  render(
    <ServerStateProvider scope={scope} client={queryClient}>
      <RetainedPollIntervalContext.Provider value={false}>
        <ProcessingWorkspace
          batch={batch}
          client={{ ...clientFixture(), batchActivity } as ProcessingClient}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </RetainedPollIntervalContext.Provider>
    </ServerStateProvider>,
  )
  const card = await screen.findByRole('region', { name: 'Recent activity' })
  await within(card).findByText('Research proposed Part details', { exact: false })

  // A live hint's refresh fails once; then the socket is quiet.
  batchActivity.mockRejectedValueOnce(new Error('offline'))
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: serverQueryKey(scope, 'processing', batchId, 'activity'),
    })
  })
  expect(await within(card).findByText(/couldn’t be refreshed/)).toBeVisible()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  await waitFor(() => expect(within(card).queryByText(/couldn’t be refreshed/)).toBeNull())
  expect(batchActivity).toHaveBeenCalledTimes(3)
})

test('the fixture profile shows its jobs and questions by step, and claims no live session', async () => {
  mountView(clientFixture(), 'overview')
  const steps = await screen.findByRole('list', { name: 'Steps' })

  expect(within(steps).getByRole('link', { name: 'Examine 0 of 1' })).toBeInTheDocument()
  expect(
    within(screen.getByRole('region', { name: 'Needs you' })).getByRole('link', {
      name: 'Answer: How many are in Packet A?',
    }),
  ).toHaveAttribute('href', `#${batchId}/processing/examine/${questionId}`)
  expect(screen.queryByRole('button', { name: /Open session/ })).not.toBeInTheDocument()
  cleanup()

  mountView(clientFixture(), 'examine')
  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  expect(within(outputs).getAllByText(/Packet A/).length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: /Open session/ })).not.toBeInTheDocument()
})

test('a job with a session opens its timeline and chat in a drawer', async () => {
  const withSession: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input' }],
  }
  const history = vi.fn().mockResolvedValue(waitingHistory())
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(withSession),
    history,
    chat: vi.fn(),
  } as ProcessingClient
  mountView(client, 'examine')
  await userEvent.click(
    await screen.findByRole('button', { name: 'Open session: Examine · Packet A' }),
  )
  const drawer = screen.getByRole('dialog', { name: 'Examine · Packet A' })
  expect(
    within(drawer)
      .getByRole('heading', { name: 'Examine · Packet A' })
      .querySelector('[data-ai-mark]'),
  ).not.toBeNull()
  // Docked on the right, as on the canvas, rather than centred.
  expect(drawer).toHaveAttribute('data-placement', 'side')

  // The drawer reads its own session, pinned once a fresh read gives its attempt.
  await waitFor(() => expect(history).toHaveBeenCalledWith(batchId, jobId, undefined, attemptId))
  // Every session drawer answers its questions in place.
  expect(
    await within(drawer).findByRole('form', {
      name: 'Session question: How many are in Packet A?',
    }),
  ).toBeInTheDocument()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('the Research drawer answers its open question through the question path', async () => {
  const user = userEvent.setup()
  const researchJob = {
    ...snapshot.jobs[0],
    stage: 'research' as const,
    session_state: 'waiting_input' as const,
    questions: [
      {
        ...snapshot.jobs[0].questions[0],
        subject_id: subjectId,
        fields: ['identity' as const],
        reason: 'Stock #1712 has the same Part, date code and bin.',
        steps: [
          {
            id: 'answer',
            prompt: 'Is Packet A already in InvenTree?',
            assumption: 'Treating it as new until you say.',
            answer: { kind: 'text' as const },
          },
        ],
      },
    ],
  }
  const asked: ProcessingSnapshotDto = { ...snapshot, jobs: [researchJob] }
  const answered: ProcessingSnapshotDto = {
    ...asked,
    capture_revision: '9',
    jobs: [
      {
        ...researchJob,
        questions: [{ ...researchJob.questions[0], state: 'answered' as const }],
      },
    ],
  }
  validate('ProcessingSnapshot', asked)
  const read = vi.fn().mockResolvedValue(asked)
  const client = {
    ...clientFixture(),
    read,
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  mountView(client, 'research', jobId)
  const drawer = await screen.findByRole('dialog', { name: 'Research · Packet A' })
  const form = await within(drawer).findByRole('form', {
    name: 'Session question: Is Packet A already in InvenTree?',
  })
  expect(form).toHaveTextContent('Is Packet A already in InvenTree?')
  expect(within(drawer).getByRole('textbox', { name: 'Message Research' })).toBeVisible()
  // No Agents read lists this session; the header comes from its own history, above the question.
  const header = within(drawer).getByRole('region', { name: 'Session details' })
  expect(header).toHaveTextContent('Claude Opus 5.5 · agent VM · web on')
  expect(header.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  await user.type(
    within(form).getByRole('textbox', { name: 'Your answer' }),
    'Different tube: add new stock',
  )
  read.mockResolvedValue(answered)
  await user.click(within(form).getByRole('button', { name: 'Send answer' }))
  expect(client.answer).toHaveBeenCalledWith(
    batchId,
    questionId,
    expect.objectContaining({
      steps: [
        { step_id: 'answer', value: { kind: 'text', text: 'Different tube: add new stock' } },
      ],
    }),
    expect.any(String),
  )
  await waitFor(() =>
    expect(within(drawer).queryByRole('form', { name: /^Session question/ })).toBeNull(),
  )
})

test('the Research page explains research lanes behind a help button beside its heading', async () => {
  const user = userEvent.setup()
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={batch}
        client={clientFixture()}
        view="research"
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  const heading = await screen.findByRole('heading', { name: 'Research', level: 2 })

  expect(screen.queryByText(/research lane per account/)).not.toBeInTheDocument()
  await user.click(within(heading.parentElement!).getByRole('button', { name: 'About Research' }))
  const help = await screen.findByRole('dialog', { name: 'About Research' })
  expect(help).toHaveTextContent(/one lot at a time/)
})

/** The fixture batch with a finished Research job for Packet A. */
function researchClient(
  state: ProcessingSnapshotDto['jobs'][number]['state'],
  proposals: ProcessingSnapshotDto['jobs'][number]['proposals'] = [],
) {
  const researched: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [
      ...snapshot.jobs,
      {
        ...snapshot.jobs[0],
        id: 'e0000000-0000-4000-8000-00000000000e',
        stage: 'research',
        state,
        proposals,
        questions: [],
      },
    ],
  }
  return { ...clientFixture(), read: vi.fn().mockResolvedValue(researched) }
}

/** jsdom has no scrolling; the stub records which element was brought into view. */
function stubScroll() {
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  onTestFinished(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })
  return scroll
}

function mountFocused(client: ProcessingClient, view: 'overview' | 'research' | 'images') {
  const cache = createServerQueryClient()

  const element = (shown: typeof view, focus: string | null) => (
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={batch}
        client={client}
        view={shown}
        focusLotId={focus}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>
  )

  const mounted = render(element(view, subjectId))
  return (shown: typeof view, focus: string | null) => mounted.rerender(element(shown, focus))
}

test('a step page loaded with a lot in its address scrolls to that lot’s output and highlights it', async () => {
  const scroll = stubScroll()
  mountFocused(researchClient('ready'), 'research')
  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const card = outputs.querySelector('[data-highlighted]')!

  expect(card).toHaveTextContent('Packet A · research')
  await waitFor(() => expect(scroll).toHaveBeenCalledOnce())
  expect(scroll.mock.contexts[0]).toBe(card)
  expect(screen.queryByText(/output for this lot yet/)).toBeNull()
})

test('a lot whose step is unfinished but has a candidate opens on that output', async () => {
  const scroll = stubScroll()
  const candidate = {
    id: 'f0000000-0000-4000-8000-00000000000f',
    message_id: 'f1000000-0000-4000-8000-00000000000f',
    value: { subject_id: subjectId, summary: 'RES-0144, 10 kΩ 0603', sources: [] },
    currentness: { state: 'provisional' },
  } as unknown as ProcessingSnapshotDto['jobs'][number]['proposals'][number]
  mountFocused(researchClient('waiting_for_user', [candidate]), 'research')
  const outputs = await screen.findByRole('region', { name: 'Outputs' })
  const card = outputs.querySelector('[data-highlighted]')!

  expect(card).toHaveTextContent('RES-0144, 10 kΩ 0603')
  await waitFor(() => expect(scroll.mock.contexts[0]).toBe(card))
  expect(screen.queryByText(/output for this lot yet/)).toBeNull()
})

test('a step page loaded with a lot that has no output there says so with the lot’s state', async () => {
  const scroll = stubScroll()
  mountFocused(researchClient('ready'), 'images')
  const focus = await screen.findByRole('region', { name: 'Packet A' })

  expect(focus).toHaveTextContent('No Images output for this lot yet')
  expect(within(focus).getByText('Not started')).toBeInTheDocument()
  await waitFor(() => expect(scroll.mock.contexts[0]).toBe(focus))
})

test('returning to the same lot from the Overview brings its output into view again', async () => {
  const scroll = stubScroll()
  const show = mountFocused(researchClient('ready'), 'research')
  await waitFor(() => expect(scroll).toHaveBeenCalledOnce())

  show('overview', null)
  await screen.findByRole('table', { name: 'Lots' })
  show('research', subjectId)
  await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2))
})

test('the Research page counts its own step, not every step in the batch', async () => {
  mountFocused(researchClient('ready'), 'research')
  const heading = await screen.findByRole('heading', { name: 'Research' })

  expect(heading.parentElement).toHaveTextContent('1 lot · 1 done')
  expect(screen.queryByText(/need answers|\d ready/)).toBeNull()
})

function mountStep(
  view: 'images' | 'research',
  catalog: AgentModelCatalogDto | (() => Promise<AgentModelCatalogDto>),
) {
  const saved = agentSettings(
    '1',
    { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5-5' },
    { stage_selections: { images: { provider: 'claude', model: 'claude-opus-4-6' } } },
  )
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ApiClientsProvider
        value={{
          agents: {
            sessions: vi.fn(async () => sessionList()),
            settings: vi.fn(async () => saved),
            modelCatalog: typeof catalog === 'function' ? catalog : vi.fn(async () => catalog),
          },
        }}
      >
        <ProcessingWorkspace
          batch={batch}
          client={researchClient('ready')}
          view={view}
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
}

test('a step whose saved model is no longer offered says so in its header, linking to its row', async () => {
  mountStep('images', modelCatalog())
  const pill = await screen.findByRole('link', { name: /Not offered: Opus 4\.6/ })
  expect(pill).toHaveAttribute('href', '#settings/agents/models')
  cleanup()
  // Research runs Claude's default model, which the list offers.
  mountStep('research', modelCatalog())
  await screen.findByRole('heading', { name: 'Research' })
  expect(screen.queryByRole('link', { name: /Not offered/ })).not.toBeInTheDocument()
})

test('no pill while the list is the built-in one, has never been read or is from an earlier sign-in', async () => {
  for (const claude of [
    builtinCatalog([...BUILT_IN_MODEL_CATALOG.claude]),
    providerCatalog(CLAUDE_MODELS, { state: 'stale_sign_in' }),
  ]) {
    mountStep('images', modelCatalog({ claude }))
    await screen.findByRole('heading', { name: 'Images' })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.queryByRole('link', { name: /Not offered/ })).not.toBeInTheDocument()
    cleanup()
  }
})

test('a step page drops the pill while the list is from an earlier sign-in, and shows it again when the new list lands', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const stale = providerCatalog(CLAUDE_MODELS, { state: 'stale_sign_in' })
  const read = vi.fn(async () => modelCatalog({ claude: stale }))
  mountStep('images', read)
  await screen.findByRole('heading', { name: 'Images' })
  await waitFor(() => expect(read).toHaveBeenCalled())
  expect(screen.queryByRole('link', { name: /Not offered/ })).not.toBeInTheDocument()
  // A failed reread keeps it marked.
  read.mockResolvedValue(modelCatalog({ claude: { ...stale, failure: 'timeout' } }))
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  expect(screen.queryByRole('link', { name: /Not offered/ })).not.toBeInTheDocument()
  read.mockResolvedValue(modelCatalog())
  await act(() => vi.advanceTimersByTimeAsync(1_100))
  expect(await screen.findByRole('link', { name: /Not offered: Opus 4\.6/ })).toBeVisible()
})

test.each([
  ['overview', 'Needs you'],
  ['research', 'Research'],
] as const)(
  'the %s says its states are old once Processing can’t be read',
  async (view, heading) => {
    const client = clientFixture()
    const { queryClient } = mountView(client, view)
    await screen.findByRole('heading', { name: heading })
    expect(screen.queryByText('Status unavailable')).toBeNull()

    vi.mocked(client.read).mockRejectedValue(new Error('down'))
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: serverQueryKey(scope, 'processing', batchId),
      })
    })
    const said = await screen.findAllByText('Status unavailable', {}, { timeout: 5000 })
    expect(said[0]).toBeVisible()
  },
)

test('a lot read since a draft was opened is on the page, which is updating until Processing agrees', async () => {
  const client = clientFixture()
  const { queryClient } = mountView(client, 'overview')
  await screen.findByRole('region', { name: 'Lots' })
  const revision = String(BigInt(batch.revision) + 1n)
  act(() => {
    queryClient.setQueryData(serverQueryKey(scope, 'capture', batchId), {
      ...batch,
      revision,
      lots: [...batch.lots, { ...batch.lots[0], id: attemptId, label: 'Packet added since' }],
    })
  })
  const lots = within(screen.getByRole('region', { name: 'Lots' }))
  await waitFor(() => expect(lots.getAllByText('Packet added since').length).toBeGreaterThan(0))
  const progress = within(screen.getByRole('region', { name: 'Progress' }))
  expect(progress.getByText('Updating…')).toBeVisible()

  vi.mocked(client.read).mockResolvedValue({ ...snapshot, capture_revision: revision })
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batchId) })
  })
  await waitFor(() => expect(progress.queryByText('Updating…')).toBeNull())
})

test('a photo removed elsewhere, which raises no revision, makes Examine say its readings are older', async () => {
  const observed: CaptureSnapshotDto = {
    ...batch,
    evidence_observations: [
      {
        id: attemptId,
        evidence_version_id: jobId,
        page: 1,
        region: {
          kind: 'pixels',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          source_width: 768,
          source_height: 512,
        },
        readings: { markings: ['1N4148'] },
        visible_count: null,
        status: 'active',
        supersedes_observation_id: null,
        origin: 'agent',
        agent_session_id: null,
        operator_edited: false,
        revision: '1',
        lot_id: null,
        suggested_lot_ids: [],
      },
    ],
  }
  validate('CaptureSnapshot', observed)
  const queryClient = createServerQueryClient()
  render(
    <ServerStateProvider scope={scope} client={queryClient}>
      <ProcessingWorkspace
        batch={observed}
        client={clientFixture()}
        view="examine"
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  await screen.findByRole('region', { name: 'Lots formed' })
  const older = /changed since these readings and lots were read/
  expect(screen.queryByText(older)).toBeNull()

  act(() => {
    queryClient.setQueryData(serverQueryKey(scope, 'capture', batchId), {
      ...observed,
      evidence_observations: [],
      cursor: { ...batch.cursor, sequence: String(BigInt(batch.cursor.sequence) + 1n) },
    })
  })
  expect(await screen.findByText(older)).toBeVisible()
})

test('a lot split elsewhere leaves the step totals while a draft keeps the page’s own batch', async () => {
  const [lot] = batch.lots
  const [job] = snapshot.jobs
  const client = clientFixture()
  const revision = String(BigInt(batch.revision) + 1n)
  const research = { ...job, stage: 'research' as const, subject_id: lot.id }
  vi.mocked(client.read).mockResolvedValue({ ...snapshot, jobs: [research] })
  const { queryClient } = mountView(client, 'overview')
  const steps = within(await screen.findByRole('list', { name: 'Steps' }))
  await waitFor(() => expect(steps.getByRole('link', { name: /^Research \d of 1$/ })).toBeVisible())

  // The retired lot's attempted job stays in Processing as history.
  vi.mocked(client.read).mockResolvedValue({
    ...snapshot,
    capture_revision: revision,
    jobs: [research],
  })
  await act(async () => {
    queryClient.setQueryData(serverQueryKey(scope, 'capture', batchId), {
      ...batch,
      revision,
      lots: [
        { ...lot, retired: true },
        { ...lot, id: attemptId, label: 'First half' },
      ],
    })
    await queryClient.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', batchId) })
  })
  await waitFor(() => expect(steps.queryByText(/of 1$/)).toBeNull())
  const progress = within(screen.getByRole('region', { name: 'Progress' }))
  expect(progress.queryByText('Updating…')).toBeNull()
})

test('Examine marks a lot with a field question', async () => {
  const quiet: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: snapshot.jobs.map((job) => ({ ...job, questions: [] })),
  }
  const fieldQuestions = vi.fn().mockResolvedValue({
    batch_id: batchId,
    capture_revision: '8',
    questions: [{ lot_id: subjectId, field: 'quantity' }],
  })

  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(quiet),
    fieldQuestions,
  } as unknown as ProcessingClient

  // A lot formed from an observation, so the step lists it.
  const formedBatch = {
    ...batch,
    lots: batch.lots.map((lot) => ({ ...lot, evidence_observation_ids: [questionId] })),
  }

  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ProcessingWorkspace
        batch={formedBatch}
        client={client}
        view="examine"
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  const formed = within(await screen.findByRole('region', { name: 'Lots formed' }))
  expect(await within(formed.getByLabelText('Lot Packet A')).findByText('Question')).toBeVisible()
  expect(fieldQuestions).toHaveBeenCalledWith(batchId)
})
