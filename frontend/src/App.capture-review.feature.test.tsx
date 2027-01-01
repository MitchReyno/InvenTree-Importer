import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { captureClient, manualClient } from '@invimport/contracts/client'
import { Batch } from './components/batches/Batch'
import { render } from './test/render'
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
import type { CaptureEditDto, CaptureSnapshotDto, FieldAnswerDto } from '@invimport/contracts'
import {
  DEFAULT_DECISION_SETTINGS,
  editedManufacturer,
  manufacturersNamed,
  projectRecords,
} from '@invimport/contracts'
import {
  captureSnapshot,
  examineFacts,
  nextCapture,
  processingJob,
  processingSnapshot,
  testId,
} from '@invimport/contracts/testing'
import { agentSettings } from './test/agent-settings'
import { sessionList } from './test/agent-sessions'
import { builtinModelCatalog } from './test/model-catalog'
import { fail, type FakeRequest } from './test/fake-intake'
import { pickOption } from './test/picker'
import { captureFrom } from './test/capture-history'
import {
  appServer,
  batchId,
  partId,
  lotId,
  fixture,
  editedRead,
  inboxWorkflow,
  inboxWorkflowOf,
  manualWorkspace,
  retitled,
  warmUpBatchRoute,
  type AppServer,
} from './test/app-feature'

/** The capture and manual clients a page gets, sending to the fake server. */
function clientsOf(server: AppServer) {
  return {
    client: captureClient(location.origin, server.csrf, server.intake.fetch),
    manual: manualClient(location.origin, server.csrf, server.intake.fetch),
  }
}

/** Serves `read` as the batch; a test's own edits route records what is sent. */
function batchServer(read: CaptureSnapshotDto = fixture) {
  const server = appServer()
  server.batch = read
  return server
}

