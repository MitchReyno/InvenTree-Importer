import { sessionList, sessionRow } from '#/test/agent-sessions'
import { sessionPageHref } from '#/navigation/batch-route'
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { deferred } from '#/test/deferred'
import { pushLine } from '#/test/pushed-line'
import {
  clearPending,
  editPending,
  pendingMessage,
  useHeldPendingMessages,
} from '#/processing/pending-messages'
import {
  chatDraftKey,
  clearPendingSends,
  pendingSendKey,
  UNPINNED_SESSION,
} from '#/processing/pending-sends'
import { IntakeRequestError } from '@invimport/contracts/client'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import {
  validate,
  type CaptureSnapshotDto,
  type ProcessingQuestionDto,
  type ProcessingSnapshotDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { ProcessingWorkspace } from './ProcessingWorkspace'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider } from '#/context'
import { agentSettings } from '#/test/agent-settings'
import { attemptHeader, history as sessionHistory, input } from '#/test/session-history'
import {
  attemptId,
  batch,
  batchId,
  clientFixture,
  jobId,
  mount,
  mountSessionDrawer,
  mountView,
  questionId,
  scope,
  snapshot,
  subjectId,
  waitingHistory,
} from '#/test/processing-workspace'

afterEach(() => {
  onlineManager.setOnline(true)
  act(() => {
    clearPending('')
    clearPendingSends()
  })
})

test('the batch is shown paused from its own read, whatever the account-wide list holds', async () => {
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue({
      ...snapshot,
      jobs: [{ ...snapshot.jobs[0], session_state: 'running', chat_eligible: true }],
      paused: true,
    }),
  }
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ApiClientsProvider
        value={{
          agents: {
            sessions: vi.fn(async () =>
              sessionList({ paused_batch_ids: [], paused_truncated: true }),
            ),
            settings: vi.fn(async () => agentSettings('1', null, { session_concurrency: 1 })),
            pause: vi.fn(async () => undefined),
          },
        }}
      >
        <ProcessingWorkspace
          batch={batch}
          client={client as ProcessingClient}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
  expect(await screen.findByRole('button', { name: 'Resume' })).toBeVisible()
})

test.each([true, false])(
  'sessions whose list can’t be read say so, and keep any rows it gave: %s',
  async (readOnce) => {
    const working = sessionRow({
      job_id: jobId,
      attempt_id: attemptId,
      batch_id: batchId,
      subject_id: subjectId,
      stage: 'images',
      state: 'running',
      session_state: 'running',
      occupies_lane: true,
      latest_status: { text: 'Reading the datasheet', at: '2026-11-06T01:00:00.000Z' },
    })
    const sessions = vi.fn().mockRejectedValue(new Error('offline'))
    if (readOnce) {
      sessions.mockResolvedValueOnce(sessionList({ sessions: [working] }))
    }
    const cache = createServerQueryClient()
    render(
      <ServerStateProvider scope={scope} client={cache}>
        <ApiClientsProvider
          value={{
            agents: {
              sessions,
              settings: vi.fn(async () => agentSettings('1', null, { session_concurrency: 1 })),
            },
          }}
        >
          <ProcessingWorkspace
            batch={batch}
            client={clientFixture() as ProcessingClient}
            view="images"
            navigate={vi.fn()}
            onDirtyChange={vi.fn()}
            onSaved={vi.fn().mockResolvedValue(undefined)}
          />
        </ApiClientsProvider>
      </ServerStateProvider>,
    )
    const head = (await screen.findByRole('heading', { name: 'Images' })).parentElement!
    if (readOnce) {
      await waitFor(() => expect(head).toHaveTextContent('1 session'))
      expect(head).not.toHaveTextContent('Status unavailable')
      // A live hint, whose reads then fail.
      act(() => freshReads(cache).noteHint())
      await act(() =>
        cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'agent-sessions') }),
      )
    }
    await waitFor(() => expect(head).toHaveTextContent('Status unavailable'), { timeout: 5000 })
    expect(screen.queryAllByRole('button', { name: /^Open session: Images/ })).toHaveLength(
      readOnce ? 1 : 0,
    )
    // A row kept from before isn't updating: the heading says it can't be read.
    await waitFor(() => expect(screen.queryByText(/Reading the datasheet · Updating…/)).toBeNull())
    if (readOnce) {
      expect(screen.getByText('Reading the datasheet')).toBeVisible()
    }
  },
)

