import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import {
  projectRecords,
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
const reelBId = '21000000-0000-4000-8000-000000000002'
const partId = '22000000-0000-4000-8000-000000000002'
const observationId = '23000000-0000-4000-8000-000000000002'
const jobId = '30000000-0000-4000-8000-000000000003'
const attemptId = '40000000-0000-4000-8000-000000000004'
const continuationAttemptId = '41000000-0000-4000-8000-000000000004'
const questionId = '50000000-0000-4000-8000-000000000005'
const noteId = '80000000-0000-4000-8000-000000000008'
const noteText = 'Reel label says 40 pcs.'
/** SHA-256 of the note's UTF-8 text, as the server checks it (`processing/provenance.ts:45`). */
const noteDigest = 'c552c7b1a3a5f03a6694b43da4bec51b42adfdf12e74d374086024d12f0c675c'
const streamId = 'b0000000-0000-4000-8000-000000000002'

/**
 * Creation always writes the batch's note, even empty (`capture/repository.ts:1835`), and it is
 * immutable (0002:111). An attempt needs a nonempty note or media (`processing/model.ts:304-310`).
 */
const creationNote: CaptureSnapshotDto['notes'][number] = {
  id: '81000000-0000-4000-8000-000000000008',
  subject_id: null,
  text: 'Resistor reels from the bench drawer.',
  actor_id: fixtureScope.actorId,
  created_at: '2026-11-01T00:00:00Z',
  producer: 'human',
}

/**
 * The cursor is the stream head, which every committed event advances by one
 * (`capture/repository.ts:256,335`, `db/authority.ts:156`); Processing and Review read the same one.
 */
function cursorAt(sequence: number) {
  return { stream_id: streamId, sequence: String(sequence) }
}

/** Revision 8: creation and seven edits, each publishing `capture_changed` (`capture/repository.ts:359,1272`). */
const CAPTURE_EVENTS_AT_8 = 8

const reelA: CaptureSnapshotDto['lots'][number] = {
  id: lotId,
  label: 'Reel A',
  revision: '3',
  contribution_key: 'a0000000-0000-4000-8000-000000000001',
  part_subject_id: null,
  quantity: { mode: 'inherit' },
  location: { mode: 'inherit' },
}

const batchBase = {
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
  notes: [creationNote],
  observations: [],
} satisfies Omit<CaptureSnapshotDto, 'lots' | 'cursor'>

/**
 * Each attempt's sealed input digest. The manifest seals the subject and its facts
 * (`processing/model.ts:181-193`, `processing/attempts.ts:129-143`), so every distinct input has its own.
 */
const INPUT = {
  estimated: 'a'.repeat(64),
  asking: 'b'.repeat(64),
  continuing: 'c'.repeat(64),
  researchedA: 'd'.repeat(64),
  researchedB: 'e'.repeat(64),
}

/** A job the deterministic runner holds: `fixture_only` (`processing/read.ts:494,797-810`). */
const jobBase = {
  id: jobId,
  subject_id: lotId,
  attempt_id: attemptId,
  attempt_number: '1',
  qualification: 'fixture_only',
  proposals: [],
  questions: [],
} satisfies Partial<ProcessingSnapshotDto['jobs'][number]>

// Review acceptance: a Research job queued, run and finished with a candidate for Reel A.

/** Revision 8 with the note the candidate cites; then queue, run, proposal and finish events. */
const estimatedBatch: CaptureSnapshotDto = {
  ...batchBase,
  // Notes are read oldest first (`capture/repository.ts:247`).
  notes: [
    creationNote,
    {
      id: noteId,
      subject_id: lotId,
      text: noteText,
      actor_id: fixtureScope.actorId,
      created_at: '2026-11-02T00:00:00Z',
      producer: 'human',
    },
  ],
  lots: [reelA],
  cursor: cursorAt(CAPTURE_EVENTS_AT_8 + 4),
}

const estimated: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor: estimatedBatch.cursor,
  jobs: [
    {
      ...jobBase,
      stage: 'research',
      input_sha256: INPUT.estimated,
      // Inserted at 1 (0006:28), then +1 to running and +1 to ready (`processing/state.ts:162`).
      revision: '3',
      state: 'ready',
      // Only a queued, running, waiting or interrupted job can be cancelled (`processing/state.ts:15-46`).
      can_cancel: false,
      proposals: [
        {
          id: '60000000-0000-4000-8000-000000000006',
          message_id: '70000000-0000-4000-8000-000000000007',
          // A scripted `/4` envelope: the runner protocol accepts it and checks its sources and
          // estimate against the sealed input (`processing/messages.ts:73-77,86-92`).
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

/** No Part chosen and an unknown quantity, so the lot can't be reviewed yet (`review/model.ts:394-406`). */
const workspace: ManualWorkspaceDto = {
  batch_id: batchId,
  revision: '8',
  supported: true,
  // The one qualified executor (`execution/plan.ts:6`).
  capability: 'owned-fake-stock/1',
  lots: [
    {
      lot_id: lotId,
      reviewed: false,
      issues: [
        {
          code: 'part_choice_required',
          message: 'Explicitly choose a new Part or an observed existing Part for this lot.',
          lot_id: lotId,
          run_id: null,
        },
        {
          code: 'quantity_required',
          message: 'Choose an exact positive quantity for this lot.',
          lot_id: lotId,
          run_id: null,
        },
      ],
    },
  ],
  runs: [],
  preparations: [],
  preparations_truncated: false,
  cursor: estimatedBatch.cursor,
}

// The Overview: a reviewed lot with an existing Part and 40 pieces, then a Reading question
// answered 37.

/**
 * Revision 8, plus the Part observation (`capture/repository.ts:1914`), the review
 * (`review/mark-reviewed.ts:40`), and queue, run and question (`processing/commands.ts:149`,
 * `runner.ts:148`, `messages.ts:286`).
 */
const reviewedBatch: CaptureSnapshotDto = {
  ...batchBase,
  observations: [
    {
      id: observationId,
      model: 'part',
      pk: '29',
      target_context_id: fixtureScope.targetContextId,
      label: '10 kΩ 0603 resistor',
      observed_at: '2026-11-02T00:00:00Z',
    },
  ],
  parts: [
    {
      id: partId,
      label: '10 kΩ resistors',
      revision: '2',
      choice: {
        mode: 'set',
        value: {
          observation_id: observationId,
          target_context_id: fixtureScope.targetContextId,
          model: 'part',
          pk: '29',
        },
      },
    },
  ],
  lots: [{ ...reelA, part_subject_id: partId, quantity: { mode: 'set', value: '40' } }],
  cursor: cursorAt(CAPTURE_EVENTS_AT_8 + 5),
}

/**
 * The answer's lot edit bumps the batch and the lot (`processing/answers.ts:181-186`), and
 * publishes `capture_changed` and `processing_changed` (`answers.ts:334-335`).
 */
const answeredBatch: CaptureSnapshotDto = {
  ...reviewedBatch,
  revision: '9',
  updated_at: '2026-11-02T00:10:00Z',
  lots: [{ ...reviewedBatch.lots[0], revision: '4', quantity: { mode: 'set', value: '37' } }],
  cursor: cursorAt(CAPTURE_EVENTS_AT_8 + 7),
}

/** A runner question on a lot's Reading job; only the batch's Examine lead has no subject (0018:24). */
const question: ProcessingSnapshotDto['jobs'][number]['questions'][number] = {
  id: questionId,
  job_id: jobId,
  attempt_id: attemptId,
  input_sha256: INPUT.asking,
  // Inserted at 1 (0006:88); `asked_at` defaults to now (`processing/schema.ts:148`).
  revision: '1',
  state: 'open',
  subject_id: lotId,
  spec: { kind: 'quantity', prompt: 'How many are on Reel A?', reason: 'Label is torn.' },
  asked_at: '2026-11-02T00:05:00Z',
  // A runner job has no session history (`processing/answered-questions.ts:93`).
  session_history: false,
}

const asking: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor: reviewedBatch.cursor,
  jobs: [
    {
      ...jobBase,
      stage: 'reading',
      input_sha256: INPUT.asking,
      // 1 queued, 2 running, 3 waiting on the question (`processing/messages.ts:281-282`).
      revision: '3',
      state: 'waiting_for_user',
      can_cancel: true,
      questions: [question],
    },
  ],
}

/** The answer's basis, as the answer form sends it. */
const ANSWER_BASIS = 'counted'

/**
 * After the answer: the question answered at revision 2, the job queued on a numbered-on attempt
 * at revision 4 (`processing/answers.ts:282-320`), and the answer summarised
 * (`answered-questions.ts:102-117`, `answer-summary.ts:24-26,111-127`).
 */
const continuing: ProcessingSnapshotDto = {
  ...asking,
  capture_revision: '9',
  cursor: answeredBatch.cursor,
  jobs: [
    {
      ...asking.jobs[0],
      revision: '4',
      state: 'queued',
      attempt_id: continuationAttemptId,
      attempt_number: '2',
      input_sha256: INPUT.continuing,
      can_cancel: true,
      questions: [
        {
          ...question,
          state: 'answered',
          revision: '2',
          answer: {
            answer_id: 'c0000000-0000-4000-8000-000000000003',
            answered_at: '2026-11-02T00:10:00Z',
            values: [
              {
                step_id: null,
                prompt: 'How many are on Reel A?',
                text: `37 · ${ANSWER_BASIS}`,
                truncated: false,
              },
            ],
            effects: [{ kind: 'quantity', lot_id: lotId, value: '37', basis: ANSWER_BASIS }],
          },
        },
      ],
    },
  ],
}

/** The receipt names the continuation attempt and the edit's revision (`processing/answers.ts:336-342`). */
const receipt = {
  answer_id: 'c0000000-0000-4000-8000-000000000003',
  question_id: questionId,
  attempt_id: continuationAttemptId,
  capture_revision: '9',
  command_id: 'd0000000-0000-4000-8000-000000000004',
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

// Counted as `attention/projection.ts:185-235` and `processing/steps.ts:39-121` count them: the
// question item is titled with its prompt (:38-58), a changed lot's with its label (:102-113).
/** Revision 8: the open question, on a lot reviewed and ready to add. */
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
  review: { to_check: 0, changed_after_review: 0, needs_answer: 1, to_decide: 0, records: 2 },
  changes: { ready: 1, failed: 0, uncertain: 0, runs: 0 },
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

/** Revision 9: the new quantity left the lot's review behind (`operator-review/review-state.ts:73-95`). */
const attentionAfter: BatchAttentionDto = {
  ...attentionBefore,
  revision: '9',
  processing: {
    ...attentionBefore.processing,
    questions: 0,
    steps: { ...attentionBefore.processing.steps, examine: { ...idleStep, jobs: 1, queued: 1 } },
  },
  review: { to_check: 1, changed_after_review: 1, needs_answer: 0, to_decide: 0, records: 2 },
  changes: { ready: 0, failed: 0, uncertain: 0, runs: 0 },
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

// The `?lot=` focus: two reels, each with a finished Research job.

/** Revision 8; one queue command for both, then each run and finish in the one lane. */
const twoReels: CaptureSnapshotDto = {
  ...batchBase,
  lots: [
    reelA,
    {
      ...reelA,
      id: reelBId,
      label: 'Reel B',
      contribution_key: 'a0000000-0000-4000-8000-000000000002',
    },
  ],
  cursor: cursorAt(CAPTURE_EVENTS_AT_8 + 5),
}

const researched: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: '8',
  runner_status: 'fixture_only',
  cursor: twoReels.cursor,
  jobs: [
    {
      ...jobBase,
      stage: 'research',
      input_sha256: INPUT.researchedA,
      revision: '3',
      state: 'ready',
      can_cancel: false,
    },
    {
      ...jobBase,
      id: '31000000-0000-4000-8000-000000000003',
      subject_id: reelBId,
      attempt_id: '42000000-0000-4000-8000-000000000004',
      input_sha256: INPUT.researchedB,
      stage: 'research',
      revision: '3',
      state: 'ready',
      can_cancel: false,
    },
  ],
}

/**
 * Revision 9: Reel B renamed. The lot edit bumps the lot and the batch and publishes one event
 * (`capture/repository.ts:848-855,953-959`).
 */
const renamedReels: CaptureSnapshotDto = {
  ...twoReels,
  revision: '9',
  updated_at: '2026-11-02T00:20:00Z',
  lots: [twoReels.lots[0], { ...twoReels.lots[1], label: 'Reel B (cut tape)', revision: '4' }],
  cursor: cursorAt(CAPTURE_EVENTS_AT_8 + 6),
}

/**
 * Processing at revision 9: Reel B's sealed input holds its old lot, so its job now reads as
 * superseded and can't be cancelled (`processing/job-state.ts:140-142`, `processing/state.ts:25-33`);
 * Reel A's input is unchanged (`processing/authority.ts:178-220`).
 */
const researchedAfterRename: ProcessingSnapshotDto = {
  ...researched,
  capture_revision: '9',
  cursor: renamedReels.cursor,
  jobs: [researched.jobs[0], { ...researched.jobs[1], state: 'superseded' }],
}

let cache: QueryClient

/** A test that doesn't answer refuses any answer sent. */
function processingClient(
  read: ProcessingClient['read'],
  answer: ProcessingClient['answer'] = async () => {
    throw new Error('unexpected answer')
  },
) {
  return {
    read: vi.fn(read),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn(answer),
  } satisfies ProcessingClient
}

function manualClient(): ManualClient {
  return {
    workspace: vi.fn(async () => workspace),
    // No approval has run, so the actor has no runs (`review/repository.ts:120-140`).
    activity: vi.fn(async () => ({ runs: [], truncated: false })),
  } as unknown as ManualClient
}

/** For pages that must not read Review: any call fails the test at its end. */
function unusedManual() {
  const calls: string[] = []
  onTestFinished(() => expect(calls).toEqual([]))
  return new Proxy({} as ManualClient, {
    get: (_target, name) =>
      typeof name === 'string'
        ? (...args: unknown[]) => {
            calls.push(name)
            return Promise.reject(new Error(`unexpected manual.${name}(${args.length})`))
          }
        : undefined,
  })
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
  for (const capture of [estimatedBatch, reviewedBatch, answeredBatch, twoReels, renamedReels]) {
    validate('CaptureSnapshot', capture)
  }
  for (const processing of [estimated, asking, continuing, researched, researchedAfterRename]) {
    validate('ProcessingSnapshot', processing)
  }
  validate('ManualWorkspace', workspace)
  validate('ProcessingAnswerReceipt', receipt)
  validate('BatchAttention', attentionBefore)
  validate('BatchAttention', attentionAfter)
  // The records count and decisions come from the same projection the server's attention reads.
  for (const [capture, processing, attention] of [
    [reviewedBatch, asking, attentionBefore],
    [answeredBatch, continuing, attentionAfter],
  ] as const) {
    const { records } = projectRecords({ capture, processing, lotGroups: null })
    expect(records).toHaveLength(Number(attention.review.records))
    expect(
      records.filter((record) => record.state === 'choose' || record.state === 'unsupported'),
    ).toEqual([])
  }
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
  // No polling, so the only refresh is the one the test starts.
  render(
    <RetainedPollIntervalContext.Provider value={false}>
      <Batch
        id={batchId}
        client={{ read: vi.fn(async () => estimatedBatch) } as unknown as Client}
        manual={manualClient()}
        route={`${batchId}/review/lots/${lotId}`}
        onDirtyChange={vi.fn()}
      />
    </RetainedPollIntervalContext.Provider>,
    { cache, clients: { processing } },
  )
  await waitFor(() => expect(acceptanceAvailable()).toBe(true))

  await act(async () => {
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', batchId) })
  })
  await waitFor(() => {
    expect(processing.read).toHaveBeenCalledTimes(2)
    expect(acceptanceAvailable()).toBe(false)
  })

  await act(async () => refresh.resolve(estimated))
  await waitFor(() => expect(acceptanceAvailable()).toBe(true))
})

test('the Overview doesn’t list the previous revision’s attention items while the next revision’s read lands', async () => {
  const user = userEvent.setup()
  // The server moves to revision 9 when the answer is saved, and every read follows it.
  let answeredOnServer = false
  const nextAttention = deferred<BatchAttentionDto>()
  const client = {
    read: vi.fn(async () => (answeredOnServer ? answeredBatch : reviewedBatch)),
  } as unknown as Client
  const processing = processingClient(
    async () => (answeredOnServer ? continuing : asking),
    async (_batch, id, body) => {
      // The server takes a runner answer only for the open question of the waiting attempt, on
      // its sealed input and Capture revision (`processing/answers.ts:131-143,165-178,232-234`).
      const accepted =
        !answeredOnServer &&
        id === questionId &&
        body.schema_version === 'bench-intake-answer/1' &&
        body.attempt_id === question.attempt_id &&
        body.expected_question_revision === question.revision &&
        body.expected_capture_revision === reviewedBatch.revision &&
        body.input_sha256 === question.input_sha256 &&
        body.value.kind === question.spec.kind
      if (!accepted) {
        throw new Error('stale_question')
      }
      answeredOnServer = true
      return receipt
    },
  )
  const attention = {
    read: vi.fn(() =>
      answeredOnServer ? nextAttention.promise : Promise.resolve(attentionBefore),
    ),
  }

  const manual = unusedManual()

  // No polling, so only the answer moves the reads on.
  const ui = (route: string) => (
    <RetainedPollIntervalContext.Provider value={false}>
      <Batch id={batchId} client={client} manual={manual} route={route} onDirtyChange={vi.fn()} />
    </RetainedPollIntervalContext.Provider>
  )

  const view = render(ui(`${batchId}/processing/overview`), {
    cache,
    clients: { processing, attention },
  })
  const needsYou = await screen.findByRole('region', { name: 'Needs you' })
  // Only revision 8's attention read fills this section; Processing's fallback has no sections.
  const asked = await within(needsYou).findByRole('region', { name: 'Questions · Processing' })
  expect(within(asked).getByText('How many are on Reel A?')).toBeInTheDocument()

  view.rerender(ui(`${batchId}/processing/examine/${questionId}`))
  await user.type(await screen.findByLabelText('Quantity'), '37')
  await user.click(screen.getByRole('button', { name: 'Save answer and queue continuation' }))
  // The summary in `continuing` follows the value the form sent.
  await waitFor(() =>
    expect(processing.answer).toHaveBeenCalledWith(
      batchId,
      questionId,
      expect.objectContaining({
        value: { kind: 'quantity', value: '37', basis: ANSWER_BASIS },
        attempt_id: attemptId,
        expected_capture_revision: '8',
        expected_question_revision: '1',
        input_sha256: INPUT.asking,
      }),
      expect.any(String),
    ),
  )
  await waitFor(() =>
    expect(cache.getQueryData(serverQueryKey(fixtureScope, 'capture', batchId))).toEqual(
      answeredBatch,
    ),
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
  const changed = await within(landed).findByRole('region', { name: 'Lots · Review' })
  expect(within(changed).getByText('Reel A')).toBeInTheDocument()
  expect(within(landed).queryByText('How many are on Reel A?')).not.toBeInTheDocument()
})

test('a step address naming a lot focuses it from the restored snapshot and keeps it once a newer Capture revision lands', async () => {
  const scroll = stubScroll()
  snapshots.write('batch', fixtureScope, batchId, twoReels)
  snapshots.write('processing', fixtureScope, batchId, researched)
  const capture = deferred<CaptureSnapshotDto>()
  const processingRead = deferred<ProcessingSnapshotDto>()
  const captureClient = { read: vi.fn(() => capture.promise) }
  const processing = processingClient(() => processingRead.promise)
  render(
    <Batch
      id={batchId}
      client={captureClient as unknown as Client}
      manual={unusedManual()}
      route={`${batchId}/processing/research?lot=${reelBId}`}
      onDirtyChange={vi.fn()}
    />,
    { cache, clients: { processing } },
  )
  await waitFor(() => expect(captureClient.read).toHaveBeenCalled())

  const fence = document.querySelector('[data-display-only]')
  expect(fence).toHaveAttribute('inert')
  const restoredCard = fence!.querySelector('[data-highlighted]')
  expect(restoredCard).toHaveTextContent('Reel B · research')
  expect(fence!.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(restoredCard))

  // The server moved on while the tab was closed: Reel B was renamed.
  await act(async () => capture.resolve(renamedReels))
  await waitFor(() => expect(document.querySelector('[data-display-only]')).toBeNull())
  const liveCard = document.querySelector('[data-highlighted]')
  expect(liveCard).toHaveTextContent('Reel B (cut tape) · research')
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(liveCard))

  await waitFor(() => expect(processing.read).toHaveBeenCalled())
  await act(async () => processingRead.resolve(researchedAfterRename))
  // Processing's own read now verifies the page, so its commands open.
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Queue new processing attempts' }),
    ).not.toHaveAttribute('aria-disabled', 'true'),
  )
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  expect(document.querySelector('[data-highlighted]')).toHaveTextContent(
    'Reel B (cut tape) · research',
  )
})