// Pre-transform lazy route modules before tests so parallel-suite load does not trigger 1s findBy timeouts.
beforeAll(async () => {
  await Promise.all([
    import('./components/settings/Settings'),
    import('./components/agents/AgentSessions'),
    import('./components/processing/ProcessingStage'),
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
    return (
      <BatchCommandsProvider value={batchCommands({ observe: vi.fn(async () => null) })}>
        <CaptureEditor
          batch={fixture}
          selected={lotId}
          frozen={false}
          onDirty={vi.fn()}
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
  expect(edit).toHaveBeenCalledWith(
    { kind: 'lot', id: lotId, quantity: { mode: 'set', value: '9999999999999.999999' } },
    undefined,
    undefined,
    expect.any(Function),
  )
})

test('refresh URL resumes server batch and a 412 preserves local inputs while showing current saved values', async () => {
  location.hash = batchId
  const sent: unknown[] = []
  const server = appServer()
  server.on('GET /api/v1/activity', () => ({ runs: [], truncated: false }))
  // Another client saves first, so the server refuses this page's edit as stale.
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    sent.push(request.body)
    server.batch = retitled(fixture, 'Other client saved')
    return fail(
      412,
      'revision_conflict',
      'refresh',
      'Another client saved first. Your unsaved input has not been applied.',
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
  const server = batchServer(editedRead(fixture, (read) => ({ ...read, archived: true })))
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    sent.push(request.body)
    server.batch = editedRead(server.batch, (read) => ({ ...read, archived: false }))
    return server.batch
  })
  const { client, manual } = clientsOf(server)
  history.replaceState(null, '', `#${batchId}/capture`)
  render(
    <Batch
      id={batchId}
      route={`${batchId}/capture`}
      client={client}
      manual={manual}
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
  const server = appServer()
  server.on('GET /api/v1/activity', () => ({ runs: [], truncated: false }))
  const summary = {
    id: batchId,
    source_id: fixture.source_id,
    title: fixture.title,
    revision: fixture.revision,
    archived: false,
    updated_at: fixture.updated_at,
  }

  // Created later, so listed first: the server lists the newest update first
  // (`listCaptureBatches` in `capture/capture.service.ts`).
  let created: typeof summary | undefined

  const retained = (query: URLSearchParams) =>
    [
      ...(created ? [created] : []),
      summary,
      {
        ...summary,
        id: 'b0000000-0000-4000-8000-00000000000b',
        source_id: 'b1000000-0000-4000-8000-00000000000b',
        title: 'Archived packet',
        archived: true,
      },
    ].filter((batch) => query.get('archived') === 'include' || !batch.archived)

  server.on('GET /api/v1/inbox/identities', (request) => ({
    batches: retained(request.query),
    truncated: false,
  }))
  server.on('GET /api/v1/batches', (request) => ({
    batches: retained(request.query),
    truncated: false,
  }))
  server.on('GET /api/v1/inbox', (request) => ({
    batches: retained(request.query).map((batch) => ({
      ...batch,
      workflow: batch === created ? inboxWorkflowOf(server.batch) : inboxWorkflow,
    })),
    truncated: false,
  }))
  // The server creates a fresh batch, source and stream with the submitted title and note
  // (`create` in `intake-server/src/capture/capture.service.ts`).
  const createdId = 'c1000000-0000-4000-8000-00000000000c'
  server.on('POST /api/v1/batches', (request) => {
    sent.push(request.body)
    const { title, note } = request.body as { title: string; note: string }
    server.batch = captureFrom(
      {
        id: createdId,
        source_id: 'c2000000-0000-4000-8000-00000000000c',
        actor_id: fixture.actor_id,
        target_context_id: fixture.target_context_id,
        stream_id: 'c3000000-0000-4000-8000-00000000000c',
        start: Date.UTC(2026, 10, 2, 9),
      },
      [{ kind: 'create', title, note }],
    )
    const { source_id, revision, archived, updated_at } = server.batch
    created = { id: createdId, source_id, title, revision, archived, updated_at }
    return server.batch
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
  expect(location.hash).toContain(createdId)
  expect(sent).toEqual([
    { title: 'New manually counted bag', note: 'Counted at the bench, not inferred.' },
  ])
})

test('a locally refused lot context in the Review editor remains correctable before any delivery intent', async () => {
  const user = userEvent.setup()
  const edits: unknown[] = []

  const server = batchServer()
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    edits.push(request.body)
    server.batch = editedRead(server.batch, (read) => read)
    return server.batch
  })
  const { client, manual } = clientsOf(server)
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

  const server = batchServer()
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    edits.push({ body: request.body, key: request.headers.get('Idempotency-Key') })
    if (edits.length === 1) {
      // The repository names the stock fields that changed (`capture/routes.ts`).
      const refused = fail(409, 'stock_field_changed', 'refresh', 'stock_field_changed')
      return { ...refused, body: { ...(refused.body as object), fields: ['tags'] } }
    }
    server.batch = editedRead(server.batch, (read) => read)
    return server.batch
  })
  const { client, manual } = clientsOf(server)
  const route = `${batchId}/review/lots/${lotId}?edit=${lotId}`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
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
  const { client, manual } = clientsOf(batchServer())
  const route = `${batchId}/review/lots`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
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
  const { client, manual } = clientsOf(batchServer())
  const route = `${batchId}/review/lots/${lotId}`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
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
  // The batch was given its Part and never a lot.
  const created = captureSnapshot({
    id: batchId,
    source_id: fixture.source_id,
    title: fixture.title,
    actor_id: fixture.actor_id,
    target_context_id: fixture.target_context_id,
    cursor: { stream_id: fixture.cursor.stream_id, sequence: '1' },
  })
  const unlinked = nextCapture(created, { events: 1, batch: 1 }, (read) => ({
    ...read,
    parts: fixture.parts.map((part) => ({ ...part, revision: '1' })),
  }))
  const { client, manual } = clientsOf(batchServer(unlinked))
  const route = `${batchId}/review/lots`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
  )
  await user.click(
    await screen.findByRole('button', { name: 'Edit unlinked shared Part: Shared resistor' }),
  )
  expect(screen.getByRole('region', { name: 'Shared Part: Shared resistor' })).toBeVisible()
  expect(location.hash).toBe(`#${route}?edit=${partId}`)
})