/** Renders Overview with one Agents-list row for the job, then clicks it. */
async function openListedRow(jobs: ProcessingSnapshotDto['jobs'], row: { attempt_id: string }) {
  onTestFinished(() => {
    location.hash = ''
  })
  const client = { ...clientFixture(), read: vi.fn().mockResolvedValue({ ...snapshot, jobs }) }
  render(
    <ServerStateProvider scope={scope} client={createServerQueryClient()}>
      <ApiClientsProvider
        value={{
          agents: {
            sessions: vi.fn(async () =>
              sessionList({
                sessions: [
                  sessionRow({
                    job_id: jobId,
                    attempt_id: row.attempt_id,
                    batch_id: batchId,
                    subject_id: subjectId,
                    stage: 'images',
                    state: 'failed',
                    session_state: 'failed',
                    latest_status: {
                      text: 'Reading the datasheet',
                      at: '2026-11-06T01:00:00.000Z',
                    },
                  }),
                ],
              }),
            ),
            settings: vi.fn(async () => agentSettings('1', null, { session_concurrency: 1 })),
            pause: vi.fn(async () => undefined),
          },
        }}
      >
        <ProcessingWorkspace
          batch={batch}
          client={client as ProcessingClient}
          view="overview"
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={vi.fn().mockResolvedValue(undefined)}
        />
      </ApiClientsProvider>
    </ServerStateProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: /^Open session: Images/ }))
}

test('a failed session whose lots wait for another claim opens its page, having no drawer', async () => {
  await openListedRow(
    [
      {
        id: jobId,
        subject_id: subjectId,
        stage: 'images',
        revision: '3',
        state: 'unclaimed',
        can_cancel: true,
        proposals: [],
        questions: [],
      },
    ],
    { attempt_id: attemptId },
  )
  expect(location.hash).toBe(sessionPageHref(batchId, 'images', jobId, attemptId))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a listed session whose lot has left the read opens its page', async () => {
  await openListedRow([], { attempt_id: attemptId })
  expect(location.hash).toBe(sessionPageHref(batchId, 'images', jobId, attemptId))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a listed session older than the lot’s live one opens its page, not the newer drawer', async () => {
  await openListedRow(
    [{ ...snapshot.jobs[0], stage: 'images', session_state: 'running', chat_eligible: true }],
    {
      attempt_id: '40000000-0000-4000-8000-000000000099',
    },
  )
  // The older session's own page, not the lot's newer one.
  expect(location.hash).toBe(
    sessionPageHref(batchId, 'images', jobId, '40000000-0000-4000-8000-000000000099'),
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a question URL pins its first read without ever showing the question as unavailable', async () => {
  const added: string[] = []
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach((node) => added.push(node.textContent ?? ''))
    }
  })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  try {
    const client = clientFixture()
    const mounted = mount(client)
    expect(await screen.findByLabelText('Quantity')).toBeVisible()
    const newer = structuredClone(snapshot)
    newer.capture_revision = '9'
    client.read.mockResolvedValue(newer)
    await act(async () => {
      await mounted.cache.refetchQueries()
    })
    expect(screen.getByLabelText('Quantity')).toBeVisible()
    observer
      .takeRecords()
      .forEach((record) => record.addedNodes.forEach((node) => added.push(node.textContent ?? '')))
    expect(added.some((text) => text.includes('pinned question is unavailable'))).toBe(false)
  } finally {
    observer.disconnect()
  }
})

test('returning to a route reopens only the session its link names, not an earlier drawer', async () => {
  const withSession: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [{ ...snapshot.jobs[0], session_state: 'waiting_input', chat_eligible: true }],
  }
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(withSession),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
  } as ProcessingClient
  const cache = createServerQueryClient()
  const props = {
    batch,
    client,
    questionId,
    navigate: vi.fn(),
    onDirtyChange: vi.fn(),
    onSaved: vi.fn().mockResolvedValue(undefined),
  }
  const view = render(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace {...props} view="overview" />
    </ServerStateProvider>,
  )
  await userEvent.click(
    await screen.findByRole('button', { name: 'Open session: Examine · Packet A' }),
  )
  expect(screen.getByRole('dialog', { name: 'Examine · Packet A' })).toBeInTheDocument()

  // The link's route is the Examine step with the same question.
  view.rerender(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace {...props} view="examine" />
    </ServerStateProvider>,
  )
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  view.rerender(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace {...props} view="overview" />
    </ServerStateProvider>,
  )
  expect(screen.queryByRole('dialog', { name: 'Examine · Packet A' })).not.toBeInTheDocument()
})

