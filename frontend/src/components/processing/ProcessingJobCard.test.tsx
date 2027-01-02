import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import type {
  CaptureSnapshotDto,
  ProcessingJobDto,
  ProcessingQuestionV2Dto,
} from '@invimport/contracts'
import {
  captureLot,
  captureNote,
  captureSnapshot,
  processingJob,
  processingSnapshot,
  TEST_IDS,
  testId,
} from '@invimport/contracts/testing'
import { ProcessingJobCard } from './ProcessingJobCard'

const batch = { lots: [{ id: 'l1', label: 'Reels' }], parts: [] } as unknown as CaptureSnapshotDto

const job = (subject: string | null) =>
  ({
    id: 'j',
    subject_id: subject,
    stage: subject ? 'research' : 'examine',
    state: 'running',
    can_cancel: true,
    attempt_number: 1,
    qualification: 'fixture_only',
    questions: [],
    proposals: [],
  }) as unknown as ProcessingJobDto

it('names the batch for the Examine lead session and the lot otherwise', () => {
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
  const { unmount } = render(<ProcessingJobCard job={job(null)} {...props} />)
  expect(screen.getByRole('heading', { name: 'Whole batch · examine' })).toBeInTheDocument()
  unmount()
  render(<ProcessingJobCard job={job('l1')} {...props} />)
  expect(screen.getByRole('heading', { name: 'Reels · research' })).toBeInTheDocument()
})

