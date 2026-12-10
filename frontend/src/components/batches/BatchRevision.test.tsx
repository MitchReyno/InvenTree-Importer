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
import { RetainedPollIntervalContext } from '#/context'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

const batchId = '10000000-0000-4000-8000-000000000001'
const lotId = '20000000-0000-4000-8000-000000000002'
const jobId = '30000000-0000-4000-8000-000000000003'
const attemptId = '40000000-0000-4000-8000-000000000004'
const questionId = '50000000-0000-4000-8000-000000000005'
const noteId = '80000000-0000-4000-8000-000000000008'
const noteText = 'Reel label says 40 pcs.'
/** SHA-256 of the note's UTF-8 text, as the server checks it (`processing/provenance.ts`). */
const noteDigest = 'c552c7b1a3a5f03a6694b43da4bec51b42adfdf12e74d374086024d12f0c675c'
const continuationAttemptId = '41000000-0000-4000-8000-000000000004'
const reelBId = '21000000-0000-4000-8000-000000000002'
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
      text: noteText,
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
  cursor: { ...cursor, sequence: '9' },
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
            sources: [{ kind: 'note', note_id: noteId, text_sha256: noteDigest }],
            quantity: { value: '40', status: 'estimated' },
          },
        },
      ],
    },
  ],
}

const question: ProcessingSnapshotDto['jobs'][number]['questions'][number] = {
  id: questionId,
  job_id: jobId,
  attempt_id: attemptId,
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: 'open',
  subject_id: lotId,
  spec: { kind: 'quantity', prompt: 'How many are on Reel A?', reason: 'Label is torn.' },
}

/** An Examine job asking how many Reel A holds. */
const asking: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor,
  jobs: [{ ...job, stage: 'examine', state: 'waiting_for_user', questions: [question] }],
}

/** After the answer: the question answered and the job queued on a new attempt (`processing/answers.ts`). */
const continuing: ProcessingSnapshotDto = {
  ...asking,
  capture_revision: '9',
  cursor: { ...cursor, sequence: '9' },
  jobs: [
    {
      ...asking.jobs[0],
      state: 'queued',
      revision: '3',
      attempt_id: continuationAttemptId,
      attempt_number: '2',
      input_sha256: 'c'.repeat(64),
      questions: [{ ...question, state: 'answered', revision: '2' }],
    },
  ],
}