/** A Research session waiting on one stepped question about Packet A. */
function steppedResearchSnapshot() {
  const value: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [
      {
        ...snapshot.jobs[0],
        stage: 'research',
        session_state: 'waiting_input',
        chat_eligible: true,
        questions: [
          {
            id: questionId,
            job_id: jobId,
            attempt_id: attemptId,
            input_sha256: 'a'.repeat(64),
            revision: '1',
            state: 'open',
            subject_id: subjectId,
            schema_version: 'bench-intake-question/2',
            fields: ['identity'],
            title: 'Packet A and stock #1712',
            reason: 'Stock #1712 has the same Part, date code and bin.',
            steps: [
              {
                id: 'same_tube',
                prompt: 'Is Packet A the tube already in stock?',
                assumption: 'Treating it as new until you say.',
                answer: {
                  kind: 'choice',
                  options: [
                    { id: 'same', label: 'Same tube as stock #1712' },
                    { id: 'new', label: 'Different tube: add new stock' },
                  ],
                  other: false,
                },
              },
              {
                id: 'note',
                prompt: 'Anything to add?',
                assumption: 'Nothing to add.',
                answer: { kind: 'text' },
              },
            ],
          },
        ],
      },
    ],
  }
  validate('ProcessingSnapshot', value)
  return value
}

test('a stepped drawer question is answered with live option cards, and a refused step stays editable', async () => {
  const user = userEvent.setup()
  const { client } = mountSessionDrawer(steppedResearchSnapshot())
  client.answer
    .mockRejectedValueOnce(new IntakeRequestError(422, 'invalid_answer', 'note'))
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
  const drawer = await screen.findByRole('dialog', { name: 'Research · Packet A' })
  const form = await within(drawer).findByRole('form', {
    name: 'Session question: Packet A and stock #1712',
  })
  expect(within(form).getByText('Step 1 of 2')).toBeVisible()
  // The options are live cards: picking one chooses it, sending waits for Send.
  await user.click(within(form).getByRole('radio', { name: /Different tube: add new stock/ }))
  expect(client.answer).not.toHaveBeenCalled()
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.type(within(form).getByLabelText('Your answer'), 'Bent leads')
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))

  // Confirmed through perform(): the named step shows why and stays editable.
  expect(await within(form).findByText('Step 2 of 2')).toBeVisible()
  expect(within(form).getByText(/This answer wasn’t accepted/)).toBeVisible()
  expect(within(drawer).queryByText(/Command not confirmed/)).toBeNull()
  const box = within(form).getByLabelText('Your answer')
  expect(box).toBeEnabled()
  await user.clear(box)
  await user.type(box, 'Leads are fine')
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))

  // An uncertain failure keeps the exact payload and key for the retry.
  const retry = await within(form).findByRole('button', { name: 'Try again' })
  const answered = steppedResearchSnapshot()
  answered.jobs[0].questions[0].state = 'answered'
  client.read.mockResolvedValue(answered)
  await user.click(retry)
  // Once saved, the question folds under Answered and focus goes to that heading.
  await waitFor(() => expect(screen.queryByRole('form', { name: /^Session question/ })).toBeNull())
  await waitFor(() =>
    expect(
      within(screen.getByRole('dialog')).getByRole('heading', { name: /^Answered/ }),
    ).toHaveFocus(),
  )
  const calls = client.answer.mock.calls
  expect(calls).toHaveLength(3)
  expect(calls[1][2]).toEqual(
    expect.objectContaining({
      schema_version: 'bench-intake-answer/2',
      steps: [
        { step_id: 'same_tube', value: { kind: 'choice', option_id: 'new' } },
        { step_id: 'note', value: { kind: 'text', text: 'Leads are fine' } },
      ],
    }),
  )
  expect(calls[2]).toEqual(calls[1])
  expect(calls[1][3]).not.toBe(calls[0][3])
})

