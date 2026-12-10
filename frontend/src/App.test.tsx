import { sessionList } from '#/test/agent-sessions'
import { pickOption } from '#/test/picker'
import { act, cleanup, render as renderPage } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureHistory, fixtureScope } from './test/render'
import { clearUnsavedDrafts, hasUnsavedDrafts, markUnsavedDraft } from './lifecycle/unsaved-drafts'
import { clearPending, editPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import { render } from './test/render'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import App from './App'
import { CaptureEditor } from './components/capture/CaptureEditor'
import { Batches } from './components/batches/Batches'
import type { Client } from './capture/client'
import { CaptureWorkspace } from './components/capture/CaptureWorkspace'
import {
  LIVE_PROTOCOL,
  projectRecords,
  validate,
  type BatchAttentionDto,
  type CaptureSnapshotDto,
  type OperatorReviewDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { ApiClientsProvider, BatchCommandsProvider } from './context'
import { batchCommands } from './test/batch-commands'
import { agentSettings } from '#/test/agent-settings'
import { builtinModelCatalog } from '#/test/model-catalog'
import { stubSubsectionLayout } from '#/test/subsection-layout'
import { freshReads } from './queries/fresh-reads'
import { snapshots } from './queries/snapshots'
import {
  attemptHeader,
  H,
  history as sessionHistoryDto,
  status as sessionStatusEntry,
} from '#/test/session-history'
import { deferred } from './test/deferred'
import { setDebugMode } from '#/test/debug-mode'

// Pre-transform lazy route modules before tests so parallel-suite load does not trigger 1s findBy timeouts.
beforeAll(async () => {
  await Promise.all([
    import('./components/settings/Settings'),
    import('./components/agents/AgentSessions'),
  ])
  await warmUpBatchRoute()
})

/** The revision behind a "<label>: Saved" status; the number is kept off the visible text. */
function savedRevision(label: string) {
  return screen
    .queryAllByRole('status')
    .find((item) => item.textContent === `${label}: Saved`)
    ?.getAttribute('data-revision')
}

const batchId = '10000000-0000-4000-8000-000000000001'
const partId = '20000000-0000-4000-8000-000000000002'
const lotId = '30000000-0000-4000-8000-000000000003'
// TODO(#557): revision and cursor can't occur together, and the batch creation note is missing.
const fixture: CaptureSnapshotDto = {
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

const inboxWorkflow = {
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

const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'x-intake-history': fixtureHistory },
  })

// TODO(#557): the queued import lists only its approval step; the server also sends dispatch and inventory.
function headerRead(path: string) {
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
function bootstrapRead() {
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

const notFound = () =>
  response({ code: 'not_found', message: 'Not found', correlation_id: 'test' }, 404)

/** The warm-up's own wait: it pays the cost that findBy's 1 s default no longer has to. */
const WARM_UP_TIMEOUT_MS = 8000

/**
 * The file's first App mount on a batch compiles contract validators and injects its component
 * styles, which jsdom re-parses per rule. Paying that here keeps it out of the first App test's
 * findBy and test timeouts.
 */
async function warmUpBatchRoute() {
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

async function clickOriginalRun(user: ReturnType<typeof userEvent.setup>) {
  if (!screen.queryByRole('link', { name: 'Open original run' })) {
    await user.click(screen.getByRole('button', { name: 'Workflow activity' }))
  }
  await user.click(await screen.findByRole('link', { name: 'Open original run' }))
}

afterEach(() => {
  clearPending('')
  clearPendingSends()
  clearUnsavedDrafts()
  snapshots.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  history.replaceState(null, '', location.pathname + location.search)
})

test('no-photo capture shows human provenance; the Review subject editor emits exact string scalars', async () => {
  const user = userEvent.setup()
  const edit = vi.fn(async () => undefined)
  render(
    <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
      <CaptureWorkspace batch={fixture} busy={false} />
    </BatchCommandsProvider>,
  )
  expect(screen.getByText('Human · Packet A')).toBeVisible()
  expect(screen.getByText('Original approx.20; human count differs.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Edit lot Packet A' })).not.toBeInTheDocument()

  function Editor() {
    const [dirty, setDirty] = useState(false)
    return (
      <BatchCommandsProvider value={batchCommands({ observe: vi.fn(async () => null) })}>
        <CaptureEditor
          batch={fixture}
          selected={lotId}
          frozen={false}
          dirty={dirty}
          onDirty={setDirty}
          edit={edit}
        />
      </BatchCommandsProvider>
    )
  }

  render(<Editor />)
  const quantity = screen.getByRole('textbox', { name: /^Exact quantity \(pieces\)/ })
  expect(quantity).toHaveValue('0.000001')
  await user.clear(quantity)
  await user.type(quantity, '9999999999999.999999')
  await user.click(screen.getByRole('button', { name: 'Save human changes' }))
  expect(edit).toHaveBeenCalledWith({
    kind: 'lot',
    id: lotId,
    label: 'Packet A',
    part_subject_id: partId,
    quantity: { mode: 'set', value: '9999999999999.999999' },
    location: { mode: 'inherit' },
  })
})

test('refresh URL resumes server batch and a 412 preserves local inputs while showing current saved values', async () => {
  location.hash = batchId
  let reads = 0
  const sent: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const header = headerRead(path)
    if (header) {
      return header
    }
    if (path.endsWith('/processing-activity')) {
      return response({ jobs: [], lane_occupied: false, truncated: false })
    }
    if (path.endsWith('/activity')) {
      return response({ runs: [], truncated: false })
    }
    if (path.endsWith('bootstrap')) {
      return bootstrapRead()
    }
    if (path.endsWith('/edits')) {
      sent.push(JSON.parse(String(init?.body)))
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
    // Only the batch read counts, so its first answer never depends on request order.
    if (!path.endsWith(batchId)) {
      return notFound()
    }
    reads++
    return response(
      reads === 1
        ? fixture
        : { ...fixture, revision: '9007199254740994', title: 'Other client saved' },
    )
  })
  const user = userEvent.setup()
  render(<App />)
  await screen.findByRole('heading', { name: 'Separate packets' })
  await user.clear(screen.getByLabelText('Batch title'))
  await user.type(screen.getByLabelText('Batch title'), 'My unsaved title')
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(await screen.findByRole('alert')).toHaveTextContent('another change was saved first')
  expect(screen.getByLabelText('Batch title')).toHaveValue('My unsaved title')
  expect(sent).toEqual([
    {
      expected_revision: '9007199254740993',
      change: {
        kind: 'batch_settings',
        title: 'My unsaved title',
        default_location: { mode: 'clear' },
        intent: {
          supplier: { absent: false, selection: { mode: 'unset' } },
          order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
          shared_tags: { manual: [], auto: false },
        },
        notes: { batch: null, order: null },
        drafts: [],
      },
    },
  ])
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Other client saved' })).toBeVisible(),
  )
})

test('archive is read-only until explicit resume; no approval or write button is implied', async () => {
  const user = userEvent.setup()
  const edit = vi.fn(async () => undefined)
  render(
    <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
      <CaptureWorkspace batch={{ ...fixture, archived: true }} busy={false} />
    </BatchCommandsProvider>,
  )
  expect(screen.getByText(/Archived, not deleted/).closest('[role="status"]')).not.toBeNull()
  expect(screen.getByLabelText('Batch title')).toBeDisabled()
  expect(screen.queryByRole('button', { name: /Approve|Apply|Upload/ })).not.toBeInTheDocument()
  cleanup()
  const sent: unknown[] = []
  const client = captureClient(location.origin, 'a'.repeat(64), async (_input, init) => {
    if (init?.method && init.method !== 'GET') {
      sent.push(JSON.parse(String(init.body)))
      return response(fixture)
    }
    return response({ ...fixture, archived: true })
  })
  history.replaceState(null, '', `#${batchId}/capture`)
  render(
    <Batch
      id={batchId}
      route={`${batchId}/capture`}
      client={client}
      manual={reviewManual()}
      onDirtyChange={vi.fn()}
    />,
  )
  await user.click(await screen.findByRole('button', { name: 'Resume archived batch' }))
  await waitFor(() =>
    expect(sent).toEqual([expect.objectContaining({ change: { kind: 'batch', archived: false } })]),
  )
})

test('inbox resumes retained capture, filters archives and creates a batch with a human note', async () => {
  const sent: unknown[] = []
  const summary = {
    id: batchId,
    source_id: fixture.source_id,
    title: fixture.title,
    revision: fixture.revision,
    archived: false,
    updated_at: fixture.updated_at,
  }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    const header = headerRead(path)
    if (header) {
      return header
    }
    if (path.endsWith('/processing-activity')) {
      return response({ jobs: [], lane_occupied: false, truncated: false })
    }
    if (path.endsWith('/activity')) {
      return response({ runs: [], truncated: false })
    }
    if (path.endsWith('bootstrap')) {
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
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)))
      return response({ ...fixture, title: 'New manually counted bag' }, 201)
    }
    const retainedBatches = [
      summary,
      {
        ...summary,
        id: 'b0000000-0000-4000-8000-00000000000b',
        title: 'Archived packet',
        archived: true,
      },
    ].filter(
      (batch) =>
        new URL(String(input)).searchParams.get('archived') === 'include' || !batch.archived,
    )
    if (path.endsWith('/inbox/identities')) {
      return response({
        batches: retainedBatches,
        truncated: false,
      })
    }
    if (path.endsWith('/batches') || path.endsWith('/inbox')) {
      return response({
        batches: retainedBatches.map((batch) => ({ ...batch, workflow: inboxWorkflow })),
        truncated: false,
      })
    }
    return response({ ...fixture, title: 'New manually counted bag' })
  })
  const user = userEvent.setup()
  render(<App />)
  expect(
    within(await screen.findByRole('region', { name: fixture.title })).getByRole('link', {
      name: 'Review 1 lot',
    }),
  ).toHaveAttribute('href', `#${batchId}/review/lots?filter=needs_review`)
  // Local setup lives in Settings › Developer, not under every page.
  expect(screen.queryByText('Local setup and diagnostics')).not.toBeInTheDocument()
  expect(screen.queryByText('Archived packet')).not.toBeInTheDocument()
  await user.click(screen.getByRole('checkbox', { name: 'Show archived' }))
  expect(await screen.findByText('Archived packet')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'New batch' }))
  await user.type(screen.getByLabelText('Batch title'), 'New manually counted bag')
  await user.type(screen.getByLabelText('Human note'), 'Counted at the bench, not inferred.')
  await user.click(screen.getByRole('button', { name: 'Create retained batch' }))
  await screen.findByRole('heading', { name: 'New manually counted bag' })
  expect(sent).toEqual([
    { title: 'New manually counted bag', note: 'Counted at the bench, not inferred.' },
  ])
})

