import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { fixtureHistory, render } from './test/render'
import { clearUnsavedDrafts } from './lifecycle/unsaved-drafts'
import { clearPending } from './processing/pending-messages'
import { clearPendingSends } from './processing/pending-sends'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import App from './App'
import { CaptureEditor } from './components/capture/CaptureEditor'
import { CaptureWorkspace } from './components/capture/CaptureWorkspace'
import { BatchCommandsProvider } from './context'
import { batchCommands } from './test/batch-commands'
import { snapshots } from './queries/snapshots'
import {
  batchId,
  partId,
  lotId,
  fixture,
  inboxWorkflow,
  response,
  headerRead,
  bootstrapRead,
  notFound,
  warmUpBatchRoute,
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
        stock_defaults: {
          batch: { mode: 'unset' },
          tags: { mode: 'unset' },
          packaging: { mode: 'unset' },
          currency: { mode: 'unset' },
          base: {
            batch: { mode: 'unset' },
            tags: { mode: 'unset' },
            packaging: { mode: 'unset' },
            currency: { mode: 'unset' },
          },
        },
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

test('a stock refusal from the server applies nothing, so a corrected edit is sent afresh', async () => {
  const user = userEvent.setup()
  const edits: { body: unknown; key: string | null }[] = []

  const transport: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/edits')) {
      edits.push({
        body: JSON.parse(String(init?.body)),
        key: new Headers(init?.headers).get('Idempotency-Key'),
      })
      if (edits.length === 1) {
        return response(
          {
            code: 'stock_field_changed',
            message: 'stock_field_changed',
            recovery: 'refresh',
            correlation_id: 'c1',
            fields: ['tags'],
          },
          409,
        )
      }
      return response({ ...fixture, revision: '9007199254740994' })
    }
    return response(fixture)
  }

  const client = captureClient(location.origin, 'a'.repeat(64), transport)
  const route = `${batchId}/review/lots/${lotId}?edit=${lotId}`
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
  const lot = await screen.findByRole('region', { name: 'Lot: Packet A' })
  await user.selectOptions(within(lot).getByLabelText('Capture tags mode'), 'set')
  const tags = within(lot).getByLabelText(/^Capture tags \(one per line\)/)
  await user.type(tags, 'first\n')
  await user.click(within(lot).getByRole('button', { name: 'Save human changes' }))
  await screen.findByText(/A stock detail was saved since you started editing it/)
  expect(screen.queryByText(/Save not confirmed/)).toBeNull()
  await user.clear(tags)
  await user.type(tags, 'second\n')
  await user.click(within(lot).getByRole('button', { name: 'Save human changes' }))
  await waitFor(() => expect(edits).toHaveLength(2))
  expect(edits[1].key).not.toBe(edits[0].key)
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