test('a refused stepped answer whose refresh then fails says it wasn’t accepted, not unconfirmed', async () => {
  const user = userEvent.setup()
  const { client } = mountSessionDrawer(steppedResearchSnapshot())
  const drawer = await screen.findByRole('dialog', { name: 'Research · Packet A' })
  const form = await within(drawer).findByRole('form', {
    name: 'Session question: Packet A and stock #1712',
  })
  await user.click(within(form).getByRole('radio', { name: /Same tube as stock #1712/ }))
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.type(within(form).getByLabelText('Your answer'), 'Bent leads')
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  client.answer.mockRejectedValueOnce(new IntakeRequestError(422, 'invalid_answer', 'note'))
  client.read.mockRejectedValue(new Error('read failed'))
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))
  expect(
    await within(drawer).findByText(
      /The answer wasn’t accepted, and current status is unavailable/,
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText(/original delivery identity are kept/)).toBeNull()
  expect(within(form).getByLabelText('Your answer')).toHaveValue('Bent leads')
})

/** Answers both steps of the drawer's question and sends them. */
async function sendSteppedAnswer(user: ReturnType<typeof userEvent.setup>) {
  const drawer = await screen.findByRole('dialog', { name: 'Research · Packet A' })
  const form = await within(drawer).findByRole('form', {
    name: 'Session question: Packet A and stock #1712',
  })
  await user.click(within(form).getByRole('radio', { name: /Same tube as stock #1712/ }))
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.type(within(form).getByLabelText('Your answer'), 'Bent leads')
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))

  return { drawer, form }
}

function supersededRead() {
  const read = steppedResearchSnapshot()
  read.jobs[0].questions[0].state = 'superseded'
  return read
}

function movedRead() {
  return { ...steppedResearchSnapshot(), capture_revision: '9' }
}

test.each([
  ['stale_question', supersededRead, /This question is superseded/],
  ['revision_conflict', movedRead, /Its saved context changed since you started/],
])(
  'an answer refused with %s keeps the draft, says why and isn’t called unconfirmed',
  async (code, nextRead, reason) => {
    const user = userEvent.setup()
    const { client } = mountSessionDrawer(steppedResearchSnapshot())
    client.answer.mockImplementationOnce(() => {
      client.read.mockResolvedValue(nextRead())
      return Promise.reject(new IntakeRequestError(412, code))
    })
    const { form } = await sendSteppedAnswer(user)

    expect(await within(form).findByText(reason)).toBeVisible()
    expect(within(form).getByText('Bent leads')).toBeVisible()
    expect(within(form).queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByText(/not confirmed/)).toBeNull()
    expect(client.answer).toHaveBeenCalledOnce()
  },
)

test('an answer refused for another reason says why, keeps the draft and can be sent again', async () => {
  const user = userEvent.setup()
  const { client } = mountSessionDrawer(steppedResearchSnapshot())
  client.answer.mockRejectedValueOnce(new IntakeRequestError(409, 'batch_archived'))
  const { form } = await sendSteppedAnswer(user)

  expect(await within(form).findByText('Resume this batch before changing it.')).toBeVisible()
  expect(within(form).getByText('Bent leads')).toBeVisible()
  expect(within(form).queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(screen.queryByText(/not confirmed/)).toBeNull()
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))
  await waitFor(() => expect(client.answer).toHaveBeenCalledTimes(2))
  const [first, second] = client.answer.mock.calls
  expect(second[3]).not.toBe(first[3])
})

test('a resent answer refused before the server looked for it stays unconfirmed, a failed refresh included', async () => {
  const user = userEvent.setup()
  const { client } = mountSessionDrawer(steppedResearchSnapshot())
  client.answer
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockImplementationOnce(() => {
      client.read.mockRejectedValue(new Error('read failed'))
      return Promise.reject(new IntakeRequestError(400, 'invalid_request'))
    })
  const { drawer, form } = await sendSteppedAnswer(user)
  await user.click(await within(form).findByRole('button', { name: 'Try again' }))

  expect(
    await within(drawer).findByText(/^Current status is unavailable. The answer form says/),
  ).toBeVisible()
  expect(within(form).getByText(/the server didn’t answer/)).toBeVisible()
  expect(screen.queryByText(/wasn’t accepted/)).toBeNull()
  const [first, second] = client.answer.mock.calls
  expect(second).toEqual(first)
})

test('a moved-on refusal whose refresh then fails doesn’t offer to send the answer again', async () => {
  const user = userEvent.setup()
  const { client } = mountSessionDrawer(steppedResearchSnapshot())
  client.answer.mockRejectedValueOnce(new IntakeRequestError(412, 'stale_question'))
  await screen.findByRole('form', { name: 'Session question: Packet A and stock #1712' })
  client.read.mockRejectedValue(new Error('read failed'))
  const { drawer, form } = await sendSteppedAnswer(user)

  expect(
    await within(drawer).findByText(/current status is unavailable. Your answer is kept/),
  ).toBeVisible()
  expect(screen.queryByText(/before sending it again/)).toBeNull()
  expect(within(form).getByRole('button', { name: 'Send 2 answers' })).toBeDisabled()
})

test('a stepped answer sent from the drawer leaves Needs you and shows in the history beside an earlier answer', async () => {
  const user = userEvent.setup()
  const answered = steppedResearchSnapshot()
  answered.jobs[0].questions[0].state = 'answered'
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(steppedResearchSnapshot()),
    history: vi.fn().mockResolvedValue(waitingHistory()),
    chat: vi.fn(),
    answer: vi.fn().mockImplementation(() => {
      client.read.mockResolvedValue(answered)
      // The next session read holds an earlier one-step answer and this one.
      client.history.mockResolvedValue(
        sessionHistory(
          [
            input(2, 5, {
              kind: 'answer',
              answer: {
                question_id: questionId,
                answer_id: 'c0000000-0000-4000-8000-0000000000e3',
                steps: [
                  {
                    step_id: 'same_tube',
                    value: { kind: 'choice', option_id: 'same', label: 'Same tube as stock #1712' },
                  },
                  { step_id: 'note', value: { kind: 'text', text: 'Bent leads' } },
                ],
              },
              effects: [],
            }),
            input(1, 4, {
              kind: 'answer',
              answer: {
                question_id: 'c0000000-0000-4000-8000-0000000000e1',
                answer_id: 'c0000000-0000-4000-8000-0000000000e2',
                steps: [
                  { step_id: 'count', value: { kind: 'number', value: '12', basis: 'counted' } },
                ],
              },
              effects: [],
            }),
          ],
          { attempts: [attemptHeader({ state: 'queued', session_state: 'queued' })] },
        ),
      )
      return Promise.resolve()
    }),
  } satisfies ProcessingClient
  const { queryClient } = mountView(client, 'overview', jobId)
  // Needs you is on the page behind the open drawer, so hidden from the accessibility tree.
  const needsYou = await screen.findByRole('region', { name: 'Needs you', hidden: true })
  expect(
    within(needsYou).getByRole('link', { name: 'Answer: Packet A and stock #1712', hidden: true }),
  ).toBeInTheDocument()
  const drawer = await screen.findByRole('dialog')
  const form = await within(drawer).findByRole('form', {
    name: 'Session question: Packet A and stock #1712',
  })
  await user.click(within(form).getByRole('radio', { name: /Same tube as stock #1712/ }))
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.type(within(form).getByLabelText('Your answer'), 'Bent leads')
  await user.click(within(form).getByRole('button', { name: 'Next' }))
  await user.click(within(form).getByRole('button', { name: 'Send 2 answers' }))
  await waitFor(() =>
    expect(
      within(screen.getByRole('region', { name: 'Needs you', hidden: true })).queryByRole('link', {
        name: 'Answer: Packet A and stock #1712',
        hidden: true,
      }),
    ).toBeNull(),
  )
  // The saved answer's batch event invalidates the scoped reads, the session's included.
  await act(() => queryClient.invalidateQueries())
  const log = await within(screen.getByRole('dialog')).findByRole('list', {
    name: 'Session history',
  })
  // Each answer shows once, as the operator's bubble in the history.
  await waitFor(() => expect(log).toHaveTextContent('Same tube as stock #1712 · Bent leads'))
  expect(log).toHaveTextContent('12')
  expect(log).not.toHaveTextContent('Answered:')
  expect(client.answer).toHaveBeenCalledTimes(1)
})

const otherLot = 'f1000000-0000-4000-8000-00000000000f'
const otherJob = 'f2000000-0000-4000-8000-00000000000f'
const laterAttempt = 'f3000000-0000-4000-8000-00000000000f'
const earlierAttempt = 'f4000000-0000-4000-8000-00000000000f'
const twoLots: CaptureSnapshotDto = {
  ...batch,
  lots: [...batch.lots, { ...batch.lots[0], id: otherLot, label: 'Packet B' }],
}

/**
 * Lot B's question, asked by the group's session unless another attempt is named. A group's
 * question is stored under its lot's job (`principalForLot` in intake-server's
 * `agents/tools/capability.service.ts`, inserted with `principal.jobId` in `agents/tools/handlers.service.ts`).
 */
function packetBQuestion(
  prompt: string,
  state: 'open' | 'answered',
  { id = questionId, attempt = attemptId } = {},
): ProcessingQuestionDto {
  return {
    ...snapshot.jobs[0].questions[0],
    id,
    job_id: otherJob,
    attempt_id: attempt,
    subject_id: otherLot,
    state,
    fields: ['identity'],
    reason: 'Two labels.',
    steps: [
      { id: 'answer', prompt, assumption: 'Treating them as one reel.', answer: { kind: 'text' } },
    ],
  }
}

/**
 * Packets A and B in one Research session. The read lists each lot's questions under its own job
 * (`questionsByJob` in intake-server's `processing/read.service.ts`).
 */
function groupRead(otherQuestions: ProcessingQuestionDto[], waiting = true) {
  const research = (id: string, lot: string, questions: ProcessingQuestionDto[]) => ({
    ...snapshot.jobs[0],
    id,
    subject_id: lot,
    stage: 'research' as const,
    state: waiting ? ('waiting_for_user' as const) : ('running' as const),
    session_state: waiting ? ('waiting_input' as const) : ('running' as const),
    chat_eligible: true,
    questions,
  })

  const read: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [research(jobId, subjectId, []), research(otherJob, otherLot, otherQuestions)],
  }
  validate('CaptureSnapshot', twoLots)
  validate('ProcessingSnapshot', read)
  return read
}

/**
 * Research with the group's read, its drawer open on lot A or its page for lot A. The history names
 * the attempt's lots as `historyAttempts` does, from `readSessionLots` (intake-server's
 * `agents/tools/history.service.ts` and `agents/session/session-lots.service.ts`).
 */
function mountGroup(
  read: ProcessingSnapshotDto,
  {
    page = false,
    cache = createServerQueryClient(),
    header = {},
  }: {
    page?: boolean
    cache?: ReturnType<typeof createServerQueryClient>
    header?: Parameters<typeof attemptHeader>[0]
  } = {},
) {
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue(read),
    history: vi.fn().mockResolvedValue(
      sessionHistory([], {
        attempts: [
          attemptHeader({
            id: attemptId,
            state: 'running',
            session_state: 'running',
            lots: [jobId, otherJob].map((job, index) => ({
              job_id: job,
              lot_id: [subjectId, otherLot][index],
              state: 'running' as const,
              membership: 'active' as const,
              held: false,
            })),
            ...header,
          }),
        ],
      }),
    ),
    chat: vi.fn(),
  } satisfies ProcessingClient
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={twoLots}
        client={client}
        view="research"
        {...(page ? { sessionPageJobId: jobId } : { sessionId: jobId })}
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  return client
}

test('a stopped group’s page says Start fresh moves only this lot’s messages', async () => {
  const stopped = {
    session_state: 'resume_unavailable' as const,
    continuation: { action: 'fresh' as const, needs: [], stopped: 'resume_unavailable' as const },
  }
  const read = groupRead([])
  read.jobs.forEach((job) => Object.assign(job, stopped, { state: 'failed' }))
  mountGroup(read, { page: true, header: stopped })

  expect(await screen.findByText(/messages sent through this lot that/)).toBeVisible()
})

test.each(['the Processing read', 'the history'])(
  'a group’s drawer kept for an unsaved answer stays on its session when %s lands first',
  async (first) => {
    const user = userEvent.setup()
    const cache = createServerQueryClient()
    const read = groupRead([packetBQuestion('Is Packet B a reel?', 'open')])
    const client = mountGroup(read, { cache })
    const drawer = await screen.findByRole('dialog', { name: 'Research · 2 lots' })
    const form = await within(drawer).findByRole('form', {
      name: 'Session question for Packet B: Is Packet B a reel?',
    })
    await user.type(within(form).getByRole('textbox', { name: 'Your answer' }), 'Yes, a reel')
    await waitFor(() =>
      expect(client.history).toHaveBeenCalledWith(batchId, jobId, undefined, attemptId),
    )

    // Lot A is released and claimed into a session of its own; the server's job history (unpinned)
    // now reads that session as current, while the group's own read stays the group's.
    const next = 'f8000000-0000-4000-8000-00000000000f'
    const groupHistory: SessionHistoryDto = await client.history.mock.results[0].value
    const nextHeader = attemptHeader({
      id: next,
      number: 2,
      queued_at: '2026-12-08T23:00:00.000Z',
      state: 'running',
      session_state: 'running',
    })
    // A pinned read lists every attempt of the job, the later one included, as the server does.
    const pinned = {
      ...groupHistory,
      session: {
        ...groupHistory.session,
        attempts: [nextHeader, ...groupHistory.session.attempts],
      },
    }
    client.history.mockImplementation(
      (_batch: string, _job: string, _before?: string, pin?: string) =>
        Promise.resolve(
          pin === attemptId ? pinned : sessionHistory([], { attempts: [nextHeader] }),
        ),
    )
    const moved: ProcessingSnapshotDto = {
      ...read,
      jobs: read.jobs.map((job) =>
        job.id === jobId ? { ...job, attempt_id: next, attempt_number: '2', questions: [] } : job,
      ),
    }
    client.read.mockResolvedValue(moved)
    const readKey = serverQueryKey(scope, 'processing', batchId)
    const historyKey = serverQueryKey(scope, 'processing', batchId, 'history')
    await act(async () => {
      if (first === 'the history') {
        await cache.refetchQueries({ queryKey: historyKey })
      }
      await cache.refetchQueries({ queryKey: readKey, exact: true })
      await cache.refetchQueries({ queryKey: historyKey })
    })

    expect(screen.getByRole('dialog', { name: 'Research · 2 lots' })).toBeInTheDocument()
    expect(within(drawer).getByRole('list', { name: 'Lots in this session' })).toBeVisible()
    expect(client.history).not.toHaveBeenCalledWith(batchId, jobId, undefined, next)
    expect(within(drawer).getByDisplayValue('Yes, a reel')).toBeVisible()
    // The later session isn't one of this session's earlier attempts, and the full page is this one.
    expect(within(drawer).queryByText(/earlier/)).toBeNull()
    expect(within(drawer).getByRole('link', { name: 'Open full session' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/sessions/${jobId}/${attemptId}`),
    )
    await user.type(
      within(drawer).getByRole('textbox', { name: /^Message/ }),
      'Still there?{Enter}',
    )
    expect(client.chat).not.toHaveBeenCalled()
    expect(within(drawer).getByText(/moved on from this session/)).toBeVisible()
  },
)

/** A Research drawer whose session another tab replaces while its message is out. */
async function replacedWhileSending({ unclaimed = false } = {}) {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const read = groupRead([], false)
  const client = mountGroup(read, { cache })
  const out = deferred<{ item_id: string; seq: string }>()
  client.chat.mockReturnValue(out.promise)
  const drawer = await screen.findByRole('dialog', { name: 'Research · 2 lots' })
  const box = await within(drawer).findByRole('textbox', { name: 'Message Research' })
  await user.type(box, 'Look again{Enter}')
  expect(client.chat).toHaveBeenCalledOnce()

  const replaced = structuredClone(read)
  if (unclaimed) {
    // Start fresh leaves the lot waiting, with no session, until one is claimed.
    replaced.jobs = []
  }
  replaced.jobs.forEach((job) => Object.assign(job, { attempt_id: laterAttempt }))
  client.read.mockResolvedValue(replaced)
  await act(async () => cache.invalidateQueries())
  await within(drawer).findByText(/This lot has moved on from this session/)
  return { user, client, drawer, out }
}

/** The same drawer, once that message's answer is lost. */
async function drawerOfReplacedSession() {
  const { out, ...opened } = await replacedWhileSending()
  await act(async () => out.reject(new TypeError('connection reset')))
  expect(await within(opened.drawer).findByText(/was not confirmed/)).toBeVisible()
  return opened
}

test.each([
  ['replaced', false],
  ['left with none yet', true],
])('the drawer of a session %s says its message was queued first', async (_how, unclaimed) => {
  const { user, drawer, out } = await replacedWhileSending({ unclaimed })
  await act(async () => out.resolve({ item_id: laterAttempt, seq: '3' }))
  expect(within(drawer).getByText('“Look again” was queued.')).toBeVisible()
  await user.click(within(drawer).getByRole('button', { name: 'Dismiss' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a drawer stays for its message, and says how that ended, until it is closed', async () => {
  const { user, client, drawer } = await drawerOfReplacedSession()
  client.chat.mockResolvedValue({ item_id: laterAttempt, seq: '3' })
  await user.click(within(drawer).getByRole('button', { name: 'Retry this message' }))
  expect(client.chat.mock.calls[1]).toEqual([
    ...client.chat.mock.calls[0].slice(0, 4),
    { receipt_only: 'true' },
  ])
  expect(await within(drawer).findByText('“Look again” was queued.')).toBeVisible()
  await user.click(within(drawer).getByRole('button', { name: /Close/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a replaced session’s drawer stays for a message that comes back refused', async () => {
  const { user, client, drawer } = await drawerOfReplacedSession()
  client.chat.mockRejectedValue(new IntakeRequestError(409, 'message_not_committed'))
  await user.click(within(drawer).getByRole('button', { name: 'Retry this message' }))
  expect(
    await within(drawer).findByText(/The refused message is back in the message box/),
  ).toBeVisible()
  expect(screen.getByRole('dialog')).toBe(drawer)
})

test('closing a drawer discards only the draft in its box', async () => {
  const user = userEvent.setup()
  mountGroup(groupRead([], false), { cache: createServerQueryClient() })
  const drawer = await screen.findByRole('dialog', { name: 'Research · 2 lots' })
  const unplaced = chatDraftKey(pendingSendKey(scope, batchId, UNPINNED_SESSION), jobId)
  act(() => editPending(unplaced, 'Listed beside the box'))
  const box = await within(drawer).findByRole('textbox', { name: 'Message Research' })
  await user.type(box, 'In the box')
  expect(within(drawer).getByText(/“Listed beside the box”/)).toBeVisible()

  await user.click(within(drawer).getByRole('button', { name: 'Close' }))
  await user.click(await within(drawer).findByRole('button', { name: /^Discard .* and close$/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(renderHook(() => useHeldPendingMessages()).result.current.map(({ text }) => text)).toEqual(
    ['Listed beside the box'],
  )
})

test('closing a replaced session’s drawer keeps the lot’s draft for the newer one', async () => {
  const { user, drawer } = await drawerOfReplacedSession()
  const draftKey = chatDraftKey(pendingSendKey(scope, batchId, laterAttempt), jobId)
  // One typed before any session was known isn't shown either.
  const unplaced = chatDraftKey(pendingSendKey(scope, batchId, UNPINNED_SESSION), jobId)
  act(() => {
    editPending(draftKey, 'For the newer one')
    editPending(unplaced, 'For whichever')
  })
  await user.click(within(drawer).getByRole('button', { name: /Close/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(pendingMessage(draftKey).text).toBe('For the newer one')
  expect(pendingMessage(unplaced).text).toBe('For whichever')
})

test('a group’s drawer, opened from one lot, answers another lot’s question', async () => {
  const user = userEvent.setup()
  const client = mountGroup(groupRead([packetBQuestion('Is Packet B a reel?', 'open')]))

  // The drawer names the session as its row does, and each form names its lot.
  const drawer = await screen.findByRole('dialog', { name: 'Research · 2 lots' })
  const lots = within(drawer).getByRole('list', { name: 'Lots in this session' })
  expect(
    within(lots)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([expect.stringContaining('Packet A'), expect.stringContaining('Packet B')])
  const form = await within(drawer).findByRole('form', {
    name: 'Session question for Packet B: Is Packet B a reel?',
  })
  expect(form).toHaveTextContent('Packet B')
  await user.type(within(form).getByRole('textbox', { name: 'Your answer' }), 'Yes, a reel')
  await user.click(within(form).getByRole('button', { name: 'Send answer' }))
  expect(client.answer).toHaveBeenCalledWith(
    batchId,
    questionId,
    expect.objectContaining({ expected_capture_revision: '8' }),
    expect.any(String),
  )
})

// One session's questions, from every lot it served; an earlier session's stay on their own pages.
const sessionAnswers = () =>
  groupRead(
    [
      packetBQuestion('Is Packet B a reel?', 'answered'),
      packetBQuestion('Is Packet B new?', 'answered', {
        id: 'f3000000-0000-4000-8000-00000000000f',
        attempt: earlierAttempt,
      }),
    ],
    false,
  )

test('a group’s drawer lists its session’s answered questions from every lot, and no other session’s', async () => {
  mountGroup(sessionAnswers())

  const drawer = await screen.findByRole('dialog')
  const answered = await within(drawer).findByRole('region', { name: 'Answered' })
  expect(answered).toHaveTextContent('Is Packet B a reel?')
  expect(answered).not.toHaveTextContent('Is Packet B new?')
})

test('a group’s page lists its sessions’ answered questions from every lot, and no other session’s', async () => {
  mountGroup(sessionAnswers(), { page: true })

  const answered = await screen.findByRole('region', { name: 'Answered' })
  expect(answered).toHaveTextContent('Is Packet B a reel?')
  expect(answered).not.toHaveTextContent('Is Packet B new?')
})

test('a pushed status line shows on a session row read from the batch alone', async () => {
  const cache = createServerQueryClient()
  const running = { ...snapshot.jobs[0], state: 'running', session_state: 'running' }
  const client = {
    ...clientFixture(),
    read: vi.fn().mockResolvedValue({ ...snapshot, jobs: [running] }),
  }
  render(
    <ServerStateProvider scope={scope} client={cache}>
      <ProcessingWorkspace
        batch={batch}
        client={client as ProcessingClient}
        view="examine"
        navigate={vi.fn()}
        onDirtyChange={vi.fn()}
        onSaved={vi.fn().mockResolvedValue(undefined)}
      />
    </ServerStateProvider>,
  )
  await screen.findByRole('button', { name: /^Open session: Examine/ })

  pushLine(cache, attemptId, '5', 'Counting the reels')
  expect(screen.getByText('Counting the reels')).toBeVisible()
})
