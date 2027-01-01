import { DEFAULT_DECISION_SETTINGS } from '@invimport/contracts'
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
  type ProcessingQuestionV2Dto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { continuationFor, processingProblem } from '@invimport/contracts/testing'
import type { Client } from '#/capture/client'
import type { ManualClient } from '#/manual/types'
import type { ProcessingClient } from '#/processing/types'
import { createServerQueryClient } from '#/queries/client'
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
import {
  captureFrom,
  events,
  timeOf,
  type CaptureOrigin,
  type CaptureStep,
} from '#/test/capture-history'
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
const questionId = '50000000-0000-4000-8000-000000000005'
const streamId = 'b0000000-0000-4000-8000-000000000002'

/** Every batch here, and when its history starts. */
const origin: CaptureOrigin = {
  id: batchId,
  source_id: '90000000-0000-4000-8000-000000000009',
  actor_id: fixtureScope.actorId,
  target_context_id: fixtureScope.targetContextId,
  stream_id: streamId,
  start: Date.UTC(2026, 10, 2),
}

/**
 * Every batch here: created with its note, then the defaults set. The server's stock target is an
 * owned fake: without its binding, marking a lot reviewed is refused (`checkedSelection` in
 * `review/selection.service.ts`). No batch has a photo, so none gets an Examine lead
 * (`selectExamineCandidates` in `processing/attempts/attempt-state.repository.ts`) and each lot is
 * the operator's own to Match (`operatorLot` in `processing/match/keys.ts`).
 */
const created: CaptureStep[] = [
  { kind: 'create', title: 'Counted reels', note: 'Resistor reels from the bench drawer.' },
  { kind: 'defaults', defaults: { location: { mode: 'clear' } } },
]

/**
 * Each attempt's sealed input digest. A lot's session input seals the lot and its facts
 * (`sessionLotInputManifest` in `processing/session-input.ts`, sealed by `prepareSessionAttempt` in
 * `processing/sessions/session-attempts.service.ts`), so each lot's attempt has its own.
 */
const INPUT = {
  asking: 'b'.repeat(64),
  researchedA: 'd'.repeat(64),
  researchedB: 'e'.repeat(64),
}

type Job = ProcessingSnapshotDto['jobs'][number]

/**
 * What the batch's read gives every job of a first lot session (`processingSnapshot` in
 * `processing/read.service.ts`): a native agent's profile reads `native_unverified`
 * (`jobManifestQualification`), no earlier session took the job (`earlierSessions`), and only a
 * stopped session can start fresh (`startFreshEligibility` in
 * `processing/start-fresh-eligibility.service.ts`).
 */
const jobBase = {
  id: jobId,
  subject_id: lotId,
  stage: 'research',
  attempt_id: attemptId,
  attempt_number: '1',
  qualification: 'native_unverified',
  earlier_sessions: 0,
  start_fresh: { allowed: false, reason: 'session_not_replaceable' },
  proposals: [],
  questions: [],
} satisfies Partial<Job>

// The Overview: a reviewed lot with an existing Part and 40 pieces, then an Images session's
// question answered 37.

/**
 * Choosing the existing Part is Match's add stock decision, which skips Research
 * (`recordOperatorChoice` in `processing/match/choice.service.ts`); Match reading that Part queues
 * Images, in one event (`settleInTransaction` in `processing/match/settle.service.ts`).
 *
 * Reel A's note is the evidence review needs, or an unresolved warning would block marking it
 * reviewed (`hasSupportingEvidence` in `review/model.ts`, `warningIssues` and `checkedSelection` in
 * `review/selection.service.ts`). Review commits one event (`markReviewed` in
 * `review/mark-reviewed.service.ts`). Then a session is made for the waiting lot (`claimGroup` in
 * `processing/lot-claim.service.ts`) and its first turn runs: the claim, the provider
 * starting (`runSessionTurn` in `agents/session/session-runner.service.ts`, `recordSessionProgress`
 * in `agents/session/sessions.service.ts`), the question (the `ask` tool in `sessionTools`,
 * `agents/tools/handlers.service.ts`) and the turn's settlement, one event each.
 */
