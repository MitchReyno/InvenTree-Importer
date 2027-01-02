import { pickOption } from '#/test/picker'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { type ReactNode } from 'react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { ServerStateProvider } from './components/query/ServerStateProvider'
import { createServerQueryClient } from './queries/client'
import { serverQueryKey } from './queries/scope'
import { fixtureScope, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { CaptureEditor } from './components/capture/CaptureEditor'
import { Batches } from './components/batches/Batches'
import { snapshots } from './queries/snapshots'
import { HISTORY_HEADER, type ManualPreviewDto } from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import { networkFailure, type FakeRequest } from './test/fake-intake'
import {
  savedRevision,
  batchId,
  partId,
  lotId,
  fixture,
  warmUpBatchRoute,
  clickOriginalRun,
  activityDestination,
  appServer,
  fakeTime,
  manualWorkspace,
  pastDebounce,
  retitled,
  bootstrapFor,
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

/** The Capture and manual clients a component test passes in, naming the history as the App's write gate does. */
function clients(server: AppServer) {
  /** Each request as the client serialized it, in send order. */
  const texts: { url: string; body: string }[] = []

  const transport: typeof fetch = (input, init) => {
    texts.push({ url: String(input), body: String(init?.body) })
    const headers = new Headers(init?.headers)
    if (server.history) {
      headers.set(HISTORY_HEADER, server.history)
    }
    return server.intake.fetch(input, { ...init, headers })
  }

  return {
    client: captureClient(location.origin, server.csrf, transport),
    manual: manualClient(location.origin, server.csrf, transport),
    texts,
  }
}

/** Requests to one route, in the order sent. */
function sent(server: AppServer, method: string, path: string): FakeRequest[] {
  return server.intake.requests.filter(
    (request) => request.method === method && request.path === path,
  )
}

const batchSummary = (read: typeof fixture) => ({
  id: read.id,
  source_id: read.source_id,
  title: read.title,
  revision: read.revision,
  archived: read.archived,
  updated_at: read.updated_at,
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

test('app-wide activity navigation preserves the dirty editor instance; explicit discard releases navigation', async () => {
  history.replaceState(null, '', `#${batchId}/batch`)
  appServer({ conflict: true })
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

  appServer({
    gate: new Promise<void>((resolve) => {
      release = resolve
    }),
  })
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
  appServer()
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
      batch={nextCapture(fixture, { events: 1, batch: 1, lots: { [lotId]: 1 } }, (read) => ({
        ...read,
        lots: [{ ...read.lots[0], label: 'Other saved label' }],
      }))}
      {...props}
    />,
  )
  expect(label).toHaveValue('My retained draft')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Quantity mode' }), 'unknown')
  await pickOption(user, 'Location selection', 'Explicitly clear')
  await user.click(screen.getByRole('button', { name: 'Save human changes' }))
  await waitFor(() =>
    expect(edit).toHaveBeenCalledWith(
      {
        kind: 'lot',
        id: lotId,
        label: 'My retained draft',
        quantity: { mode: 'unknown' },
        location: { mode: 'clear' },
      },
      undefined,
      undefined,
      expect.any(Function),
    ),
  )
})

test('new batch form retains payload and delivery key after an uncertain acknowledgement', async () => {
  const user = userEvent.setup()
  const server = appServer()
  server.on('GET /api/v1/batches', () => ({
    batches: [batchSummary(retitled(fixture, 'Existing retained batch'))],
    truncated: false,
  }))
  server.on('POST /api/v1/batches', () => networkFailure('connection_lost'))
  const { client } = clients(server)

  const creates = () =>
    sent(server, 'POST', '/api/v1/batches').map((request) => ({
      body: request.body,
      key: request.headers.get('Idempotency-Key'),
    }))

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
  await waitFor(() => expect(creates()).toHaveLength(2))
  expect(creates()[0].key).toBeTruthy()
  expect(creates()[1]).toEqual(creates()[0])
  expect(creates()[0].body).toEqual({ title: 'Original bag', note: 'Keep this note' })
  await user.click(screen.getByRole('button', { name: 'Discard new batch input' }))
  expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  await user.click(screen.getByRole('button', { name: 'New batch' }))
  await user.type(screen.getByRole('textbox', { name: 'Batch title' }), 'Original bag')
  await user.type(screen.getByRole('textbox', { name: 'Human note' }), 'Keep this note')
  await user.click(screen.getByRole('button', { name: 'Create retained batch' }))
  await waitFor(() => expect(creates()).toHaveLength(3))
  expect(creates()[2]).toEqual(creates()[0])
})

test('a refreshed query cache cannot replace Capture input or its accepted edit revision', async () => {
  const cache = createServerQueryClient()
  const server = appServer()
  // Another client saves a new title just after the page's first read.
  server.on('GET /api/v1/batches/{id}', () => {
    const read = server.batch
    server.batch = retitled(fixture, 'New server title')
    return read
  })
  const { client, manual } = clients(server)

  const edits = () =>
    sent(server, 'POST', `/api/v1/batches/${batchId}/edits`).map((request) => request.body)

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ServerStateProvider scope={fixtureScope} client={cache}>
        {children}
      </ServerStateProvider>
    )
  }

  const user = fakeTime()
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
  await pastDebounce()
  await screen.findByText(/another change was saved first/)
  expect(edits()).toEqual([
    expect.objectContaining({
      expected_revision: '9007199254740993',
      change: expect.objectContaining({
        kind: 'batch_settings',
        settings: { title: expect.objectContaining({ value: 'Keep my human draft' }) },
      }),
    }),
  ])
  expect(screen.getByLabelText('Batch title')).toHaveValue('Keep my human draft')
})

test('an unavailable bootstrap refresh within the same scope preserves the mounted human draft', async () => {
  const cache = createServerQueryClient()
  let bootstrapAvailable = true
  const server = appServer()
  server.on('GET /api/v1/bootstrap', (request) =>
    bootstrapAvailable
      ? bootstrapFor(request.history, { ...server.identity, csrf_token: server.csrf })
      : networkFailure('owned_bootstrap_unavailable'),
  )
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
  await screen.findByText(/Showing the last context/)
  expect(screen.getByLabelText('Batch title')).toHaveValue('Keep this draft while offline')
})

test('a batch-list refresh cannot unmount an automatically opened form with human input', async () => {
  const cache = createServerQueryClient()
  const server = appServer()
  // The list is empty at first; a batch is created elsewhere before the refresh.
  server.on('GET /api/v1/batches', () => ({
    batches: sent(server, 'GET', '/api/v1/batches').length === 1 ? [] : [batchSummary(fixture)],
    truncated: false,
  }))
  const { client } = clients(server)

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
  expect(sent(server, 'GET', '/api/v1/batches')).toHaveLength(2)
})

test('following an inbox workflow filter opens Review through the actual App router', async () => {
  appServer()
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
  const user = fakeTime()
  const server = appServer()
  server.on('POST /api/v1/batches/{id}/edits', () => networkFailure('acknowledgement_lost'))
  const { client, manual, texts } = clients(server)

  // The bytes sent, not only what they parse to, so a retry must repeat the same serialization.
  const edits = `/api/v1/batches/${batchId}/edits`

  const requests = () => {
    const bodies = texts.filter(({ url }) => new URL(url).pathname === edits)
    return sent(server, 'POST', edits).map((request, index) => ({
      body: request.body,
      text: bodies[index]?.body,
      key: request.headers.get('Idempotency-Key'),
    }))
  }

  const dirty = vi.fn()
  render(
    <Batch id={batchId} route={batchId} client={client} manual={manual} onDirtyChange={dirty} />,
  )
  const title = await screen.findByLabelText('Batch title')
  await user.type(title, ' draft')
  await waitFor(() => expect(requests()).toHaveLength(1))
  await screen.findByText(/Save not confirmed/)
  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await waitFor(() => expect(requests()).toHaveLength(2))
  expect(requests()[0].key).toBeTruthy()
  expect(JSON.parse(requests()[0].text!)).toEqual(requests()[0].body)
  expect(requests()[1]).toEqual(requests()[0])
  await user.type(title, ' changed')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(700)
  })
  expect(requests()).toHaveLength(2)
  expect(title).toHaveValue('Separate packets draft changed')
  expect(dirty).toHaveBeenLastCalledWith(true)
  await user.click(screen.getByRole('button', { name: 'Reload saved values and discard my edits' }))
  await waitFor(() => expect(screen.getByLabelText('Batch title')).toHaveValue('Separate packets'))
  await user.type(screen.getByLabelText('Batch title'), ' new intent')
  await waitFor(() => expect(requests()).toHaveLength(3))
  expect(requests()[2].key).not.toBe(requests()[0].key)
})