const activityRunId = 'a0000000-0000-4000-8000-00000000000a'
const activityDestination = `${batchId}/changes/added/${activityRunId}`

function navigationServer(conflict = false, gate?: Promise<void>) {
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

test('app-wide activity navigation preserves the dirty editor instance; explicit discard releases navigation', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  navigationServer(true)
  const user = userEvent.setup()
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await user.clear(title)
  const workflowTrigger = screen.getByRole('button', { name: 'Workflow activity' })
  await user.type(title, 'UNSAVED activity regression')
  await clickOriginalRun(user)
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(screen.getByLabelText('Batch title')).toBe(title)
  expect(screen.getByRole('button', { name: 'Workflow activity' })).toBe(workflowTrigger)
  expect(title).toHaveValue('UNSAVED activity regression')
  expect(location.hash).toBe(`#${batchId}/batch`)
  expect(screen.queryByRole('heading', { name: 'Added' })).not.toBeInTheDocument()
  await screen.findByText(/another change was saved first/)
  expect(title).toHaveValue('UNSAVED activity regression')
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() =>
    expect(screen.getByLabelText('Batch title')).toHaveValue('Another saved title'),
  )
  expect(screen.queryByText(/Your unsaved input is preserved/)).not.toBeInTheDocument()
  await clickOriginalRun(user)
  await screen.findByRole('heading', { name: 'Added' })
  expect(location.hash).toBe(`#${activityDestination}`)
  view.unmount()
})

test('hash and browser Back cannot discard dirty input; confirmed save permits retrying the history destination', async () => {
  history.replaceState(null, '', `#${activityDestination}`)
  history.pushState(null, '', `#${batchId}/batch`)

  let release = () => undefined as void

  navigationServer(
    false,
    new Promise<void>((resolve) => {
      release = resolve
    }),
  )
  const user = userEvent.setup()
  const view = render(<App />)
  const title = await screen.findByLabelText('Batch title')
  await user.clear(title)
  await user.type(title, 'UNSAVED history regression')
  const unload = new Event('beforeunload', { cancelable: true })
  expect(window.dispatchEvent(unload)).toBe(false)
  location.hash = activityDestination
  await screen.findByText(/Your unsaved input is preserved/)
  expect(location.hash).toBe(`#${batchId}/batch`)
  expect(screen.getByLabelText('Batch title')).toBe(title)
  history.back()
  await waitFor(() => expect(location.hash).toBe(`#${batchId}/batch`))
  expect(title).toHaveValue('UNSAVED history regression')
  expect(screen.queryByRole('heading', { name: 'Added' })).not.toBeInTheDocument()
  await screen.findByText('Batch settings: Saving…')
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  release()
  await waitFor(() => expect(savedRevision('Batch settings')).toBe('9007199254740994'))
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  history.back()
  await screen.findByRole('heading', { name: 'Added' })
  expect(location.hash).toBe(`#${activityDestination}`)
  view.unmount()
})