const reviewedHistory: CaptureStep[] = [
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
  ...events('part_read'),
  { kind: 'lot', id: lotId, quantity: { mode: 'set', value: '40' } },
  ...events('review', 'group_claim', 'claim', 'started', 'question', 'settle'),
]
const reviewedBatch = captureFrom(origin, reviewedHistory)

const PROMPT = 'How many are on Reel A?'
const ASSUMPTION = '40, as its label says'
const STEP = 'count'

/**
 * The session's question about its own lot, in one number step (`askOf` in
 * `agents/tools/handlers.service.ts`, `questionContent` in `processing/read.service.ts`). It is
 * inserted open at revision 1, asked now (`processingQuestions` in `processing/schema.ts`), on the
 * attempt's sealed input, and its job has a session history (`answeredQuestionFacts` in
 * `processing/questions/answered-questions.service.ts`).
 */
const question: ProcessingQuestionV2Dto = {
  id: questionId,
  job_id: jobId,
  attempt_id: attemptId,
  input_sha256: INPUT.asking,
  revision: '1',
  state: 'open',
  subject_id: lotId,
  schema_version: 'bench-intake-question/2',
  fields: ['quantity'],
  reason: 'Label is torn.',
  steps: [{ id: STEP, prompt: PROMPT, assumption: ASSUMPTION, answer: { kind: 'number' } }],
  asked_at: timeOf(origin, reviewedHistory, 'question'),
  session_history: true,
}

const asking: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: reviewedBatch.revision,
  // A native agent profile with its channel secret set (`configuredRunnerStatus` in
  // `processing/read.service.ts`).
  runner_status: 'native_unverified',
  archived: false,
  cursor: reviewedBatch.cursor,
  jobs: [
    {
      ...jobBase,
      stage: 'images',
      input_sha256: INPUT.asking,
      // Inserted at 1 (`processingJobs` in `processing/schema.ts`), +1 when a session is made for it
      // (`updateJobClaimed` in `processing/jobs/lot-jobs.repository.ts`), +1 running at the claim, +1
      // when the turn settled (`transitionAttempt` in `processing/state.service.ts`).
      revision: '4',
      // A turn that ends with its question open leaves the session waiting for input
      // (`attemptStateFor` in `agents/session/session-transition.service.ts`).
      state: 'waiting_for_user',
      session_state: 'waiting_input',
      // A waiting current attempt can be cancelled (`canCancelProcessingAttempt` in
      // `processing/state.service.ts`).
      can_cancel: true,
      continuation: continuationFor({
        session_state: 'waiting_input',
        attempt_state: 'waiting_for_user',
        current: true,
      }),
      questions: [question],
    },
  ],
}

/** The command that queued the asking attempt, which an answer's receipt names. */
const commandId = 'd0000000-0000-4000-8000-000000000004'

/**
 * The server after an answer, from what was sent (`answerSessionQuestion` in
 * `processing/sessions/session-answers.service.ts`): a number sets the lot's quantity through
 * Capture, which publishes once (`lockCaptureForEdit` in `capture/capture.service.ts`), then
 * `processing_changed` is published. The question is answered at revision 2 (`updateQuestionState`
 * in `processing/questions/questions.repository.ts`). The same session gets the answer as an inbox
 * item it hasn't read (`answerDeliveries` in
 * `processing/questions/answered-questions.service.ts`), so its job stays as it was until the wake
 * sweep queues it (`resumeOwed` in `agents/session/lot-delivery.service.ts`, `decideContinuation`
 * in `agents/session/continuation.service.ts`). The summary reads "value · basis" under the
 * step's prompt (`answeredValues`, `answerValueText` and `answerEffects` in
 * `processing/questions/answer-summary.ts`), and the receipt names the same attempt.
 */