it('says a job ended with no session, beside what its earlier one found', () => {
  const capture = captureSnapshot({ revision: '2', lots: [captureLot()] })
  const props = { batch: capture, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
  const photo = {
    kind: 'media_version' as const,
    evidence_id: TEST_IDS.evidence,
    version_id: TEST_IDS.version,
    sha256: 'b'.repeat(64),
  }
  const value: ProcessingJobDto['proposals'][number]['value'] = {
    schema_version: 'research/1',
    subject_id: TEST_IDS.lot,
    summary: 'Identity 74HC00.',
    sources: [photo],
    relies_on: { fields: ['research'], sources: [photo] },
  }
  const ended = processingJob(
    {
      state: 'failed',
      proposals: [
        {
          id: testId('d', 1),
          message_id: testId('d', 2),
          value,
          currentness: { state: 'current' },
        },
      ],
    },
    { ended: true },
  )

  render(<ProcessingJobCard job={ended} {...props} />)

  expect(screen.getByText(/^Ended before a session took it/)).toBeVisible()
  expect(screen.getByText('Identity 74HC00.')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent(
    /so none started. If it still needs this step.*unless you already have.*Then queue it again. That starts both/,
  )
  expect(screen.queryByRole('button', { name: /Cancel/ })).not.toBeInTheDocument()
})

it('offers to cancel the wait of a lot no session has, rather than an attempt', () => {
  const capture = captureSnapshot({ revision: '2', lots: [captureLot()] })
  const props = { batch: capture, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
  const waiting = processingJob({ state: 'unclaimed', blocked_code: 'media_input_capacity' })
  render(<ProcessingJobCard job={waiting} {...props} />)

  expect(screen.getByRole('button', { name: 'Cancel waiting' })).toBeEnabled()
  expect(screen.getByRole('status')).toHaveTextContent(/more photos, documents and notes/)
})

it('labels stale candidates, and those with a question open', () => {
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }

  const proposal = (id: string, summary: string, currentness: unknown) => ({
    id,
    message_id: id,
    value: { subject_id: 'l1', summary, sources: [] },
    currentness,
  })

  render(
    <ProcessingJobCard
      job={
        {
          ...job('l1'),
          proposals: [
            proposal('p1', 'Identity 74HC00.', { state: 'stale', reason: 'operator_correction' }),
            proposal('p2', 'Estimated 10.', { state: 'provisional' }),
            proposal('p3', 'Markings read.', { state: 'current' }),
          ],
        } as unknown as ProcessingJobDto
      }
      {...props}
    />,
  )
  expect(screen.getByText('Stale · you corrected what it relied on')).toBeVisible()
  expect(screen.getByText('Question open')).toBeVisible()
  expect(screen.getAllByText(/Stale|Question open/)).toHaveLength(2)
})

it('tells a lot’s facts record from its identity candidates', () => {
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }

  const proposal = (id: string, schema: string, summary: string) => ({
    id,
    message_id: id,
    value: { schema_version: schema, subject_id: 'l1', summary, sources: [] },
  })

  render(
    <ProcessingJobCard
      job={
        {
          ...job(null),
          proposals: [
            proposal('f', 'examine-facts/1', 'About 100 on cut tape.'),
            proposal('i', 'examine-identity/2', 'Yageo RC0603.'),
          ],
        } as unknown as ProcessingJobDto
      }
      {...props}
    />,
  )

  expect(screen.getByText('Facts:').parentElement).toHaveTextContent(
    'Facts: About 100 on cut tape.',
  )
  expect(screen.getByText('Candidate:').parentElement).toHaveTextContent('Candidate: Yageo RC0603.')
})

it('shows a stepped question by its title, step count, reason and assumptions, and a one-step one by its prompt', () => {
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
  const open = {
    job_id: '00000000-0000-4000-8000-000000000001',
    attempt_id: '00000000-0000-4000-8000-000000000002',
    input_sha256: 'a'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: 'l1',
  } as const
  const stepped = {
    ...open,
    id: 'q2',
    schema_version: 'bench-intake-question/2',
    fields: ['identity'],
    title: 'Same Part, and where it goes',
    reason: 'The date codes differ.',
    steps: [
      {
        id: 'same',
        prompt: 'Same Part?',
        assumption: 'Same Part',
        answer: {
          kind: 'choice',
          other: false,
          options: [
            { id: 'y', label: 'Yes' },
            { id: 'n', label: 'No' },
          ],
        },
      },
      { id: 'where', prompt: 'Where?', assumption: 'Drawer R3', answer: { kind: 'text' } },
    ],
  } satisfies ProcessingQuestionV2Dto
  const oneStep = {
    ...open,
    id: 'q1',
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'Folded label.',
    steps: [
      {
        id: 'count',
        prompt: 'How many reels?',
        assumption: 'One reel',
        answer: { kind: 'number' },
      },
    ],
  } satisfies ProcessingQuestionV2Dto
  render(<ProcessingJobCard job={{ ...job('l1'), questions: [stepped, oneStep] }} {...props} />)
  expect(screen.getByText('Same Part, and where it goes')).toBeVisible()
  expect(screen.getByText('2 steps · The date codes differ.')).toBeVisible()
  expect(screen.getByText('Continuing on: Same Part · Drawer R3')).toBeVisible()
  expect(screen.getByText('How many reels?')).toBeVisible()
  expect(screen.getByText('Continuing on: One reel')).toBeVisible()
})

it('explains candidates behind a help button rather than under each one', async () => {
  const user = userEvent.setup()
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
  render(
    <ProcessingJobCard
      job={
        {
          ...job('l1'),
          proposals: [
            {
              id: 'p1',
              message_id: 'p1',
              value: { subject_id: 'l1', summary: 'Identity 74HC00.', sources: [] },
              currentness: { state: 'current' },
            },
          ],
        } as unknown as ProcessingJobDto
      }
      {...props}
    />,
  )

  expect(screen.queryByText(/do not replace your selections/)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'About candidates' }))
  const help = await screen.findByRole('dialog', { name: 'About candidates' })
  expect(help).toHaveTextContent(/never replace the values you chose/)
})

it('reads queued work in a paused batch as Paused, and a running turn as Working', () => {
  const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn(), paused: true }
  const { unmount } = render(
    <ProcessingJobCard job={{ ...job('l1'), state: 'queued' } as ProcessingJobDto} {...props} />,
  )
  expect(screen.getByText('Paused')).toBeInTheDocument()
  unmount()

  render(<ProcessingJobCard job={job('l1')} {...props} />)
  expect(screen.getByText('Working')).toBeInTheDocument()
})