test('nonempty new-batch title and note survive global navigation; filters alone do not lock navigation', async () => {
  navigationServer()
  const user = userEvent.setup()
  const view = render(<App />)
  await screen.findByRole('searchbox', { name: 'Search retained batches' })
  await user.click(screen.getByRole('checkbox', { name: 'Show archived' }))
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  await user.click(screen.getByRole('button', { name: 'New batch' }))
  const title = screen.getByLabelText('Batch title')
  const note = screen.getByLabelText('Human note')
  await user.type(title, 'UNSAVED new batch')
  await user.type(note, 'Human facts must survive the activity link.')
  await clickOriginalRun(user)
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(screen.getByLabelText('Batch title')).toBe(title)
  expect(title).toHaveValue('UNSAVED new batch')
  expect(note).toHaveValue('Human facts must survive the activity link.')
  expect(location.hash).toBe('')
  await user.click(screen.getByRole('button', { name: 'Discard new batch input' }))
  expect(screen.queryByText(/Your unsaved input is preserved/)).not.toBeInTheDocument()
  await clickOriginalRun(user)
  await screen.findByRole('heading', { name: 'Added' })
  view.unmount()
})

test('capture form reports input dirty synchronously and preserves exact draft across newer snapshots', async () => {
  const user = userEvent.setup()
  const onDirty = vi.fn()
  const edit = vi.fn(async () => undefined)
  const props = {
    selected: lotId,
    frozen: false,
    dirty: true,
    onDirty,
    edit,
  }
  const { rerender } = render(<CaptureEditor batch={fixture} {...props} />, {
    commands: { observe: vi.fn(async () => null) },
  })
  const label = screen.getByRole('textbox', { name: 'Lot label' })
  fireEvent.change(label, { target: { value: 'My retained draft' } })
  expect(onDirty).toHaveBeenLastCalledWith(true)

  rerender(
    <CaptureEditor
      batch={{
        ...fixture,
        revision: '9007199254740994',
        lots: [{ ...fixture.lots[0], label: 'Other saved label' }],
      }}
      {...props}
    />,
  )
  expect(label).toHaveValue('My retained draft')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Quantity mode' }), 'unknown')
  await pickOption(user, 'Location selection', 'Explicitly clear')
  await user.click(screen.getByRole('button', { name: 'Save human changes' }))
  await waitFor(() =>
    expect(edit).toHaveBeenCalledWith({
      kind: 'lot',
      id: lotId,
      label: 'My retained draft',
      part_subject_id: partId,
      quantity: { mode: 'unknown' },
      location: { mode: 'clear' },
    }),
  )
})

test('new batch form retains payload and delivery key after an uncertain acknowledgement', async () => {
  const user = userEvent.setup()
  const create = vi.fn().mockRejectedValue(new Error('connection_lost'))
  const client = {
    create,
    list: async () => ({
      batches: [{ ...fixture, title: 'Existing retained batch' }],
      truncated: false,
    }),
  } as unknown as Client
  const onDirtyChange = vi.fn()
  render(<Batches client={client} onDirtyChange={onDirtyChange} />)
  await screen.findByRole('heading', { name: 'Existing retained batch' })
  await user.click(screen.getByRole('button', { name: 'New batch' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Batch title' }), {
    target: { value: 'Original bag' },
  })
  expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  await user.type(screen.getByRole('textbox', { name: 'Human note' }), 'Keep this note')
  await user.click(screen.getByRole('button', { name: 'Create retained batch' }))
  await screen.findByRole('alert')
  expect(screen.getByRole('textbox', { name: 'Batch title' })).toHaveValue('Original bag')
  expect(onDirtyChange).not.toHaveBeenCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'Create retained batch' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2))
  expect(create.mock.calls[0]).toEqual(create.mock.calls[1])
  expect(create.mock.calls[0][0]).toEqual({ title: 'Original bag', note: 'Keep this note' })
  await user.click(screen.getByRole('button', { name: 'Discard new batch input' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'New batch' }))
  await user.type(screen.getByRole('textbox', { name: 'Batch title' }), 'Original bag')
  await user.type(screen.getByRole('textbox', { name: 'Human note' }), 'Keep this note')
  await user.click(screen.getByRole('button', { name: 'Create retained batch' }))
  await waitFor(() => expect(create).toHaveBeenCalledTimes(3))
  expect(create.mock.calls[2]).toEqual(create.mock.calls[0])
})

test('a refreshed query cache cannot replace Capture input or its accepted edit revision', async () => {
  const cache = createServerQueryClient()
  const edits: unknown[] = []
  let reads = 0

  const transport: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/edits')) {
      edits.push(JSON.parse(String(init?.body)))
      return response(
        {
          code: 'revision_conflict',
          message: 'Other client saved',
          recovery: 'refresh',
          correlation_id: 'owned-query-fixture',
        },
        412,
      )
    }
    reads += 1
    return response(
      reads === 1
        ? fixture
        : { ...fixture, title: 'New server title', revision: '9007199254740994' },
    )
  }

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const manual = manualClient(location.origin, 'a'.repeat(64), async () => {
    throw new Error('unexpected_manual_transport')
  })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  const user = userEvent.setup()
  render(
    <Batch id={batchId} route={batchId} client={client} manual={manual} onDirtyChange={vi.fn()} />,
    { wrapper: Wrapper },
  )
  await screen.findByRole('heading', { name: 'Separate packets' })
  await user.clear(screen.getByLabelText('Batch title'))
  await user.type(screen.getByLabelText('Batch title'), 'Keep my human draft')
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
  })
  expect(cache.getQueryData(serverQueryKey(fixtureScope, 'capture', batchId))).toEqual(
    expect.objectContaining({ revision: '9007199254740994' }),
  )
  expect(screen.getByLabelText('Batch title')).toHaveValue('Keep my human draft')
  await screen.findByText(/another change was saved first/)
  expect(edits).toEqual([
    expect.objectContaining({
      expected_revision: '9007199254740993',
      change: expect.objectContaining({ kind: 'batch_settings', title: 'Keep my human draft' }),
    }),
  ])
  expect(screen.getByLabelText('Batch title')).toHaveValue('Keep my human draft')
})

