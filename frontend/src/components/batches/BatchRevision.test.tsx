import { act, render as renderUi, screen, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import userEvent from '@testing-library/user-event'
import type { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import {
  Id,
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
import {
  ApiClientsProvider,
  BatchCommandsProvider,
  ConfirmationProvider,
  RetainedPollIntervalContext,
  type ApiClients,
} from '#/context'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { fixtureHistory, fixtureScope, render } from '#/test/render'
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
const noteText = 'Reel label says 40 pcs.'
/** SHA-256 of the note's UTF-8 text, as the server checks it (`processing/provenance.ts:45`). */
const noteDigest = 'c552c7b1a3a5f03a6694b43da4bec51b42adfdf12e74d374086024d12f0c675c'
const streamId = 'b0000000-0000-4000-8000-000000000002'

type Lot = CaptureSnapshotDto['lots'][number]
type Part = CaptureSnapshotDto['parts'][number]

/** A server command or committed event that built a batch, oldest first. */
type Step =
  | { kind: 'create'; title: string; note: string }
  | { kind: 'defaults'; defaults: CaptureSnapshotDto['defaults'] }
  | { kind: 'add_part'; id: string; label: string }
  | { kind: 'add_lot'; id: string; label: string; partId: string | null; note: string }
  | { kind: 'lot'; id: string; label?: string; quantity?: Lot['quantity'] }
  | { kind: 'part'; id: string; choice: Part['choice'] }
  | {
      kind: 'observe'
      observation: Omit<CaptureSnapshotDto['observations'][number], 'observed_at'>
    }
  /** Outside Capture: a review, a queue or claim, a runner message, or an answer's Processing event. */
  | { kind: 'event'; what: string }

const events = (...what: string[]): Step[] => what.map((name) => ({ kind: 'event', what: name }))

/** The server's clock at step `i`, serialised as `toISOString()` does. */
const stepAt = (i: number) => new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString()

/** A pinned ID per step, for the IDs the server makes at random. */
const stepId = (prefix: string, i: number) =>
  `${prefix}0000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`

/**
 * Replays a written history with the server's rules, so every derived field agrees:
 * - create: revision 1 (0002:16), the batch note even when empty (`capture/repository.ts:1835`),
 *   defaults unset (`:274-277`);
 * - every Capture edit: revision +1 and `updated_at` now (`:667,953-959`);
 * - add_lot and add_part: a subject at revision 1 (0002:28); add_lot writes the lot's note
 *   (`:726-754`), its lot inherits quantity and location (`:325-326`), and the database stamps
 *   `formed_at` on insert (migration 0027:5-12, `:313`);
 * - lot and part edits: the subject's revision +1 (`:848-855,899-911`);
 * - observe: an event, not a revision (`:1876-1918`);
 * - every step commits one event, and the cursor is the stream head (`db/authority.ts:156`,
 *   `capture/repository.ts:256,335,359,1272`);
 * - notes are read oldest first (`:247`).
 */
function captureFrom(steps: readonly Step[]): CaptureSnapshotDto {
  const [create] = steps
  if (create?.kind !== 'create') {
    throw new Error('a history starts with create')
  }

  const note = (i: number, subjectId: string | null, text: string) => ({
    id: stepId('f', i),
    subject_id: subjectId,
    text,
    actor_id: fixtureScope.actorId,
    created_at: stepAt(i),
    producer: 'human' as const,
  })

  const batch: CaptureSnapshotDto = {
    id: batchId,
    source_id: '90000000-0000-4000-8000-000000000009',
    title: create.title,
    revision: '1',
    archived: false,
    updated_at: stepAt(0),
    actor_id: fixtureScope.actorId,
    target_context_id: fixtureScope.targetContextId,
    defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
    parts: [],
    lots: [],
    notes: [note(0, null, create.note)],
    observations: [],
    cursor: { stream_id: streamId, sequence: '1' },
  }

  const bump = (revision: string) => String(Number(revision) + 1)

  steps.slice(1).forEach((step, index) => {
    const i = index + 1
    batch.cursor = { ...batch.cursor, sequence: bump(batch.cursor.sequence) }
    if (step.kind === 'event') {
      return
    }
    if (step.kind === 'observe') {
      batch.observations = [...batch.observations, { ...step.observation, observed_at: stepAt(i) }]
      return
    }
    batch.revision = bump(batch.revision)
    batch.updated_at = stepAt(i)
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
          contribution_key: stepId('a', i),
          part_subject_id: step.partId,
          quantity: { mode: 'inherit' },
          location: { mode: 'inherit' },
          formed_at: stepAt(i),
        },
      ]
      batch.notes = [...batch.notes, note(i, step.id, step.note)]
    } else if (step.kind === 'lot') {
      batch.lots = batch.lots.map((lot) =>
        lot.id === step.id
          ? {
              ...lot,
              label: step.label ?? lot.label,
              revision: bump(lot.revision),
              quantity: step.quantity ?? lot.quantity,
            }
          : lot,
      )
    } else if (step.kind === 'part') {
      batch.parts = batch.parts.map((part) =>
        part.id === step.id
          ? { ...part, choice: step.choice, revision: bump(part.revision) }
          : part,
      )
    }
  })
  return batch
}