test('a dirty Review subject editor fences sibling lot commands that would remount it', async () => {
  const user = userEvent.setup()
  const { client, manual } = clientsOf(batchServer())
  const route = `${batchId}/review/lots/${lotId}?edit=add_lot`
  history.replaceState(null, '', `#${route}`)
  render(
    <Batch id={batchId} route={route} client={client} manual={manual} onDirtyChange={vi.fn()} />,
  )
  const editor = await screen.findByRole('region', { name: 'Add a physical lot' })
  await user.click(await screen.findByRole('button', { name: 'Edit lot values' }))
  const quick = screen.getByRole('form', { name: 'Edit Packet A' })
  expect(within(quick).getByLabelText('Quantity')).toBeEnabled()
  await user.type(within(editor).getByLabelText('Lot label'), 'Packet C')
  expect(within(quick).getByLabelText('Quantity')).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add shared Part proposal' })).toBeDisabled()
})

/** The manufacturer of the batch's new Part, once it has one. */
function makerOf({ parts: [{ choice }] }: CaptureSnapshotDto) {
  return choice.mode === 'create' ? choice.spec.manufacturer : null
}

/** A lot asked for its quantity, which holds approval, or for its manufacturer, until answered. */
function askedQuantityServer(field: 'quantity' | 'manufacturer' = 'quantity') {
  const server = batchServer(
    editedRead(fixture, (read) => ({
      ...read,
      lots: [{ ...read.lots[0], quantity: { mode: 'inherit' as const } }],
    })),
  )
  const answers: unknown[] = []
  const refused: unknown[] = []
  /** The key of every answer sent. */
  const keys: (string | null)[] = []

  /** Agents publishing faster than an answer can be sent. */
  const moving = { on: false }
  /** A send that reaches the server but gets no usable reply. */
  const lost = { next: false, sends: [] as unknown[] }

  // A manufacturer's question ends once the Part has one.
  const answered = () =>
    field === 'manufacturer' ? makerOf(server.batch) !== null : answers.length > 0

  // By the default settings, a quantity not known holds approval, and a manufacturer read with low
  // confidence is used and only asked about (`valueOutcome` and `askedLines` in contracts).
  const holds = field === 'quantity'
  const line = holds ? 'holds_approval' : 'question'

  const message = 'Answer the question about this lot’s quantity before approving it.'
  server.on('GET /api/v1/batches/{id}/manual', () => {
    const workspace = manualWorkspace(server.batch)
    const issue = { code: 'field_unanswered', message, lot_id: lotId, run_id: null }
    return {
      ...workspace,
      lots: workspace.lots.map((lot) => ({ ...lot, issues: holds && !answered() ? [issue] : [] })),
    }
  })
  server.on('GET /api/v1/batches/{id}/records', () => {
    const read = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: server.batch,
      processing: processingSnapshot(server.batch),
      lotGroups: null,
    })
    return {
      ...read,
      records: read.records.map((record) =>
        record.type === 'stock_item' && !answered()
          ? { ...record, asked: [{ field, line }] }
          : record,
      ),
    }
  })
  server.on('GET /api/v1/batches/{id}/field-questions', () => ({
    batch_id: batchId,
    capture_revision: server.batch.revision,
    questions: answered()
      ? []
      : [
          {
            lot_id: lotId,
            field: 'quantity',
            prompt: 'Is it a full bag of 50?',
            step: {
              id: 'quantity',
              prompt: 'Is it a full bag of 50?',
              assumption: 'Approval waits for the answer.',
              answer: {
                kind: 'choice',
                options: [
                  { id: '0', label: '50' },
                  { id: '1', label: '45' },
                ],
                other: true,
              },
            },
            basis: 'a'.repeat(64),
          },
        ],
  }))
  server.on('POST /api/v1/batches/{id}/field-answers', (request) => {
    const answer = request.body as FieldAnswerDto
    keys.push(request.headers.get('Idempotency-Key'))
    // An older revision is refused before anything is applied (`capture/capture.service.ts`).
    if (moving.on || answer.expected_capture_revision !== server.batch.revision) {
      refused.push(answer)
      return fail(412, 'revision_conflict', 'refresh')
    }
    if (lost.next) {
      lost.next = false
      lost.sends.push(answer)
      return fail(500, 'internal_error', 'none')
    }
    answers.push(answer)
    server.batch = nextCapture(
      server.batch,
      { events: 1, batch: 1, lots: { [lotId]: 1 } },
      (read) => ({
        ...read,
        lots: [{ ...read.lots[0], quantity: { mode: 'set' as const, value: '45' } }],
      }),
    )
    return server.batch
  })
  return { server, answers, refused, keys, moving, lost }
}