test('an unavailable bootstrap refresh within the same scope preserves the mounted human draft', async () => {
  const cache = createServerQueryClient()
  let bootstrapAvailable = true
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    const header = headerRead(path)
    if (header) {
      return header
    }
    if (path.endsWith('/processing-activity')) {
      return response({ jobs: [], lane_occupied: false, truncated: false })
    }
    if (path.endsWith('/bootstrap')) {
      if (!bootstrapAvailable) {
        throw new Error('owned_bootstrap_unavailable')
      }
      return response({
        mode: 'development-key',
        banner: 'Single-operator development mode — not a verified human session',
        status: 'configured',
        actor_id: fixture.actor_id,
        target_id: fixtureScope.targetId,
        target_context_id: fixture.target_context_id,
        mutation_enabled: false,
        permission_gate: 'deferred_T11',
        csrf_token: 'a'.repeat(64),
        history_id: fixtureHistory,
      })
    }
    if (path.endsWith('/activity')) {
      return response({ runs: [], truncated: false })
    }
    return response(fixture)
  })
  location.hash = batchId

  function Wrapper({ children }: { children: ReactNode }) {
    return <ServerStateProvider client={cache}>{children}</ServerStateProvider>
  }

  const user = userEvent.setup()
  render(<App />, { wrapper: Wrapper })
  await screen.findByRole('heading', { name: 'Separate packets' })
  await user.clear(screen.getByLabelText('Batch title'))
  await user.type(screen.getByLabelText('Batch title'), 'Keep this draft while offline')
  bootstrapAvailable = false
  await act(async () => {
    await cache.refetchQueries({ queryKey: ['bootstrap', location.origin] })
  })
  await screen.findByText(/Showing the last development context/)
  expect(screen.getByLabelText('Batch title')).toHaveValue('Keep this draft while offline')
})

test('a batch-list refresh cannot unmount an automatically opened form with human input', async () => {
  const cache = createServerQueryClient()
  let reads = 0

  const transport: typeof fetch = async (_input, init) => {
    if (init?.method === 'POST') {
      throw new Error('unexpected_create_during_read')
    }
    reads += 1
    return response({
      batches:
        reads === 1
          ? []
          : [
              {
                id: fixture.id,
                source_id: fixture.source_id,
                title: fixture.title,
                revision: fixture.revision,
                archived: fixture.archived,
                updated_at: fixture.updated_at,
              },
            ],
      truncated: false,
    })
  }

  const client = captureClient(location.origin, 'a'.repeat(64), transport)

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  const dirty = vi.fn()
  const user = userEvent.setup()
  render(<Batches client={client} onDirtyChange={dirty} />, { wrapper: Wrapper })
  await screen.findByRole('textbox', { name: 'Batch title' })
  await user.type(screen.getByRole('textbox', { name: 'Batch title' }), 'Unsaved new bag')
  await user.type(
    screen.getByRole('textbox', { name: 'Human note' }),
    'Keep this draft across list refresh',
  )
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'batches') })
  })
  expect(await screen.findByRole('heading', { name: fixture.title })).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Batch title' })).toHaveValue('Unsaved new bag')
  expect(screen.getByRole('textbox', { name: 'Human note' })).toHaveValue(
    'Keep this draft across list refresh',
  )
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(reads).toBe(2)
})

test('following an inbox workflow filter opens Review through the actual App router', async () => {
  navigationServer()
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('link', { name: 'Review 1 lot' }))
  expect(await screen.findByRole('heading', { name: 'Review selected lots' })).toBeVisible()
  // Review then opens on the first lot.
  await waitFor(() =>
    expect(location.hash).toBe(`#${batchId}/review/lots/${lotId}?filter=needs_review`),
  )
  expect(
    within(screen.getByRole('navigation', { name: 'Batch' })).getByRole('link', {
      name: /^Review/,
    }),
  ).toHaveAttribute('aria-current', 'page')
})

test('uncertain composite settings save retries identical revision, payload and key; changed input requires reconciliation', async () => {
  const user = userEvent.setup()
  const requests: { body: string; key: string | null }[] = []

  const transport: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/edits')) {
      requests.push({
        body: String(init?.body),
        key: new Headers(init?.headers).get('Idempotency-Key'),
      })
      throw new Error('acknowledgement_lost')
    }
    return response(fixture)
  }

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const manual = manualClient(location.origin, 'a'.repeat(64), async () => {
    throw new Error('unexpected_manual_call')
  })
  const dirty = vi.fn()
  render(
    <Batch id={batchId} route={batchId} client={client} manual={manual} onDirtyChange={dirty} />,
  )
  const title = await screen.findByLabelText('Batch title')
  await user.type(title, ' draft')
  await waitFor(() => expect(requests).toHaveLength(1))
  await screen.findByText(/Save not confirmed/)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await waitFor(() => expect(requests).toHaveLength(2))
  expect(requests[0].key).toBeTruthy()
  expect(requests[1]).toEqual(requests[0])
  await user.type(title, ' changed')
  await new Promise((resolve) => setTimeout(resolve, 700))
  expect(requests).toHaveLength(2)
  expect(title).toHaveValue('Separate packets draft changed')
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() => expect(screen.getByLabelText('Batch title')).toHaveValue('Separate packets'))
  await user.type(screen.getByLabelText('Batch title'), ' new intent')
  await waitFor(() => expect(requests).toHaveLength(3))
  expect(requests[2].key).not.toBe(requests[0].key)
})

test('a locally refused lot context in the Review editor remains correctable before any delivery intent', async () => {
  const user = userEvent.setup()
  const edits: unknown[] = []

  const transport: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/edits')) {
      edits.push(JSON.parse(String(init?.body)))
      return response({ ...fixture, revision: '9007199254740994' })
    }
    return response(fixture)
  }

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const manual = manualClient(location.origin, 'a'.repeat(64), async (input) => {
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
  const route = `${batchId}/review/lots/${lotId}?edit=${lotId}`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
  )
  const lot = await screen.findByRole('region', { name: 'Lot: Packet A' })
  await user.selectOptions(within(lot).getByLabelText('Capture tags mode'), 'set')
  const tags = within(lot).getByLabelText(/^Capture tags \(one per line\)/)
  await user.type(tags, 'same\nsame')
  await user.click(within(lot).getByRole('button', { name: 'Save human changes' }))
  await screen.findByText(/No request was sent/)
  expect(edits).toHaveLength(0)
  await user.clear(tags)
  await user.type(tags, 'corrected\n')
  await user.click(within(lot).getByRole('button', { name: 'Save human changes' }))
  await waitFor(() => expect(edits).toHaveLength(1))
  expect(edits[0]).toEqual(
    expect.objectContaining({
      change: expect.objectContaining({
        context: expect.objectContaining({ tags: { mode: 'set', value: ['corrected'] } }),
      }),
    }),
  )
})