function answeredWith(value: string, basis: 'counted' | 'estimated') {
  const capture = captureFrom(origin, [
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
        continuation: { action: 'queued', needs: [] },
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
                  step_id: STEP,
                  prompt: PROMPT,
                  text: `${value} · ${basis}`,
                  truncated: false,
                },
              ],
              effects: [{ kind: 'quantity', lot_id: lotId, value, basis }],
              delivery: { state: 'waiting', read_at: null },
            },
          },
        ],
      },
    ],
  }
  const receipt = {
    answer_id: answerId,
    question_id: questionId,
    attempt_id: attemptId,
    capture_revision: capture.revision,
    command_id: commandId,
  }
  return { capture, processing, receipt }
}

/** The answer the test gives: 37, counted. */
const ANSWER = { value: '37', basis: 'counted' } as const
const {
  capture: answeredBatch,
  processing: answeredProcessing,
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

// Counted as `projectAttention` in `attention/projection.ts` and `countStageWork` in
// `processing/steps.ts` count them: the question item carries its prompt and first assumption
// (`questionItems`), a changed lot's its label (`changedLotItems`). Match has settled the lot, so
// `matchWork` in `processing/match/work.service.ts` counts nothing.
const noMatch = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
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
      examine: idleStep,
      research: idleStep,
      images: { ...idleStep, jobs: 1, waiting: 1, questions: 1 },
    },
    match: { questions: 0, searching: 0 },
    match_work: {
      examine: noMatch,
      research: noMatch,
      open_questions: 0,
      held: { research: { choice: 0, other: 0 }, images: { choice: 0, other: 0 } },
    },
  },
  review: { to_check: 0, changed_after_review: 0, needs_answer: 1, to_decide: 0, records: 2 },
  changes: { ready: 1, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [
    {
      key: `question:${questionId}`,
      group: 'question',
      tab: 'processing',
      title: PROMPT,
      detail: ASSUMPTION,
      question: { steps: [{ kind: 'number', assumption: ASSUMPTION }] },
      route: `${batchId}/processing/images/${questionId}`,
    },
  ],
  items_truncated: false,
}

/**
 * After it: the new quantity left the lot's review behind (`lotReviewState` in
 * `operator-review/review-state.service.ts`), and the job still waits for its session to wake.
 */