test('a proposed value replaced before it was confirmed saves nothing, and the new one can be', async () => {
  const user = userEvent.setup()
  const server = batchServer(
    editedRead(fixture, (read) => ({
      ...read,
      lots: [{ ...read.lots[0], quantity: { mode: 'inherit' as const } }],
    })),
  )
  let estimate = '45'

  const change = () => ({
    kind: 'lot' as const,
    id: lotId,
    quantity: { mode: 'set' as const, value: estimate },
  })

  server.on('GET /api/v1/batches/{id}/records', () => {
    const read = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture: server.batch,
      processing: processingSnapshot(server.batch),
      lotGroups: null,
    })
    const value = {
      field: 'quantity' as const,
      label: 'Quantity',
      value: estimate,
      step: 'examine' as const,
      state: 'proposed' as const,
      confirm: change(),
    }
    return {
      ...read,
      records: read.records.map((record) =>
        record.type === 'stock_item' && server.batch.lots[0].quantity.mode === 'inherit'
          ? { ...record, proposed_values: [value] }
          : record,
      ),
    }
  })
  const sent: CaptureEditDto[] = []
  // As `checkProposed` refuses it (intake-server/src/records/reader.service.ts).
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    const edit = request.body as CaptureEditDto
    sent.push(edit)
    // Examine published again just before, and the page hasn't heard.
    estimate = '50'
    if (JSON.stringify(edit.change) !== JSON.stringify(change())) {
      return fail(409, 'proposal_changed', 'refresh')
    }
    server.batch = nextCapture(
      server.batch,
      { events: 1, batch: 1, lots: { [lotId]: 1 } },
      (read) => ({ ...read, lots: [{ ...read.lots[0], quantity: change().quantity }] }),
    )
    return server.batch
  })

  location.hash = `${batchId}/review/records/stock_item/${lotId}`
  render(<App />)

  const confirm = () => user.click(screen.getByRole('button', { name: 'Confirm' }))

  await screen.findByRole('listitem', { name: 'Quantity: 45' })
  await confirm()
  expect(await screen.findByText(/propose here changed since it was shown/)).toBeVisible()
  await screen.findByRole('listitem', { name: 'Quantity: 50' })
  await confirm()
  await waitFor(() => expect(server.batch.lots[0].quantity).toEqual(change().quantity))
  expect(sent.map((edit) => edit.confirms_proposed)).toEqual([true, true])
})

test('an unsure quantity is asked in Changes, answered on its record, and is then the operator’s', async () => {
  const user = userEvent.setup()
  const { answers } = askedQuantityServer()

  location.hash = `${batchId}/changes`
  render(<App />)
  expect(await screen.findByText('1 lot can’t be approved yet')).toBeVisible()
  await user.click(
    within(screen.getByRole('region', { name: 'Packet A' })).getByRole('link', { name: 'Answer' }),
  )
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity\. Holds approval/ }))
  await user.click(screen.getByRole('button', { name: '45' }))
  const quantity = await screen.findByRole('row', { name: 'Quantity as saved' })
  await waitFor(() => expect(within(quantity).getByText('45')).toBeVisible())
  expect(within(quantity).getByRole('button', { name: /You/ })).toBeVisible()
  expect(screen.queryByText('Holds approval')).not.toBeInTheDocument()
  expect(answers).toEqual([
    expect.objectContaining({ field: 'quantity', answer: { kind: 'choice', option_id: '1' } }),
  ])
})

test('Review’s questions filter keeps a lot whose only question is about a field', async () => {
  askedQuantityServer()

  location.hash = `${batchId}/review/lots?filter=needs_answer`
  render(<App />)
  expect(await screen.findByRole('checkbox', { name: 'Select Packet A' })).toBeVisible()
})