function reviewManual() {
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

test('legacy Capture subject links open the same subject in Review', async () => {
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  for (const [subject, expected] of [
    [lotId, `#${batchId}/review/lots/${lotId}?edit=${lotId}`],
    [partId, `#${batchId}/review/lots?edit=${partId}`],
  ]) {
    history.replaceState(null, '', `#${batchId}/${subject}`)
    const view = render(
      <Batch
        id={batchId}
        route={`${batchId}/${subject}`}
        client={client}
        manual={reviewManual()}
        onDirtyChange={vi.fn()}
      />,
    )
    await waitFor(() => expect(location.hash).toBe(expected))
    view.unmount()
  }
})

test('old approval, results, review and processing links redirect with their query intact', async () => {
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  const preparation = '70000000-0000-4000-8000-000000000007'
  for (const [legacy, expected] of [
    [`approve/${preparation}?view=all`, `changes/ready/${preparation}?view=all`],
    ['results', 'changes/added'],
    [`review/${lotId}?source=S&version=V&page=2`, `review/lots/${lotId}?source=S&version=V&page=2`],
    ['processing/identifying/q1', 'processing/examine/q1'],
  ]) {
    history.replaceState(null, '', `#${batchId}/${legacy}`)
    const view = render(
      <Batch
        id={batchId}
        route={`${batchId}/${legacy}`}
        client={client}
        manual={reviewManual()}
        onDirtyChange={vi.fn()}
      />,
    )
    await waitFor(() => expect(location.hash).toBe(`#${batchId}/${expected}`))
    view.unmount()
  }
})

test('Changes returns to the preparation last shown across other tabs, without a history entry', async () => {
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  const shown = '70000000-0000-4000-8000-000000000007'
  const newer = '70000000-0000-4000-8000-000000000008'
  const manual = reviewManual()
  vi.spyOn(manual, 'workspace').mockResolvedValue({
    ...(await manual.workspace(batchId)),
    preparations: [newer, shown].map(
      (id) => ({ id, effects: [], selected_lot_ids: [], remaining_lot_ids: [] }) as never,
    ),
  })
  const props = { id: batchId, client, manual, onDirtyChange: vi.fn() }
  history.replaceState(null, '', `#${batchId}/changes/ready/${shown}`)
  const view = render(<Batch {...props} route={`${batchId}/changes/ready/${shown}`} />)
  view.rerender(<Batch {...props} route={`${batchId}/capture`} />)
  history.replaceState(null, '', `#${batchId}/changes/ready`)
  const entries = history.length
  view.rerender(<Batch {...props} route={`${batchId}/changes/ready`} />)

  await waitFor(() => expect(location.hash).toBe(`#${batchId}/changes/ready/${shown}`))
  expect(history.length).toBe(entries)
})

test('Review offers manual lot and Part creation; a dirty editor cannot be closed silently', async () => {
  const user = userEvent.setup()
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  const route = `${batchId}/review/lots`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch
      id={batchId}
      route={route}
      client={client}
      manual={reviewManual()}
      onDirtyChange={vi.fn()}
    />,
  )
  await user.click(await screen.findByRole('button', { name: 'Add physical lot' }))
  const editor = screen.getByRole('region', { name: 'Add a physical lot' })
  // Review opens on the first lot, which stays in the URL.
  expect(location.hash).toBe(`#${route}/${lotId}?edit=add_lot`)
  await user.type(within(editor).getByLabelText('Lot label'), 'Packet C')
  expect(
    within(editor).getByRole('button', { name: /Close editor · save or discard first/ }),
  ).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add shared Part proposal' })).toBeVisible()
})

test('Compare matches with no candidates opens the shared Part editor in Review', async () => {
  const user = userEvent.setup()
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  const route = `${batchId}/review/lots/${lotId}`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch
      id={batchId}
      route={route}
      client={client}
      manual={reviewManual()}
      onDirtyChange={vi.fn()}
    />,
  )
  await user.click(await screen.findByRole('button', { name: 'Compare matches' }))
  await user.click(
    screen.getByRole('button', { name: 'Read an existing Part in the shared Part editor' }),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Shared Part: Shared resistor' })).toBeVisible()
  expect(location.hash).toBe(`#${route}?edit=${partId}`)
})

test('a shared Part linked to no lot can be reopened from Review', async () => {
  const user = userEvent.setup()
  const unlinked = { ...fixture, lots: [] }
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(unlinked))
  const route = `${batchId}/review/lots`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch
      id={batchId}
      route={route}
      client={client}
      manual={reviewManual()}
      onDirtyChange={vi.fn()}
    />,
  )
  await user.click(
    await screen.findByRole('button', { name: 'Edit unlinked shared Part: Shared resistor' }),
  )
  expect(screen.getByRole('region', { name: 'Shared Part: Shared resistor' })).toBeVisible()
  expect(location.hash).toBe(`#${route}?edit=${partId}`)
})

test('a dirty Review subject editor fences sibling lot commands that would remount it', async () => {
  const user = userEvent.setup()
  const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))
  const route = `${batchId}/review/lots/${lotId}?edit=add_lot`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch
      id={batchId}
      route={route}
      client={client}
      manual={reviewManual()}
      onDirtyChange={vi.fn()}
    />,
  )
  const editor = await screen.findByRole('region', { name: 'Add a physical lot' })
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quick = screen.getByRole('form', { name: 'Edit Packet A' })
  expect(within(quick).getByLabelText('Quantity')).toBeEnabled()
  await user.type(within(editor).getByLabelText('Lot label'), 'Packet C')
  expect(within(quick).getByLabelText('Quantity')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add shared Part proposal' })).toBeDisabled()
})

test('stale application observations disable settings until a fresh read', async () => {
  const cache = createServerQueryClient()
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const client = captureClient(location.origin, 'a'.repeat(64), async () => response(fixture))

    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <ServerStateProvider scope={fixtureScope} client={cache}>
          {children}
        </ServerStateProvider>
      )
    }

    render(
      <Batch
        id={batchId}
        route={batchId}
        client={client}
        manual={reviewManual()}
        onDirtyChange={vi.fn()}
      />,
      { wrapper: Wrapper },
    )
    const title = await screen.findByLabelText('Batch title')
    expect(title).toBeEnabled()
    await act(() => vi.advanceTimersByTimeAsync(65_000))
    expect(screen.getByLabelText('Batch title')).toBeDisabled()
    await act(async () => {
      await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'capture', batchId) })
      await vi.advanceTimersByTimeAsync(5_000)
    })
    await waitFor(() => expect(screen.getByLabelText('Batch title')).toBeEnabled())
  } finally {
    vi.useRealTimers()
  }
})