/** The step a history reached when `what` happened, for timestamps taken then. */
function timeOf(steps: readonly Step[], what: string) {
  const i = steps.findIndex((step) => step.kind === 'event' && step.what === what)
  if (i < 0) {
    throw new Error(`no ${what} in the history`)
  }
  return stepAt(i)
}

/**
 * Every batch here: created with its note, then the defaults set. The server runs with a
 * qualified owned-fake deployment: without its binding, review is refused
 * (`review/selection.ts:53-60`) and the workspace reports `unsupported_capability` with
 * `supported: false` (`review/repository.ts:254-262,353-354`).
 */
const created: Step[] = [
  { kind: 'create', title: 'Counted reels', note: 'Resistor reels from the bench drawer.' },
  { kind: 'defaults', defaults: { quantity: { mode: 'unknown' }, location: { mode: 'clear' } } },
]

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

// Queue (`processing/commands.ts:149`), claim (`runner.ts:148`) and each runner message
// (`messages.ts:286`) commit one event each.
const estimatedBatch = captureFrom([
  ...created,
  { kind: 'add_lot', id: lotId, label: 'Reel A', partId: null, note: noteText },
  ...events('queue', 'claim', 'proposal', 'finish'),
])
/** The note the candidate cites: the one Reel A was added with. */
const noteId = estimatedBatch.notes.find((note) => note.subject_id === lotId)!.id

const estimated: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: estimatedBatch.revision,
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
          // A scripted `/4` proposal in the `bench-intake-runner/2` envelope
          // (`contracts/src/processing.ts:930-945`); the server checks its sources and estimate
          // against the sealed input (`processing/messages.ts:73-77,86-92`).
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

/**
 * No Part chosen and an unknown quantity, so the lot can't be reviewed yet (`review/model.ts:394-406`);
 * its note is evidence, so no warning (`review/model.ts:167-186`, `review/selection.ts:30-35`).
 */
const workspace: ManualWorkspaceDto = {
  batch_id: batchId,
  revision: estimatedBatch.revision,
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
 * Reel A's note is the evidence review needs, or an unresolved warning would block marking it
 * reviewed (`review/model.ts:167-186,494-497`, `review/selection.ts:30-54`). Review commits one
 * event (`review/mark-reviewed.ts:40`).
 */
const reviewedHistory: Step[] = [
  ...created,
  { kind: 'add_part', id: partId, label: '10 kΩ resistors' },
  { kind: 'add_lot', id: lotId, label: 'Reel A', partId, note: 'Reel A: 10 kΩ 0603, label torn.' },
  {
    kind: 'observe',
    observation: {
      id: observationId,
      model: 'part',
      pk: '29',
      target_context_id: fixtureScope.targetContextId,
      label: '10 kΩ 0603 resistor',
    },
  },
  {
    kind: 'part',
    id: partId,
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
  { kind: 'lot', id: lotId, quantity: { mode: 'set', value: '40' } },
  ...events('review', 'queue', 'claim', 'question'),
]
const reviewedBatch = captureFrom(reviewedHistory)

const PROMPT = 'How many are on Reel A?'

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
  spec: { kind: 'quantity', prompt: PROMPT, reason: 'Label is torn.' },
  asked_at: timeOf(reviewedHistory, 'question'),
  // A runner job has no session history (`processing/answered-questions.ts:93`).
  session_history: false,
}

const asking: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: reviewedBatch.revision,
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

/**
 * The server after an answer, from what was sent: the answer edits the lot's quantity through
 * Capture (`processing/answers.ts:181-185`), then publishes `processing_changed` (`:334-335`);
 * the question is answered at revision 2 and the job queued on a numbered-on attempt at revision 4
 * (`:282-320`); the summary reads "value · basis" (`answer-summary.ts:76-79,111-127`,
 * `answered-questions.ts:102-117`); the receipt names the continuation (`answers.ts:336-342`).
 */
function answeredWith(value: string, basis: 'counted' | 'estimated') {
  const capture = captureFrom([
    ...reviewedHistory,
    { kind: 'lot', id: lotId, quantity: { mode: 'set', value } },
    ...events('processing_changed'),
  ])
  const answerId = 'c0000000-0000-4000-8000-000000000003'
  const processing: ProcessingSnapshotDto = {
    ...asking,
    capture_revision: capture.revision,
    cursor: capture.cursor,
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
              answer_id: answerId,
              answered_at: capture.updated_at,
              values: [
                {
                  step_id: null,
                  prompt: PROMPT,
                  text: `${value} · ${basis}`,
                  truncated: false,
                },
              ],
              effects: [{ kind: 'quantity', lot_id: lotId, value, basis }],
            },
          },
        ],
      },
    ],
  }
  const receipt = {
    answer_id: answerId,
    question_id: questionId,
    attempt_id: continuationAttemptId,
    capture_revision: capture.revision,
    command_id: 'd0000000-0000-4000-8000-000000000004',
  }
  return { capture, processing, receipt }
}