test('legacy Capture subject links open the same subject in Review', async () => {
  const { client, manual } = clients(appServer())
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
        manual={manual}
        onDirtyChange={vi.fn()}
      />,
    )
    await waitFor(() => expect(location.hash).toBe(expected))
    view.unmount()
  }
})

test('old approval, results, review and processing links redirect with their query intact', async () => {
  const { client, manual } = clients(appServer())
  const preparation = '70000000-0000-4000-8000-000000000007'
  for (const [legacy, expected] of [
    [`approve/${preparation}?view=all`, `changes/ready/${preparation}?view=all`],
    ['results', 'changes/added'],
    [`review/${lotId}?source=S&version=V&page=2`, `review/lots/${lotId}?source=S&version=V&page=2`],
    ['processing', 'processing/overview'],
  ]) {
    history.replaceState(null, '', `#${batchId}/${legacy}`)
    const view = render(
      <Batch
        id={batchId}
        route={`${batchId}/${legacy}`}
        client={client}
        manual={manual}
        onDirtyChange={vi.fn()}
      />,
    )
    await waitFor(() => expect(location.hash).toBe(`#${batchId}/${expected}`))
    view.unmount()
  }
})

/** A prepared import of the shared batch's one lot into an existing Part. */
function preparation(id: string): ManualPreviewDto {
  const [lot] = fixture.lots
  return {
    id,
    batch_id: batchId,
    selected_lot_ids: [lot.id],
    remaining_lot_ids: [],
    plan_sha256: 'a'.repeat(64),
    review_fingerprint: 'b'.repeat(64),
    target_revision: fixture.revision,
    capability: 'owned-fake-effects/5',
    effects: [
      {
        lot_id: lot.id,
        lot_label: lot.label,
        part_label: 'Shared resistor',
        quantity: '1',
        location_id: null,
        location_label: '',
        contribution_key: lot.contribution_key,
        barcode: '',
        part_id: '29',
      },
    ],
  }
}

test('Changes returns to the preparation last shown across other tabs, without a history entry', async () => {
  const shown = '70000000-0000-4000-8000-000000000007'
  const newer = '70000000-0000-4000-8000-000000000008'
  const server = appServer()
  server.on('GET /api/v1/batches/{id}/manual', () => ({
    ...manualWorkspace(server.batch),
    preparations: [newer, shown].map((id) => preparation(id)),
  }))
  const { client, manual } = clients(server)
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