/** Gives the batch's new Part a category and no manufacturer, and asks who made it until it has one. */
function askIdentity(server: ReturnType<typeof batchServer>) {
  const reference = <M extends 'category' | 'company'>(n: number, model: M, pk: string) => ({
    observation_id: testId('e', n),
    target_context_id: fixture.target_context_id,
    model,
    pk,
  })

  const read = (
    n: number,
    model: 'category' | 'company',
    pk: string,
    label: string,
  ): CaptureSnapshotDto['observations'][number] => ({
    id: testId('e', n),
    model,
    pk,
    label,
    target_context_id: fixture.target_context_id,
    observed_at: '2026-11-02T00:00:00.000Z',
    mapping:
      model === 'company' ? { kind: model, manufacturer: true, supplier: false } : { kind: model },
  })

  const spec = {
    name: 'Red LED',
    category: reference(1, 'category', '5'),
    parameters: [],
    manufacturer: null,
    supplier: null,
    tags: [],
  }
  // Two reads and the Part's spec.
  server.batch = nextCapture(
    server.batch,
    { events: 3, batch: 1, parts: { [partId]: 1 } },
    (batch) => ({
      ...batch,
      parts: batch.parts.map((part) => ({
        ...part,
        choice: {
          mode: 'create' as const,
          spec,
        },
      })),
      observations: [read(1, 'category', '5', 'LEDs'), read(2, 'company', '61', 'Lite-On')],
    }),
  )
  const basis = 'a'.repeat(64)

  const saved = () => makerOf(server.batch)

  server.on('GET /api/v1/batches/{id}/field-questions', () => ({
    batch_id: batchId,
    capture_revision: server.batch.revision,
    questions: saved()
      ? []
      : [
          {
            lot_id: lotId,
            field: 'manufacturer',
            prompt: 'Who made it?',
            step: {
              id: 'manufacturer',
              prompt: 'Who made it?',
              assumption: 'Held until answered.',
              answer: { kind: 'text' },
            },
            identity: { options: [], mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' },
            basis,
          },
        ],
  }))

  return { read, reference, spec, basis, saved }
}

test.each([
  ['', false],
  [', and moved the batch on,', true],
])(
  'an identity answer whose manufacturer another session just read%s asks which one it is',
  async (_name, moved) => {
    const user = userEvent.setup()
    const { server } = examinedServer('manufacturer')

    const { read, reference, spec, basis, saved } = askIdentity(server)
    const sent: CaptureEditDto[] = []
    // As `lockCaptureForEdit` and `checkNamedCompany` take or refuse it
    // (intake-server/src/capture/capture.service.ts).
    server.on('POST /api/v1/batches/{id}/edits', (request) => {
      const edit = request.body as CaptureEditDto
      sent.push(edit)
      if (edit.expected_revision !== server.batch.revision) {
        return fail(412, 'revision_conflict', 'refresh')
      }
      const company = editedManufacturer(edit.change)
      const mpn =
        edit.change.kind === 'record' && edit.change.operation.op === 'set_mpn'
          ? edit.change.operation.mpn
          : null
      const name = edit.field_basis?.manufacturer_name
      const named = name ? manufacturersNamed(server.batch, name) : []
      if (named.length > 1) {
        const refused = fail(409, 'company_ambiguous', 'none')
        const companies = named.map(({ pk, label }) => ({ pk, name: label }))
        return { ...refused, body: { ...(refused.body as object), companies } }
      }
      if (!company || !mpn) {
        throw new Error('only an identity is sent here')
      }
      server.batch = nextCapture(
        server.batch,
        { events: 1, batch: 1, parts: { [partId]: 1 } },
        (batch) => ({
          ...batch,
          parts: batch.parts.map((part) => ({
            ...part,
            choice: {
              mode: 'create' as const,
              spec: { ...spec, manufacturer: { company, mpn } },
            },
          })),
        }),
      )
      return server.batch
    })

    location.hash = `${batchId}/processing/examine`
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /^Answer Manufacturer/ }))
    await user.click(await screen.findByRole('button', { name: 'Check and answer' }))
    // Unsaved, so the page doesn't take the newer batch before the answer is sent.
    await user.type(screen.getByRole('textbox', { name: 'MPN' }), 'X')
    // A read is an event with no new revision (`observe`).
    server.batch = nextCapture(server.batch, { events: 1 }, (batch) => ({
      ...batch,
      observations: [...batch.observations, read(3, 'company', '62', 'LITE-ON')],
    }))
    if (moved) {
      server.batch = editedRead(server.batch, (batch) => batch)
    }
    await user.click(screen.getByRole('button', { name: 'Confirm identity' }))
    expect(await screen.findByText(/Lite-On \(#61\), LITE-ON \(#62\)/)).toBeVisible()
    expect(saved()).toBeNull()

    await pickOption(user, 'Which manufacturer', 'LITE-ON (#62)')
    await user.click(screen.getByRole('button', { name: 'Confirm identity' }))
    await waitFor(() =>
      expect(saved()).toEqual({ company: reference(3, 'company', '62'), mpn: 'LTST-C191KRKTX' }),
    )
    expect(sent[0].field_basis).toEqual({ lot_id: lotId, basis, manufacturer_name: 'Lite-On' })
    expect(sent.at(-1)!.field_basis).toEqual({ lot_id: lotId, basis, manufacturer_name: null })
    // Its question ends with it.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Confirm identity' })).toBeNull(),
    )
  },
)

