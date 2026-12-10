import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import {
  validate,
  type BatchAttentionDto,
  type CaptureSnapshotDto,
  type ManualWorkspaceDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import type { Client } from '#/capture/client'
import type { ManualClient } from '#/manual/types'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { snapshots } from '#/queries/snapshots'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

const batchId = '10000000-0000-4000-8000-000000000001'
const lotId = '20000000-0000-4000-8000-000000000002'
const jobId = '30000000-0000-4000-8000-000000000003'
const attemptId = '40000000-0000-4000-8000-000000000004'
const questionId = '50000000-0000-4000-8000-000000000005'
const noteId = '80000000-0000-4000-8000-000000000008'
const cursor = { stream_id: 'b0000000-0000-4000-8000-000000000002', sequence: '8' }

const saved: CaptureSnapshotDto = {
  id: batchId,
  source_id: '90000000-0000-4000-8000-000000000009',
  title: 'Counted reels',
  revision: '8',
  archived: false,
  updated_at: '2026-11-02T00:00:00Z',
  actor_id: fixtureScope.actorId,
  target_context_id: fixtureScope.targetContextId,
  defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } },
  parts: [],
  notes: [
    {
      id: noteId,
      subject_id: lotId,
      text: 'Reel label says 40 pcs.',
      actor_id: fixtureScope.actorId,
      created_at: '2026-11-02T00:00:00Z',
      producer: 'human',
    },
  ],
  observations: [],
  lots: [
    {
      id: lotId,
      label: 'Reel A',
      revision: '3',
      contribution_key: 'a0000000-0000-4000-8000-000000000001',
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
  cursor,
}
const answered: CaptureSnapshotDto = {
  ...saved,
  revision: '9',
  lots: [{ ...saved.lots[0], revision: '4', quantity: { mode: 'set', value: '37' } }],
}

const job: ProcessingSnapshotDto['jobs'][number] = {
  id: jobId,
  subject_id: lotId,
  stage: 'research',
  revision: '2',
  state: 'ready',
  attempt_id: attemptId,
  input_sha256: 'a'.repeat(64),
  attempt_number: '1',
  qualification: 'fixture_only',
  proposals: [],
  questions: [],
}

/** A finished Research job whose candidate estimates Reel A's quantity. */
const estimated: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor,
  jobs: [
    {
      ...job,
      proposals: [
        {
          id: '60000000-0000-4000-8000-000000000006',
          message_id: '70000000-0000-4000-8000-000000000007',
          value: {
            schema_version: 'bench-intake-proposal/4',
            subject_id: lotId,
            summary: 'Reel label reads 40 pieces',
            sources: [{ kind: 'note', note_id: noteId, text_sha256: 'b'.repeat(64) }],
            quantity: { value: '40', status: 'estimated' },
          },
        },
      ],
    },
  ],
}

/** An Examine job asking how many Reel A holds. */
const asking: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor,
  jobs: [
    {
      ...job,
      stage: 'examine',
      state: 'waiting_for_user',
      questions: [
        {
          id: questionId,
          job_id: jobId,
          attempt_id: attemptId,
          input_sha256: 'a'.repeat(64),
          revision: '1',
          state: 'open',
          subject_id: lotId,
          spec: { kind: 'quantity', prompt: 'How many are on Reel A?', reason: 'Label is torn.' },
        },
      ],
    },
  ],
}

/** A finished Research job for Reel A, as the session snapshot keeps it. */
const researched: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor,
  jobs: [job],
}

const workspace: ManualWorkspaceDto = {
  batch_id: batchId,
  revision: '8',
  supported: true,
  capability: 'owned-fake-stock/1',
  lots: [{ lot_id: lotId, reviewed: false, issues: [] }],
  runs: [],
  preparations: [],
  preparations_truncated: false,
  cursor,
}

const idleStep = {
  questions: 0,
  failed: 0,
  jobs: 0,
  ready: 0,
  running: 0,
  waiting: 0,
  queued: 0,
  ready_lots: 0,
}

function attentionAt(revision: string, title: string): BatchAttentionDto {
  return {
    batch_id: batchId,
    revision,
    processing: {
      questions: 0,
      failed: 0,
      running: 0,
      lots: 1,
      paused: false,
      steps: { examine: idleStep, research: idleStep, images: idleStep, inventory: idleStep },
    },
    review: { to_check: 0, changed_after_review: 1, needs_answer: 0, to_decide: 0, records: 0 },
    changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
    items: [
      {
        key: `changed:${lotId}`,
        group: 'changed_lot',
        tab: 'review',
        title,
        detail: 'Changed since it was reviewed',
        route: `${batchId}/review/lots/${lotId}`,
      },
    ],
    items_truncated: false,
  }
}

const attentionBefore = attentionAt('8', 'Reel A before the answer')
const attentionAfter = attentionAt('9', 'Reel A after the answer')

let cache: QueryClient

function processingClient(read: ProcessingClient['read']) {
  return {
    read: vi.fn(read),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn(async () => ({
      answer_id: 'c0000000-0000-4000-8000-000000000003',
      question_id: questionId,
      attempt_id: attemptId,
      capture_revision: '9',
      command_id: 'd0000000-0000-4000-8000-000000000004',
    })),
  } satisfies ProcessingClient
}