/** Two reels, so a focus that ignored the address and took the first lot would show. */
const twoReels: CaptureSnapshotDto = {
  ...saved,
  notes: [],
  lots: [
    ...saved.lots,
    {
      id: reelBId,
      label: 'Reel B',
      revision: '1',
      contribution_key: 'a0000000-0000-4000-8000-000000000002',
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
}

/** A finished Research job for each reel, as the session snapshot keeps them. */
const researched: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor,
  jobs: [
    job,
    {
      ...job,
      id: '31000000-0000-4000-8000-000000000003',
      subject_id: reelBId,
      attempt_id: '42000000-0000-4000-8000-000000000004',
    },
  ],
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

// Shaped as `intake-server/src/attention/projection.ts` projects them: a question item's title is
// its prompt, and a changed lot's item is titled with the lot's label.
/** Revision 8: the open question, on a lot that was reviewed. */
const attentionBefore: BatchAttentionDto = {
  batch_id: batchId,
  revision: '8',
  processing: {
    questions: 1,
    failed: 0,
    running: 0,
    lots: 1,
    paused: false,
    steps: {
      examine: { ...idleStep, jobs: 1, waiting: 1, questions: 1 },
      research: idleStep,
      images: idleStep,
      inventory: idleStep,
    },
  },
  review: { to_check: 0, changed_after_review: 0, needs_answer: 1, to_decide: 0, records: 0 },
  changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
  items: [
    {
      key: `question:${questionId}`,
      group: 'question',
      tab: 'processing',
      title: 'How many are on Reel A?',
      detail: null,
      question: { steps: [{ kind: 'number', assumption: null }] },
      route: `${batchId}/processing/examine/${questionId}`,
    },
  ],
  items_truncated: false,
}

/** Revision 9: the answer set the quantity, so the reviewed lot changed after review. */
const attentionAfter: BatchAttentionDto = {
  ...attentionBefore,
  revision: '9',
  processing: {
    ...attentionBefore.processing,
    questions: 0,
    steps: { ...attentionBefore.processing.steps, examine: { ...idleStep, jobs: 1, queued: 1 } },
  },
  review: { to_check: 1, changed_after_review: 1, needs_answer: 0, to_decide: 0, records: 0 },
  items: [
    {
      key: `changed:${lotId}`,
      group: 'changed_lot',
      tab: 'review',
      title: 'Reel A',
      detail: 'Changed since it was reviewed',
      route: `${batchId}/review/lots/${lotId}`,
    },
  ],
}

let cache: QueryClient

/** `onAnswer` runs as the server saves the answer, before its receipt returns. */
function processingClient(read: ProcessingClient['read'], onAnswer = () => {}) {
  return {
    read: vi.fn(read),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn(async () => {
      onAnswer()
      return {
        answer_id: 'c0000000-0000-4000-8000-000000000003',
        question_id: questionId,
        attempt_id: continuationAttemptId,
        capture_revision: '9',
        command_id: 'd0000000-0000-4000-8000-000000000004',
      }
    }),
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

/** Whether the estimate can be taken now: offered, and not disabled in either form. */
function acceptanceAvailable() {
  const button = screen.queryByRole('button', { name: 'Use estimated quantity 40 for Reel A' })
  return button !== null && !button.matches(':disabled, [aria-disabled="true"]')
}

beforeAll(async () => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(noteText))
  expect(
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(''),
  ).toBe(noteDigest)
  validate('CaptureSnapshot', saved)
  validate('CaptureSnapshot', answered)
  validate('CaptureSnapshot', twoReels)
  validate('ProcessingSnapshot', estimated)
  validate('ProcessingSnapshot', asking)
  validate('ProcessingSnapshot', continuing)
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
  await waitFor(() => expect(acceptanceAvailable()).toBe(true))

  await act(async () => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', batchId) })
  })
  await waitFor(() => expect(processing.read.mock.calls.length).toBeGreaterThan(1))
  expect(acceptanceAvailable()).toBe(false)

  await act(async () => refresh.resolve(estimated))
  await waitFor(() => expect(acceptanceAvailable()).toBe(true))
})

test('the Overview doesn’t list the previous revision’s attention items while the next revision’s read lands', async () => {
  const user = userEvent.setup()
  // The server moves to revision 9 when the answer is saved, and every read follows it.
  let answeredOnServer = false
  const nextAttention = deferred<BatchAttentionDto>()
  const client = {
    read: vi.fn(async () => (answeredOnServer ? answered : saved)),
  } as unknown as Client
  const processing = processingClient(
    async () => (answeredOnServer ? continuing : asking),
    () => {
      answeredOnServer = true
    },
  )
  const attention = {
    read: vi.fn(() =>
      answeredOnServer ? nextAttention.promise : Promise.resolve(attentionBefore),
    ),
  }

  // No polling, so only the answer moves the reads on.
  const ui = (route: string) => (
    <RetainedPollIntervalContext.Provider value={false}>
      <Batch
        id={batchId}
        client={client}
        manual={{} as ManualClient}
        route={route}
        onDirtyChange={vi.fn()}
      />
    </RetainedPollIntervalContext.Provider>
  )

  const view = render(ui(`${batchId}/processing/overview`), {
    cache,
    clients: { processing, attention },
  })
  const needsYou = await screen.findByRole('region', { name: 'Needs you' })
  expect(await within(needsYou).findByText('How many are on Reel A?')).toBeInTheDocument()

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
  expect(within(pending).queryByText('How many are on Reel A?')).not.toBeInTheDocument()
  expect(within(pending).getByText('Updating…')).toBeInTheDocument()

  await act(async () => nextAttention.resolve(attentionAfter))
  const landed = screen.getByRole('region', { name: 'Needs you' })
  expect(await within(landed).findByText('Reel A')).toBeInTheDocument()
  expect(within(landed).queryByText('How many are on Reel A?')).not.toBeInTheDocument()
})

test('a step address naming a lot focuses it from the restored snapshot and keeps it once Capture lands', async () => {
  const scroll = stubScroll()
  snapshots.write('batch', fixtureScope, batchId, twoReels)
  snapshots.write('processing', fixtureScope, batchId, researched)
  const capture = deferred<CaptureSnapshotDto>()
  const processingRead = deferred<ProcessingSnapshotDto>()
  render(
    <Batch
      id={batchId}
      client={{ read: vi.fn(() => capture.promise) } as unknown as Client}
      manual={{} as ManualClient}
      route={`${batchId}/processing/research?lot=${reelBId}`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing: processingClient(() => processingRead.promise) } },
  )

  const fence = document.querySelector('[data-display-only]')
  expect(fence).toHaveAttribute('inert')
  const restoredCard = fence!.querySelector('[data-highlighted]')
  expect(restoredCard).toHaveTextContent('Reel B · research')
  expect(fence!.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(restoredCard))

  await act(async () => capture.resolve(twoReels))
  await waitFor(() => expect(document.querySelector('[data-display-only]')).toBeNull())
  const liveCard = document.querySelector('[data-highlighted]')
  expect(liveCard).toHaveTextContent('Reel B · research')
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(liveCard))

  await act(async () => processingRead.resolve(researched))
  // Processing's own read now verifies the page, so its commands open.
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Queue new processing attempts' }),
    ).not.toHaveAttribute('aria-disabled', 'true'),
  )
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  expect(document.querySelector('[data-highlighted]')).toHaveTextContent('Reel B · research')
})