function examinedServer(field?: 'manufacturer') {
  const { server, ...asked } = askedQuantityServer(field)
  const settings = agentSettings('7', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  server.on('GET /api/v1/agent-settings', () => settings)
  server.on('GET /api/v1/agents/models', () => builtinModelCatalog(settings))
  server.on('GET /api/v1/agent-sessions', () => sessionList())
  const facts = examineFacts({ subject_id: lotId })
  server.on('GET /api/v1/batches/{id}/processing', () =>
    processingSnapshot(server.batch, {
      jobs: [
        processingJob({
          subject_id: null,
          stage: 'examine',
          proposals: [{ id: testId('f', 1), message_id: testId('f', 2), value: facts }],
        }),
      ],
    }),
  )
  return { server, ...asked }
}

test.each([
  ['can then be changed', [401], /^(?!.*unconfirmed).*$/s, 2],
  ['after one with no answer stays as it was sent', [500, 401], /earlier save is unconfirmed/, 2],
])('an answer refused for access %s', async (_name, statuses, afterwards, sends) => {
  const user = userEvent.setup()
  const { server } = examinedServer()
  const left = [...statuses]
  let received = 0
  server.on('POST /api/v1/batches/{id}/field-answers', () => {
    received += 1
    return left.shift() === 500
      ? fail(500, 'internal_error', 'none')
      : fail(401, 'sign_in_required', 'none')
  })

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  const box = screen.getByRole('textbox', { name: 'Something else' })
  const save = screen.getByRole('button', { name: 'Save answer' })
  await user.type(box, '4')
  for (const status of statuses) {
    await user.click(save)
    expect(
      await screen.findByText(status === 500 ? /Save not confirmed/ : /Your session has ended/),
    ).toBeVisible()
  }
  await user.type(box, '8')
  await user.click(save)
  await waitFor(() => expect(document.body.textContent).toMatch(afterwards))
  await waitFor(() => expect(received).toBe(sends))
})

test('an answer typed in Processing › Examine stays when its question has changed', async () => {
  const user = userEvent.setup()
  const { server } = examinedServer()
  server.on('POST /api/v1/batches/{id}/field-answers', () =>
    fail(409, 'field_question_changed', 'refresh'),
  )

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '48')
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  expect(await screen.findByText(/The question changed since it was shown/)).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Something else' })).toHaveValue('48')
})

test('an answer given in Processing › Examine is saved though agents have moved the batch on', async () => {
  const user = userEvent.setup()
  const { server, answers, refused } = examinedServer()

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '48')
  // The page keeps its revision under the typed answer while an agent publishes.
  server.batch = editedRead(server.batch, (read) => read)
  const { revision } = server.batch
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  await waitFor(() =>
    expect(answers).toEqual([
      expect.objectContaining({ field: 'quantity', expected_capture_revision: revision }),
    ]),
  )
  expect(refused).toHaveLength(1)
  expect(screen.queryByText(/Another client saved first/)).toBeNull()
})

test('an answer the batch keeps outrunning is kept, and saves on another try', async () => {
  const user = userEvent.setup()
  const { answers, refused, moving } = examinedServer()
  moving.on = true

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '4')
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  expect(await screen.findByText(/What you entered is kept/)).toBeVisible()
  expect(refused).toHaveLength(4)
  expect(screen.getByRole('textbox', { name: 'Something else' })).toHaveValue('4')

  // Nothing is left unconfirmed, so a changed answer is a new save.
  moving.on = false
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '8')
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  await waitFor(() =>
    expect(answers).toEqual([expect.objectContaining({ answer: { kind: 'number', value: '48' } })]),
  )
})