test('a failed attention refresh withholds the old running counts and says so', async () => {
  const cache = createServerQueryClient()

  const transport: typeof fetch = async () => response(fixture)

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const manual = manualClient(location.origin, 'a'.repeat(64), async () => {
    throw new Error('unexpected_manual_transport')
  })
  const counts = {
    questions: 0,
    failed: 0,
    jobs: 2,
    ready: 0,
    running: 2,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  const none = {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }
  // Reads succeed, before the batch is accepted too, until the refresh below fails.
  let failing = false
  const counted = {
    batch_id: fixture.id,
    revision: fixture.revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 2,
      lots: 0,
      paused: false,
      steps: { examine: counts, research: none, images: none, inventory: none },
    },
    review: { to_check: 0, changed_after_review: 0, needs_answer: 0, to_decide: 0, records: 0 },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: [],
    items_truncated: false,
  }
  const read = vi.fn(async () => {
    if (failing) {
      throw new Error('attention_unavailable')
    }
    return counted
  })

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  render(
    <ApiClientsProvider value={{ attention: { read } }}>
      <Batch
        id={fixture.id}
        route={fixture.id}
        client={client}
        manual={manual}
        onDirtyChange={vi.fn()}
      />
    </ApiClientsProvider>,
    { wrapper: Wrapper },
  )
  const tabs = within(await screen.findByRole('navigation', { name: 'Batch' }))
  await tabs.findByRole('link', { name: 'Processing, working' })

  failing = true
  await act(async () => {
    await cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'attention', fixture.id) })
  })

  expect(await screen.findByText('Needs you unavailable')).toBeInTheDocument()
  expect(tabs.getByRole('link', { name: 'Processing' })).toBeInTheDocument()
})

test('a settings section route opens that Settings section and never reads a batch called "settings"', async () => {
  history.replaceState(null, '', '#settings/inventree')
  const requested: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    requested.push(path)
    return headerRead(path) ?? navigationFallback(path)
  })
  render(<App />)

  expect(await screen.findByRole('heading', { level: 2, name: 'InvenTree' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'InvenTree' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: 'Back to Batches' })).toHaveAttribute('href', '#')
  expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveTextContent(
    'Batches/Settings',
  )
  expect(requested.some((path) => path.includes('/batches/settings'))).toBe(false)
})

test('Settings opened from Agents goes back to it across sections, and the guard holds unsaved settings', async () => {
  history.replaceState(null, '', '#agents')
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/agent-settings')) {
      return response(settings)
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList({ paused_batch_ids: [] }))
    }
    return headerRead(path) ?? navigationFallback(path)
  })
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })

  await act(async () => {
    location.hash = '#settings'
  })
  expect(await screen.findByRole('link', { name: 'Back to Agents' })).toHaveAttribute(
    'href',
    '#agents',
  )
  await act(async () => {
    location.hash = '#settings/appearance'
  })
  expect(await screen.findByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to Agents' })).toBeVisible()

  await act(async () => {
    location.hash = '#settings/agents'
  })
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
    {
      target: { value: 'opus' },
    },
  )
  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }))
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(location.hash).toBe('#settings/agents')
  expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
    'opus',
  )
})

test('with unsaved agent settings, the Agents sub-nav still moves within the page', async () => {
  history.replaceState(null, '', '#agents')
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
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })
  await act(async () => {
    location.hash = '#settings/agents'
  })
  const instructions = await screen.findByRole('textbox', {
    name: 'Instructions for every new batch',
  })
  fireEvent.change(instructions, { target: { value: 'Mine' } })

  fireEvent.click(screen.getByRole('link', { name: 'Provider and model per step' }))
  await waitFor(() => expect(location.hash).toBe('#settings/agents/models'))
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { level: 3, name: 'Provider and model per step' }),
    ).toHaveFocus(),
  )
  expect(instructions).toHaveValue('Mine')

  // Leaving Settings is still guarded.
  fireEvent.click(screen.getByRole('link', { name: 'Back to Agents' }))
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(location.hash).toBe('#settings/agents/models')
})