const attentionAfter: BatchAttentionDto = {
  ...attentionBefore,
  revision: answeredBatch.revision,
  processing: {
    ...attentionBefore.processing,
    questions: 0,
    steps: { ...attentionBefore.processing.steps, images: { ...idleStep, jobs: 1, waiting: 1 } },
  },
  review: { to_check: 1, changed_after_review: 1, needs_answer: 0, to_decide: 0, records: 2 },
  changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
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

// The `?lot=` focus: two reels, each with a finished Research session.

/**
 * Neither lot has an identifier, so Check again asks about each (`checkMatches` in
 * `processing/match/match.service.ts`, `nextStep` in `processing/match/outcome.ts`), and answering
 * new Part queues its Research (`applyAnswers` in `processing/match/answers.service.ts`). Images'
 * own provider is off, so it queues nothing (`queuePlannedStages` in
 * `processing/match/queue.service.ts`). Research takes one lot a session, so each lot gets its own
 * (`claimGroup`), which runs one turn: the claim, the provider starting and the settlement
 * (`runSessionTurn`).
 */
const twoReelsHistory: CaptureStep[] = [
  ...created,
  { kind: 'add_part', id: partId, label: '10 kΩ resistors' },
  { kind: 'add_lot', id: lotId, label: 'Reel A', partId, note: 'Reel A: 10 kΩ 0603.' },
  { kind: 'add_lot', id: reelBId, label: 'Reel B', partId, note: 'Reel B: 10 kΩ 0603.' },
  ...events('check', 'asked', 'new_part', 'check', 'asked', 'new_part'),
  ...events('group_claim', 'group_claim'),
  ...events('claim', 'started', 'settle', 'claim', 'started', 'settle'),
]
const twoReels = captureFrom(origin, twoReelsHistory)

/**
 * A turn that ends with nothing open or pending leaves its session finished and its attempt ready
 * (`runSessionTurn`, `attemptStateFor`), at revision 4 as above; a ready attempt can't be cancelled
 * (`canCancelProcessingAttempt`).
 */
const finished = {
  revision: '4',
  state: 'ready',
  session_state: 'finished',
  can_cancel: false,
  continuation: continuationFor({
    session_state: 'finished',
    attempt_state: 'ready',
    current: true,
  }),
} satisfies Partial<Job>

const researched: ProcessingSnapshotDto = {
  batch_id: batchId,
  capture_revision: twoReels.revision,
  runner_status: 'native_unverified',
  archived: false,
  cursor: twoReels.cursor,
  jobs: [
    { ...jobBase, ...finished, input_sha256: INPUT.researchedA },
    {
      ...jobBase,
      ...finished,
      id: '31000000-0000-4000-8000-000000000003',
      subject_id: reelBId,
      attempt_id: '42000000-0000-4000-8000-000000000004',
      input_sha256: INPUT.researchedB,
    },
  ],
}

/**
 * Then Reel B renamed, a chat message sent to its session (`appendSessionInbox` in
 * `agents/tools/inbox.service.ts`) and the session woken for it (`queueSessionResume` in
 * `agents/session/session-runner.service.ts`): one event each.
 */
const wokenReels = captureFrom(origin, [
  ...twoReelsHistory,
  { kind: 'lot', id: reelBId, label: 'Reel B (cut tape)' },
  ...events('chat', 'wake'),
])

/**
 * Processing after them. A rename leaves a session's job as it was: its input stays current while
 * the job keeps the attempt (`inputCurrency` in `processing/jobs/job-state.service.ts`). The wake
 * queued Reel B's session again on the same attempt, which moved its job on by one revision
 * (`queueSessionResume`, `transitionAttempt`); a queued attempt can be cancelled.
 */
const researchedAfterWake: ProcessingSnapshotDto = {
  ...researched,
  capture_revision: wokenReels.revision,
  cursor: wokenReels.cursor,
  jobs: [
    researched.jobs[0],
    {
      ...researched.jobs[1],
      revision: '5',
      state: 'queued',
      session_state: 'queued',
      can_cancel: true,
      continuation: continuationFor({
        session_state: 'queued',
        attempt_state: 'queued',
        current: true,
      }),
    },
  ],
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

beforeAll(() => {
  // Each Processing read with the Capture read of the same server state.
  for (const [capture, processing] of [
    [reviewedBatch, asking],
    [answeredBatch, answeredProcessing],
    [twoReels, researched],
    [wokenReels, researchedAfterWake],
  ] as const) {
    validate('CaptureSnapshot', capture)
    validate('ProcessingSnapshot', processing)
    expect(processingProblem(processing, capture)).toBeUndefined()
  }
  validate('ProcessingAnswerReceipt', receipt)
  validate('BatchAttention', attentionBefore)
  validate('BatchAttention', attentionAfter)
  // The records count and decisions come from the projection the server's attention reads. The
  // lot's Part is already chosen, so Match's read adds none and is left out.
  for (const [capture, processing, attention] of [
    [reviewedBatch, asking, attentionBefore],
    [answeredBatch, answeredProcessing, attentionAfter],
  ] as const) {
    const { records } = projectRecords({
      settings: DEFAULT_DECISION_SETTINGS,
      capture,
      processing,
      lotGroups: null,
    })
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
      // The route refuses a command without an ID-shaped idempotency key (`commandKey` in `api/request.ts`).
      if (!COMMAND_KEY.test(key)) {
        throw new Error('idempotency_key_required')
      }
      // The server checks the answer's shape (`answerQuestion` in
      // `processing/questions/answers.service.ts`).
      validate('ProcessingAnswer', body)
      // This test submits once; a replay would get the retained receipt (`adoptRetainedAnswer`).
      if (answered) {
        throw new Error('a second answer is outside this single-submit test')
      }
      // Capture is locked at the revision the answer names (`lockCaptureForEdit` in
      // `capture/capture.service.ts`).
      if (body.expected_capture_revision !== reviewedBatch.revision) {
        throw new Error('revision_conflict')
      }
      // The answer is taken only for this batch's open question, at its revision, on its job's
      // current attempt and sealed input (`answerSessionQuestion` in
      // `processing/sessions/session-answers.service.ts`).
      if (batch !== batchId || id !== questionId) {
        throw new Error('question_not_found')
      }
      const current =
        body.attempt_id === question.attempt_id &&
        body.expected_question_revision === question.revision &&
        body.input_sha256 === question.input_sha256
      if (!current) {
        throw new Error('stale_question')
      }
      // A stepped question takes a `/2` answer (`answerPlan` in
      // `processing/sessions/session-answers.service.ts`) with one value for each of its steps
      // (`steppedAnswerEffects` in `processing/questions/stepped-answers.ts`).
      if (
        body.schema_version !== 'bench-intake-answer/2' ||
        body.steps.length !== 1 ||
        body.steps[0].step_id !== STEP
      ) {
        throw new Error('invalid_answer')
      }
      const { value } = body.steps[0]
      // The server also takes a number step answered in words; this test never sends one.
      if (value.kind !== 'number') {
        throw new Error('an answer that is not a number is outside this test')
      }
      answered = answeredWith(value.value, value.basis)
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
  expect(within(asked).getByText(PROMPT)).toBeInTheDocument()

  view.rerender(ui(`${batchId}/processing/images/${questionId}`))
  await user.type(await screen.findByLabelText('Quantity'), ANSWER.value)
  await user.click(screen.getByRole('button', { name: 'Send answer' }))
  // The fake takes the answer only as the server would, and moves to the state it makes.
  await waitFor(() => expect(heldAttentionRead).toBe(true))

  // Once the new revision is on screen, its items wait for their own read.
  view.rerender(ui(`${batchId}/processing/overview`))
  await waitFor(() => {
    const pending = screen.getByRole('region', { name: 'Needs you' })
    expect(within(pending).queryByText(PROMPT)).not.toBeInTheDocument()
    expect(within(pending).getByText('Updating…')).toBeInTheDocument()
  })

  await act(async () => nextAttention.resolve(attentionAfter))
  const landed = screen.getByRole('region', { name: 'Needs you' })
  const changed = await within(landed).findByRole('region', { name: 'Lots · Review' })
  expect(within(changed).getByText('Reel A')).toBeInTheDocument()
  expect(within(landed).queryByText(PROMPT)).not.toBeInTheDocument()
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

  // The server moved on while the tab was closed: Reel B was renamed and its session woken.
  await act(async () => capture.resolve(wokenReels))
  await waitFor(() => expect(document.querySelector('[data-display-only]')).toBeNull())
  const liveCard = document.querySelector('[data-highlighted]')
  expect(liveCard).toHaveTextContent('Reel B (cut tape) · research')
  expect(document.querySelectorAll('[data-highlighted]')).toHaveLength(1)
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(liveCard))

  await waitFor(() => expect(processing.read).toHaveBeenCalled())
  await act(async () => processingRead.resolve(researchedAfterWake))
  // Reel B's session is queued again with nothing published, so the page brings its "no output
  // yet" entry into view.
  const entry = (await screen.findByText('No Research output for this lot yet')).closest(
    '[data-focused-lot]',
  )
  expect(entry).toHaveAccessibleName('Reel B (cut tape)')
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(entry))
})
