import { pickOption } from '#/test/picker'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { type ReactNode } from 'react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureHistory, fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { CaptureEditor } from './components/capture/CaptureEditor'
import { Batches } from './components/batches/Batches'
import type { Client } from './capture/client'
import { snapshots } from './queries/snapshots'
import {
  savedRevision,
  batchId,
  partId,
  lotId,
  fixture,
  response,
  headerRead,
  warmUpBatchRoute,
  clickOriginalRun,
  activityDestination,
  navigationServer,
  reviewManual,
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