test('after scrolling the Agents subsections, Back leaves Settings in one step', async () => {
  const layout = stubSubsectionLayout()
  try {
    history.replaceState(null, '', '#agents')
    agentSettingsServer()
    render(<App />)
    await screen.findByRole('link', { name: 'Agent settings' })
    await act(async () => {
      location.hash = '#settings/agents/providers'
    })
    await screen.findByRole('group', { name: /^Claude$/ })
    layout.endScroll()

    layout.scrollPage(1200)
    layout.scrollPage(2400)
    expect(location.hash).toBe('#settings/agents/instructions')
    expect(history.state).toEqual({ settingsReturnTo: 'agents' })

    await act(async () => {
      history.back()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(location.hash).toBe('#agents')
    expect(await screen.findByRole('link', { name: 'Agent settings' })).toBeVisible()
  } finally {
    layout.restore()
  }
})

test('with an unsaved draft, a refused Back keeps the subsection scrolled to', async () => {
  const layout = stubSubsectionLayout()
  try {
    history.replaceState(null, '', '#agents')
    agentSettingsServer()
    render(<App />)
    await screen.findByRole('link', { name: 'Agent settings' })
    await act(async () => {
      location.hash = '#settings/agents/providers'
    })
    fireEvent.change(
      await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
      { target: { value: 'Mine' } },
    )
    layout.endScroll()

    layout.scrollPage(1200)
    expect(location.hash).toBe('#settings/agents/models')
    ;(document.activeElement as HTMLElement | null)?.blur()
    layout.scrollIntoView.mockClear()

    await act(async () => {
      history.back()
      await new Promise((done) => setTimeout(done, 50))
    })
    expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
    expect(location.hash).toBe('#settings/agents/models')
    // The refused Back leaves the page and focus where they were.
    expect(layout.scrollIntoView).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(document.body)
    expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
      'Mine',
    )
  } finally {
    layout.restore()
  }
})

/** Agent settings and sessions for the Settings › Agents page; empty reads elsewhere. */
function agentSettingsServer() {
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

test('a refused browser Back from unsaved settings keeps the return route for a reload', async () => {
  history.replaceState(null, '', '#agents')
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
  render(<App />)
  await screen.findByRole('link', { name: 'Agent settings' })
  await act(async () => {
    location.hash = '#settings/agents'
  })
  fireEvent.change(
    await screen.findByRole('textbox', { name: 'Instructions for every new batch' }),
    {
      target: { value: 'opus' },
    },
  )

  await act(async () => {
    history.back()
    await new Promise((done) => setTimeout(done, 50))
  })
  expect(location.hash).toBe('#settings/agents')
  expect(await screen.findByText(/Your unsaved input is preserved/)).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Instructions for every new batch' })).toHaveValue(
    'opus',
  )
  cleanup()
  render(<App />)
  expect(await screen.findByRole('link', { name: 'Back to Agents' })).toHaveAttribute(
    'href',
    '#agents',
  )
})

test('Settings opened from a batch Review route names it, and reload and Back keep the link', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots`)
  navigationServer()
  render(<App />)
  await screen.findByRole('heading', { name: fixture.title })

  await act(async () => {
    location.hash = '#settings/appearance'
  })
  const back = await screen.findByRole('link', { name: `Back to ${fixture.title} › Review` })
  expect(back).toHaveAttribute('href', `#${batchId}/review/lots`)

  await act(async () => {
    location.hash = '#settings/defaults'
  })
  expect(
    await screen.findByRole('link', { name: `Back to ${fixture.title} › Review` }),
  ).toBeVisible()

  // A reload keeps history.state; the batch is no longer cached, so the link names the tab.
  cleanup()
  render(<App />)
  expect(await screen.findByRole('link', { name: 'Back to the batch › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/lots`,
  )

  await act(async () => {
    history.back()
    await new Promise((done) => setTimeout(done, 50))
  })
  expect(location.hash).toBe('#settings/appearance')
  expect(await screen.findByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to the batch › Review' })).toHaveAttribute(
    'href',
    `#${batchId}/review/lots`,
  )
})

/** Bootstrap and empty reads for routes that open no batch. */
function navigationFallback(path: string) {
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

/** A browser socket each test drives by hand; every one the app opens is kept, in order. */
class HandSocket {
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
function sentWrites() {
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
async function batchWithSockets() {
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
async function pastSaveDebounce() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
  })
}

test('a 1002 close names the update, and a save queued before it is never sent', async () => {
  const user = userEvent.setup()
  const { view, title } = await batchWithSockets()
  try {
    await user.clear(title)
    await user.type(title, 'UNSAVED before update')
    // The idle save is queued, not yet sent, when the close arrives.
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED before update')
    expect(sentWrites()).toEqual([])
    // Only saved server reads are cached; the draft never is.
    const stored = Object.keys(sessionStorage).map((key) => sessionStorage.getItem(key))
    expect(stored.some((value) => value?.includes('UNSAVED before update'))).toBe(false)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('after a 1002 close, leaving the batch and coming back opens no socket and sends no write', async () => {
  const user = userEvent.setup()
  const { view } = await batchWithSockets()
  try {
    act(() => HandSocket.opened.at(-1)!.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    const opened = HandSocket.opened.length

    // Navigate between settings and back to the batch while staying read-only.
    location.hash = '#settings/appearance'
    await screen.findByRole('heading', { name: 'Appearance' })
    location.hash = `#${batchId}/batch`
    // Back on the batch, its own reads land before the editor takes input.
    await waitFor(
      () => expect(screen.getByLabelText('Batch title').closest('[inert]')).toBeNull(),
      { timeout: 5000 },
    )
    const title = screen.getByLabelText('Batch title')
    expect(screen.getByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after update')
    await pastSaveDebounce()
    expect(title).toHaveValue('UNSAVED after update')
    expect(sentWrites()).toEqual([])
    expect(HandSocket.opened).toHaveLength(opened)
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('navigating between the batch list, a batch, agents and settings keeps one live socket', async () => {
  history.replaceState(null, '', '#')
  navigationServer()
  const baseServe = vi.mocked(fetch).getMockImplementation()!
  let connectionReads = 0
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/connection-status')) {
      connectionReads += 1
    }
    if (path.endsWith('/agent-sessions')) {
      return response(sessionList())
    }
    return baseServe(input, init)
  })
  HandSocket.opened = []
  vi.stubGlobal('WebSocket', HandSocket)
  const view = render(<App />)
  try {
    await screen.findByRole('link', { name: 'Open batch' })
    await waitFor(() => expect(HandSocket.opened).toHaveLength(1))
    const socket = HandSocket.opened[0]
    await waitFor(() => expect(connectionReads).toBeGreaterThanOrEqual(1))
    const beforeReady = connectionReads
    act(() => {
      socket.onopen?.()
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'ready',
          protocol: LIVE_PROTOCOL,
          cursors: [
            {
              stream_id: fixture.cursor.stream_id,
              sequence: fixture.cursor.sequence,
              batch_id: batchId,
            },
          ],
          truncated: false,
          history_id: fixtureHistory,
        }),
      })
    })
    await waitFor(() => expect(connectionReads).toBe(beforeReady + 1))
    const settledReads = connectionReads
    expect(socket.sent).toHaveLength(1)
    const subscription = JSON.parse(socket.sent[0]) as Record<string, unknown>
    expect(() => validate('LiveSubscribe', subscription)).not.toThrow()
    expect('batch_id' in subscription).toBe(false)

    location.hash = `#${batchId}/batch`
    await screen.findByLabelText('Batch title')
    location.hash = '#agents'
    await screen.findByRole('link', { name: 'Agent settings' })
    location.hash = '#settings/appearance'
    await screen.findByRole('heading', { name: 'Appearance' })
    location.hash = `#${batchId}/batch`
    await screen.findByLabelText('Batch title')
    location.hash = '#'
    await screen.findByRole('link', { name: 'Open batch' })

    // Let any debounce settle and verify route navigation neither replaced the socket nor reconciled reads.
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(HandSocket.opened).toHaveLength(1)
    expect(HandSocket.opened[0]).toBe(socket)
    expect(socket.closed).toBe(false)
    expect(socket.sent).toHaveLength(1)
    expect(connectionReads).toBe(settledReads)

    act(() => {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'changed',
          protocol: LIVE_PROTOCOL,
          batch_id: batchId,
          stream_id: fixture.cursor.stream_id,
          sequence: '4',
          reset: false,
          topics: ['capture'],
          progress_count: 0,
          status_covered: false,
        }),
      })
    })
    await waitFor(() => expect(connectionReads).toBe(settledReads + 1))
    expect(socket.closed).toBe(false)
    expect(screen.queryByText(/This app needs an update/)).toBeNull()
  } finally {
    view.unmount()
    vi.unstubAllGlobals()
  }
})