test('an answer the batch outran isn’t called unconfirmed when the batch can’t be read again', async () => {
  const user = userEvent.setup()
  const { server, moving } = examinedServer()
  moving.on = true

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  server.on('GET /api/v1/batches/{id}', () => fail(500, 'internal_error', 'none'))
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '4')
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  expect(await screen.findByText(/so it was not applied. What you entered is kept/)).toBeVisible()
  expect(screen.queryByText(/Save not confirmed/)).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Something else' })).toHaveValue('4')
})

test('an answer sent again on a newer batch, then left unconfirmed, is retried as it was sent', async () => {
  const user = userEvent.setup()
  const { server, answers, lost } = examinedServer()

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity/ }))
  await user.type(screen.getByRole('textbox', { name: 'Something else' }), '48')
  server.batch = editedRead(server.batch, (read) => read)
  lost.next = true
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Save answer' }))
  await waitFor(() => expect(answers).toHaveLength(1))
  expect(lost.sends).toHaveLength(1)
  expect(answers[0]).toEqual(lost.sends[0])
  expect(screen.queryByText(/An earlier save is unconfirmed/)).toBeNull()
})

test('a choice left unconfirmed is retried once a live update has brought a newer batch', async () => {
  const user = userEvent.setup()
  const { server, answers, refused, keys, lost } = askedQuantityServer()

  location.hash = `${batchId}/changes`
  render(<App />)
  await user.click(
    within(await screen.findByRole('region', { name: 'Packet A' })).getByRole('link', {
      name: 'Answer',
    }),
  )
  await user.click(await screen.findByRole('button', { name: /^Answer Quantity\. Holds approval/ }))
  lost.next = true
  await user.click(screen.getByRole('button', { name: '45' }))
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()

  server.batch = nextCapture(
    server.batch,
    { events: 1, batch: 1, lots: { [lotId]: 1 } },
    (read) => ({ ...read, lots: [{ ...read.lots[0], label: 'Packet A, renamed' }] }),
  )
  act(() => void window.dispatchEvent(new Event('focus')))
  expect((await screen.findAllByText(/Packet A, renamed/)).length).toBeGreaterThan(0)

  await user.click(await screen.findByRole('button', { name: '45' }))
  await waitFor(() => expect(answers).toHaveLength(1))
  // Sent first as it was, in case that one was saved after all.
  expect(refused).toEqual(lost.sends)
  // Under the same key, then a new one once it is known not to have been saved.
  expect(keys).toEqual([expect.any(String), keys[0], expect.any(String)])
  expect(keys[2]).not.toBe(keys[0])
  expect(screen.queryByText(/An earlier save is unconfirmed/)).toBeNull()
})

test('an identity left unconfirmed is retried unchanged, though its new manufacturer is planned again', async () => {
  const user = userEvent.setup()
  const { server } = examinedServer('manufacturer')
  askIdentity(server)
  const sent: FakeRequest[] = []
  server.on('POST /api/v1/batches/{id}/edits', (request) => {
    sent.push(request)
    return fail(500, 'internal_error', 'none')
  })

  location.hash = `${batchId}/processing/examine`
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /^Answer Manufacturer/ }))
  await user.click(await screen.findByRole('button', { name: 'Check and answer' }))
  const maker = screen.getByRole('textbox', { name: 'Manufacturer' })
  await user.clear(maker)
  await user.type(maker, 'Kingbright')

  const confirm = () => user.click(screen.getByRole('button', { name: 'Confirm identity' }))

  await confirm()
  expect(await screen.findByText(/Save not confirmed/)).toBeVisible()
  await confirm()
  await waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1].body).toEqual(sent[0].body)
  const key = sent[0].headers.get('Idempotency-Key')
  expect(key).toEqual(expect.any(String))
  expect(sent[1].headers.get('Idempotency-Key')).toBe(key)

  // Another answer is not a retry of that one.
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'MPN' })).toBeEnabled())
  await user.type(screen.getByRole('textbox', { name: 'MPN' }), 'X')
  await confirm()
  expect(await screen.findByText(/An earlier save is unconfirmed/)).toBeVisible()
  expect(sent).toHaveLength(2)
})