/** The answer the test gives: 37, counted. */
const ANSWER = { value: '37', basis: 'counted' } as const
const {
  capture: answeredBatch,
  processing: continuing,
  receipt,
} = answeredWith(ANSWER.value, ANSWER.basis)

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
/** Before the answer: the open question, on a lot reviewed and ready to add. */
const attentionBefore: BatchAttentionDto = {
  batch_id: batchId,
  revision: reviewedBatch.revision,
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

/** After it: the new quantity left the lot's review behind (`operator-review/review-state.ts:73-95`). */
const attentionAfter: BatchAttentionDto = {
  ...attentionBefore,
  revision: answeredBatch.revision,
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

/** One queue command for both, then each claim and finish in the one lane (`runner.ts:142-147`). */
const twoReelsHistory: Step[] = [
  ...created,
  { kind: 'add_lot', id: lotId, label: 'Reel A', partId: null, note: 'Reel A: 10 kΩ 0603.' },
  { kind: 'add_lot', id: reelBId, label: 'Reel B', partId: null, note: '' },
  ...events('queue', 'claim', 'finish', 'claim', 'finish'),
]
const twoReels = captureFrom(twoReelsHistory)

const researched: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: twoReels.revision,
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

/** Then Reel B renamed, one lot edit later. */
const renamedReels = captureFrom([
  ...twoReelsHistory,
  { kind: 'lot', id: reelBId, label: 'Reel B (cut tape)' },
])

/**
 * Processing after the rename: Reel B's sealed input holds its old lot, so its job now reads as
 * superseded and can't be cancelled (`processing/job-state.ts:140-142`, `processing/state.ts:25-33`);
 * Reel A's input is unchanged (`processing/authority.ts:178-220`).
 */
const researchedAfterRename: ProcessingSnapshotDto = {
  ...researched,
  capture_revision: renamedReels.revision,
  cursor: renamedReels.cursor,
  jobs: [researched.jobs[0], { ...researched.jobs[1], state: 'superseded' }],
}

/** The `Id` pattern every command's idempotency key must match. */
const COMMAND_KEY = new RegExp(Id.pattern!)

let cache: QueryClient

/** A configured server names its database history, and the snapshot store keeps to it. */
const historyScope = { ...fixtureScope, historyId: fixtureHistory }

/** `render`'s providers, in the history-tagged scope, so snapshots stored in it are kept. */
function renderInHistory(ui: ReactElement, clients: ApiClients) {
  return renderUi(ui, {
    wrapper: ({ children }) => (
      <ServerStateProvider scope={historyScope} client={cache}>
        <ConfirmationProvider>
          <ApiClientsProvider value={clients}>
            <BatchCommandsProvider value={batchCommands()}>{children}</BatchCommandsProvider>
          </ApiClientsProvider>
        </ConfirmationProvider>
      </ServerStateProvider>
    ),
  })
}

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
  // The server moves on when the answer is saved, to the state that answer makes, and every read
  // follows it.
  let answered: ReturnType<typeof answeredWith> | undefined
  const nextAttention = deferred<BatchAttentionDto>()
  const client = {
    read: vi.fn(async () => answered?.capture ?? reviewedBatch),
  } as unknown as Client
  const processing = processingClient(
    async () => answered?.processing ?? asking,
    async (batch, id, body, key) => {
      // The route refuses a command without an ID-shaped idempotency key (`api/request.ts:15-20`).
      if (!COMMAND_KEY.test(key)) {
        throw new Error('idempotency_key_required')
      }
      // The server checks the answer's shape (`processing/answers.ts:204`), then takes a runner
      // answer only for this batch's open question of the waiting attempt, on its sealed input
      // and Capture revision (`:107-145,165-178,232-234`).
      validate('ProcessingAnswer', body)
      // This test submits once; a replay would get the retained receipt (`answers.ts:85-97,210-215`).
      if (answered) {
        throw new Error('a second answer is outside this single-submit test')
      }
      // A runner answer is `/1`, of the kind its question asks.
      if (body.schema_version !== 'bench-intake-answer/1' || body.value.kind !== 'quantity') {
        throw new Error('invalid_answer')
      }
      const accepted =
        batch === batchId &&
        id === questionId &&
        question.spec.kind === 'quantity' &&
        body.attempt_id === question.attempt_id &&
        body.expected_question_revision === question.revision &&
        body.expected_capture_revision === reviewedBatch.revision &&
        body.input_sha256 === question.input_sha256
      if (!accepted) {
        throw new Error('stale_question')
      }
      answered = answeredWith(body.value.value, body.value.basis)
      return answered.receipt
    },
  )
  // After the answer the server is at the next revision; its attention read is held.
  let heldAttentionRead = false
  const attention = {
    read: vi.fn(() => {
      if (!answered) {
        return Promise.resolve(attentionBefore)
      }
      heldAttentionRead = true
      return nextAttention.promise
    }),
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
  // Only the first revision's attention read fills this section; Processing's fallback has no sections.
  const asked = await within(needsYou).findByRole('region', { name: 'Questions · Processing' })
  expect(within(asked).getByText('How many are on Reel A?')).toBeInTheDocument()

  view.rerender(ui(`${batchId}/processing/examine/${questionId}`))
  await user.type(await screen.findByLabelText('Quantity'), ANSWER.value)
  await user.click(screen.getByRole('button', { name: 'Save answer and queue continuation' }))
  // The server's state below is the one this answer makes.
  await waitFor(() =>
    expect(processing.answer).toHaveBeenCalledWith(
      batchId,
      questionId,
      expect.objectContaining({
        value: { kind: 'quantity', ...ANSWER },
        attempt_id: attemptId,
        expected_capture_revision: reviewedBatch.revision,
        expected_question_revision: '1',
        input_sha256: INPUT.asking,
      }),
      expect.stringMatching(COMMAND_KEY),
    ),
  )
  await waitFor(() => expect(heldAttentionRead).toBe(true))

  // Once the new revision is on screen, its items wait for their own read.
  view.rerender(ui(`${batchId}/processing/overview`))
  await waitFor(() => {
    const pending = screen.getByRole('region', { name: 'Needs you' })
    expect(within(pending).queryByText('How many are on Reel A?')).not.toBeInTheDocument()
    expect(within(pending).getByText('Updating…')).toBeInTheDocument()
  })

  await act(async () => nextAttention.resolve(attentionAfter))
  const landed = screen.getByRole('region', { name: 'Needs you' })
  const changed = await within(landed).findByRole('region', { name: 'Lots · Review' })
  expect(within(changed).getByText('Reel A')).toBeInTheDocument()
  expect(within(landed).queryByText('How many are on Reel A?')).not.toBeInTheDocument()
  expect(processing.answer).toHaveBeenCalledTimes(1)
})

test('a step address naming a lot focuses it from the restored snapshot and keeps it once a newer Capture revision lands', async () => {
  const scroll = stubScroll()
  snapshots.write('batch', historyScope, batchId, twoReels)
  snapshots.write('processing', historyScope, batchId, researched)
  const capture = deferred<CaptureSnapshotDto>()
  const processingRead = deferred<ProcessingSnapshotDto>()
  const captureClient = { read: vi.fn(() => capture.promise) }
  const processing = processingClient(() => processingRead.promise)
  renderInHistory(
    <Batch
      id={batchId}
      client={captureClient as unknown as Client}
      manual={unusedManual()}
      route={`${batchId}/processing/research?lot=${reelBId}`}
      onDirtyChange={vi.fn()}
    />,
    { processing },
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
  // Reel B's job is superseded now, so the page brings its "no output yet" entry into view.
  const entry = (await screen.findByText('No Research output for this lot yet')).closest(
    '[data-focused-lot]',
  )
  expect(entry).toHaveAccessibleName('Reel B (cut tape)')
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(entry))
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  expect(document.querySelector('[data-highlighted]')).toHaveTextContent(
    'Reel B (cut tape) · research',
  )
})