it('says a superseded attempt’s inputs changed, without claiming a newer attempt exists', () => {
  render(
    <ProcessingJobCard
      job={{ ...job('l1'), state: 'superseded' } as ProcessingJobDto}
      batch={batch}
      disabled={false}
      cancel={vi.fn()}
      chooseQuestion={vi.fn()}
    />,
  )
  expect(screen.getByText(/Its inputs changed since it ran/)).toBeInTheDocument()
  expect(screen.queryByText(/newer attempt/)).toBeNull()
})

// The card words the read's continuation (the server's `decideContinuation`).
it.each([
  [
    'interrupted',
    'interrupted',
    { action: 'message', needs: [] },
    'Attempt 1 · Interrupted. Send the session a message to continue it.',
    'Interrupted',
  ],
  [
    'interrupted',
    'resume_unavailable',
    { action: 'fresh', needs: [], stopped: 'resume_unavailable' },
    "Attempt 1 · This session can't be resumed. Start a fresh session.",
    'Failed',
  ],
  // The cancel commits the job before the worker settles the session row (`cancelProcessing` in `jobs.service.ts`).
  [
    'cancelled',
    'interrupted',
    { action: 'fresh', needs: [], stopped: 'cancelled' },
    "Attempt 1 · This session was cancelled, so it won't continue. Start a fresh session.",
    'Not started',
  ],
  [
    'interrupted',
    'interrupted',
    { action: 'message', needs: ['resume_agents'] },
    "Attempt 1 · Interrupted. The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
    'Interrupted',
  ],
  [
    'interrupted',
    'interrupted',
    { action: 'message', needs: ['resume_agents', 'unarchive'] },
    "Attempt 1 · Interrupted. The batch's agents are paused. The batch is archived. Resume the batch's agents, then press Resume archived batch, then send the session a message to continue it.",
    'Interrupted',
  ],
] as const)(
  'a %s attempt whose session is %s, continuing by %o, reads %s',
  (state, sessionState, continuation, line, word) => {
    const props = { batch, disabled: false, cancel: vi.fn(), chooseQuestion: vi.fn() }
    render(
      <ProcessingJobCard
        job={
          {
            ...job('l1'),
            state,
            session_state: sessionState,
            continuation,
          } as unknown as ProcessingJobDto
        }
        {...props}
      />,
    )
    expect(screen.getByText(line)).toBeVisible()
    expect(screen.getByText(word, { selector: 'span' })).toBeVisible()
  },
)

it.each([
  // The attachment's upload, preparation and choice publish three more events.
  [
    'unsupported_processing_input',
    '9',
    /waits until that attachment is set to Not chosen in Review/,
  ],
  [
    'retained_evidence_required',
    '6',
    /add a photo in Capture and choose this lot under “This evidence supports”.* “Write a note” also works, but that note counts for every lot/,
  ],
] as const)(
  'tells the operator what keeps a waiting lot from a session: %s',
  (code, sequence, advice) => {
    const part = {
      id: testId('3', 1),
      label: 'Crystal',
      revision: '1',
      choice: { mode: 'unset' as const },
    }
    const lot = captureLot({ part_subject_id: part.id })
    // The batch, its Part and its lot, then Check again, its settlement and the decision that queues
    // the lot, with the empty notes Capture writes for the batch and the lot.
    const capture = captureSnapshot({
      revision: '3',
      parts: [part],
      lots: [lot],
      notes: [captureNote(), captureNote({ id: testId('3', 2), subject_id: lot.id })],
      cursor: { stream_id: TEST_IDS.stream, sequence },
    })
    const { jobs } = processingSnapshot(capture, {
      jobs: [
        processingJob({
          id: testId('9', 1),
          stage: 'images',
          state: 'unclaimed',
          blocked_code: code,
        }),
        processingJob({ state: 'unclaimed', blocked_code: code }),
      ],
    })
    for (const job of jobs) {
      const { unmount } = render(
        <ProcessingJobCard
          job={job}
          batch={capture}
          disabled={false}
          cancel={vi.fn()}
          chooseQuestion={vi.fn()}
        />,
      )
      expect(screen.getByRole('heading', { name: `Packet A · ${job.stage}` })).toBeVisible()
      expect(screen.getByText('Waiting for a session.')).toBeVisible()
      expect(screen.getByRole('status')).toHaveTextContent(advice)
      unmount()
    }
  },
)