function manualClient(): ManualClient {
  return {
    workspace: vi.fn(async () => workspace),
    activity: vi.fn(async () => ({ runs: [], truncated: false })),
  } as unknown as ManualClient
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

beforeAll(() => {
  validate('CaptureSnapshot', saved)
  validate('CaptureSnapshot', answered)
  validate('ProcessingSnapshot', estimated)
  validate('ProcessingSnapshot', asking)
  validate('ProcessingSnapshot', researched)
  validate('ManualWorkspace', workspace)
  validate('BatchAttention', attentionBefore)
  validate('BatchAttention', attentionAfter)
})

beforeEach(() => {
  snapshots.clear()
  sessionStorage.clear()
  cache = createServerQueryClient()
})

afterEach(() => {
  snapshots.clear()
  sessionStorage.clear()
})

test('Review’s candidate can’t be accepted while Processing is read again, and can once the read lands', async () => {
  const refresh = deferred<ProcessingSnapshotDto>()
  // Every read after the first is held until the test lets the refresh land.
  const processing = processingClient(async () => estimated)
  processing.read.mockResolvedValueOnce(estimated).mockImplementation(() => refresh.promise)
  render(
    <Batch
      id={batchId}
      client={{ read: vi.fn(async () => saved) } as unknown as Client}
      manual={manualClient()}
      route={`${batchId}/review/lots/${lotId}`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing } },
  )
  const accept = 'Use estimated quantity 40 for Reel A'
  expect(await screen.findByRole('button', { name: accept })).toBeEnabled()

  await act(async () => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', batchId) })
  })
  await waitFor(() => expect(processing.read.mock.calls.length).toBeGreaterThan(1))
  expect(screen.queryByRole('button', { name: accept })).not.toBeInTheDocument()
  expect(screen.getByText(/superseded by newer input, history only/)).toBeInTheDocument()

  await act(async () => refresh.resolve(estimated))
  expect(await screen.findByRole('button', { name: accept })).toBeEnabled()
})

test('the Overview doesn’t list the previous revision’s attention items while the next revision’s read lands', async () => {
  const user = userEvent.setup()
  const client = { read: vi.fn() } as unknown as Client
  const captureReads = [async () => saved]
  vi.mocked(client.read).mockImplementation(() =>
    (captureReads.shift() ?? (async () => answered))(),
  )
  const nextAttention = deferred<BatchAttentionDto>()
  // Reads after the answer's reload began are for the next revision.
  const attention = {
    read: vi.fn(() =>
      vi.mocked(client.read).mock.calls.length > 1
        ? nextAttention.promise
        : Promise.resolve(attentionBefore),
    ),
  }

  const ui = (route: string) => (
    <Batch
      id={batchId}
      client={client}
      manual={{} as ManualClient}
      route={route}
      onDirtyChange={vi.fn()}
    />
  )

  const view = render(ui(`${batchId}/processing/overview`), {
    cache,
    clients: { processing: processingClient(async () => asking), attention },
  })
  const needsYou = await screen.findByRole('region', { name: 'Needs you' })
  expect(await within(needsYou).findByText('Reel A before the answer')).toBeInTheDocument()

  // The answer saves and the batch is read again at the next revision.
  view.rerender(ui(`${batchId}/processing/examine/${questionId}`))
  await user.type(await screen.findByLabelText('Quantity'), '37')
  await user.click(screen.getByRole('button', { name: 'Save answer and queue continuation' }))
  await waitFor(() =>
    expect(cache.getQueryData(serverQueryKey(fixtureScope, 'capture', batchId))).toEqual(answered),
  )
  await waitFor(() =>
    expect(
      cache.getQueryState(serverQueryKey(fixtureScope, 'attention', batchId, '9'))?.fetchStatus,
    ).toBe('fetching'),
  )

  view.rerender(ui(`${batchId}/processing/overview`))
  const pending = await screen.findByRole('region', { name: 'Needs you' })
  expect(within(pending).queryByText('Reel A before the answer')).not.toBeInTheDocument()
  expect(within(pending).getByText('Updating…')).toBeInTheDocument()

  await act(async () => nextAttention.resolve(attentionAfter))
  const landed = screen.getByRole('region', { name: 'Needs you' })
  expect(await within(landed).findByText('Reel A after the answer')).toBeInTheDocument()
  expect(within(landed).queryByText('Reel A before the answer')).not.toBeInTheDocument()
})

test('a step address naming a lot focuses it from the restored snapshot and keeps it once Capture lands', async () => {
  const scroll = stubScroll()
  snapshots.write('batch', fixtureScope, batchId, saved)
  snapshots.write('processing', fixtureScope, batchId, researched)
  const capture = deferred<CaptureSnapshotDto>()
  const processingRead = deferred<ProcessingSnapshotDto>()
  render(
    <Batch
      id={batchId}
      client={{ read: vi.fn(() => capture.promise) } as unknown as Client}
      manual={{} as ManualClient}
      route={`${batchId}/processing/research?lot=${lotId}`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing: processingClient(() => processingRead.promise) } },
  )

  const fence = document.querySelector('[data-display-only]')
  expect(fence).toHaveAttribute('inert')
  const restoredCard = fence!.querySelector('[data-highlighted]')
  expect(restoredCard).toHaveTextContent('Reel A · research')
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(restoredCard))

  await act(async () => capture.resolve(saved))
  await waitFor(() => expect(document.querySelector('[data-display-only]')).toBeNull())
  const liveCard = document.querySelector('[data-highlighted]')
  expect(liveCard).toHaveTextContent('Reel A · research')
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(liveCard))

  await act(async () => processingRead.resolve(researched))
  // Processing's own read now verifies the page, so its commands open.
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Queue new processing attempts' }),
    ).not.toHaveAttribute('aria-disabled', 'true'),
  )
  expect(document.querySelector('[data-highlighted]')).toHaveTextContent('Reel A · research')
})