test('a socket retired at its last-frame deadline still latches the page on a 1002 close', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const { view, title } = await batchWithSockets()
  try {
    const retired = HandSocket.opened.at(-1)!
    // No frame for over 30 s: the next foreground return retires the socket.
    await act(async () => vi.advanceTimersByTimeAsync(31_000))
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(retired.onmessage).toBeNull())
    act(() => retired.onclose?.({ code: 1002 }))
    expect(await screen.findByText(/This app needs an update/)).toBeVisible()
    await user.clear(title)
    await user.type(title, 'UNSAVED after expiry')
    await act(async () => vi.advanceTimersByTimeAsync(1500))
    expect(sentWrites()).toEqual([])
  } finally {
    view.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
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

const restoredHistory = '70000000-0000-4000-8000-0000000000bb'

/**
 * From now on the same batch is served from a restored database: every response names its
 * history, the batch has another title, and a write naming the earlier history is refused as the
 * server refuses it. Returns the writes the restored server accepted.
 */
function restoreServer({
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
function bootstrapReads() {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/bootstrap'))
    .length
}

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

/** A server command or committed event that built the reload test's batch, oldest first. */
type ReloadStep =
  | { kind: 'create'; title: string; note: string }
  | { kind: 'defaults'; defaults: CaptureSnapshotDto['defaults'] }
  | { kind: 'add_part'; id: string; label: string }
  | { kind: 'add_lot'; id: string; label: string; partId: string | null; note: string }
  | { kind: 'lot'; id: string; quantity: CaptureSnapshotDto['lots'][number]['quantity'] }
  | { kind: 'batch'; title: string }
  /** Outside Capture: a queue or a claim. */
  | { kind: 'event'; what: string }

/** The server's clock at step `i`, serialised as `toISOString()` does. */
const reloadStepAt = (i: number) => new Date(Date.UTC(2026, 10, 1, 9, i)).toISOString()

/**
 * Replays the history with the server's rules (`intake-server/src`), so every derived field agrees:
 * - create: revision 1 (migration 0002:16), the batch note even when empty
 *   (`capture/repository.ts:1835`), defaults unset (`:274-277`);
 * - every Capture edit: revision +1 and `updated_at` now (`:667,953-959`);
 * - add_lot and add_part: a subject at revision 1 (0002:28); add_lot writes the lot's note
 *   (`:726-754`), its lot inherits quantity and location (`:325-326`), and the database stamps
 *   `formed_at` on insert (migration 0027:5-12, `:313`);
 * - a lot edit: the lot's revision +1 (`:848-855`); a batch edit sets the title (`:715-725`);
 * - every step commits one event, and the cursor is the stream head (`db/authority.ts:156`,
 *   `capture/repository.ts:256,335,359,1272`); notes are read oldest first (`:247`).
 */
function reloadCapture(steps: readonly ReloadStep[]): CaptureSnapshotDto {
  const [create] = steps
  if (create?.kind !== 'create') {
    throw new Error('a history starts with create')
  }

  const pinned = (prefix: string, i: number) =>
    `${prefix}0000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`

  const note = (i: number, subjectId: string | null, text: string) => ({
    id: pinned('f', i),
    subject_id: subjectId,
    text,
    actor_id: fixture.actor_id,
    created_at: reloadStepAt(i),
    producer: 'human' as const,
  })

  const bump = (value: string) => String(Number(value) + 1)

  const batch: CaptureSnapshotDto = {
    id: batchId,
    source_id: fixture.source_id,
    title: create.title,
    revision: '1',
    archived: false,
    updated_at: reloadStepAt(0),
    actor_id: fixture.actor_id,
    target_context_id: fixture.target_context_id,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    lots: [],
    notes: [note(0, null, create.note)],
    observations: [],
    cursor: { stream_id: fixture.cursor.stream_id, sequence: '1' },
  }
  steps.slice(1).forEach((step, index) => {
    const i = index + 1
    batch.cursor = { ...batch.cursor, sequence: bump(batch.cursor.sequence) }
    if (step.kind === 'event') {
      return
    }
    batch.revision = bump(batch.revision)
    batch.updated_at = reloadStepAt(i)
    if (step.kind === 'defaults') {
      batch.defaults = step.defaults
    } else if (step.kind === 'add_part') {
      batch.parts = [
        ...batch.parts,
        { id: step.id, label: step.label, revision: '1', choice: { mode: 'unset' } },
      ]
    } else if (step.kind === 'add_lot') {
      batch.lots = [
        ...batch.lots,
        {
          id: step.id,
          label: step.label,
          revision: '1',
          contribution_key: pinned('a', i),
          part_subject_id: step.partId,
          quantity: { mode: 'inherit' },
          location: { mode: 'inherit' },
          formed_at: reloadStepAt(i),
        },
      ]
      batch.notes = [...batch.notes, note(i, step.id, step.note)]
    } else if (step.kind === 'lot') {
      batch.lots = batch.lots.map((lot) =>
        lot.id === step.id
          ? { ...lot, revision: bump(lot.revision), quantity: step.quantity }
          : lot,
      )
    } else {
      batch.title = step.title
    }
  })
  return batch
}

test('a hard reload shows nothing restored until bootstrap, then the open tab fenced until Capture’s read lands', async () => {
  // What the tab stored: the batch built, then the Research job's queue and claim
  // (`processing/commands.ts:149`, `processing/runner.ts:148`).
  const storedHistory: ReloadStep[] = [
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
  const restored = reloadCapture(storedHistory)
  // The live batch, renamed while the tab was closed.
  const live = reloadCapture([...storedHistory, { kind: 'batch', title: fixture.title }])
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
  const connectionFormats: (string | null)[] = []
  const replies: Record<string, (headers: Headers) => unknown> = {
    [`${api}/health`]: () => healthReply,
    [`${api}/connection-status`]: (headers) => {
      connectionFormats.push(headers.get('x-intake-health-format'))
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
  expect(HandSocket.opened).toEqual([])
  // Only the app's loading state: no page, and no page that failed for want of a scope.
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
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
  await waitFor(() => expect(processingRequested).toBe(true))
  expect(screen.getByText('Packet A · research')).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Queue new processing attempts', hidden: true }),
  ).toHaveAttribute('aria-disabled', 'true')
  expect(HandSocket.opened.length).toBeGreaterThan(0)
  // The header asks for format 2 (`contracts/src/client.ts:296`), so it got `root_responded`.
  expect(connectionFormats.length).toBeGreaterThan(0)
  expect(connectionFormats.every((format) => format === '2')).toBe(true)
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
