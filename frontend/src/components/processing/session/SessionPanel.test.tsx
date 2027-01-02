import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient } from '#/queries/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { ProcessingJobDto, SessionHistoryDto } from '@invimport/contracts'
import { clearPending } from '#/processing/pending-messages'
import { clearPendingSends } from '#/processing/pending-sends'
import { render } from '#/test/render'
import { composerGate } from '#/test/composer'
import { deferred } from '#/test/deferred'
import {
  H,
  attemptHeader,
  chat,
  history,
  input,
  photoView,
  proposal,
  reply,
  status,
} from '#/test/session-history'
import { ALL_HELD } from '#/test/continuation'
import type { Standing } from '#/queries/standing'
import { SessionPanel } from './SessionPanel'
import { IntakeRequestError } from '@invimport/contracts/client'

// A lot's draft and its unsettled messages outlive the panel.
afterEach(() =>
  act(() => {
    clearPending('')
    clearPendingSends()
  }),
)

const job = {
  id: H.job,
  stage: 'research',
  attempt_id: H.attempt,
  state: 'running',
  session_state: 'running',
  chat_eligible: true,
} as ProcessingJobDto

type Shown = {
  attemptId?: string
  currentJob?: ProcessingJobDto
  standing?: Standing
  sendUnavailable?: string
  grouped?: boolean
}

function mount(
  read: () => Promise<SessionHistoryDto>,
  chat: () => Promise<{ seq: string; item_id: string }> = () =>
    Promise.resolve({ seq: '9', item_id: H.inboxItem }),
  props: Shown = { attemptId: H.attempt },
) {
  const client = { history: vi.fn(read), chat: vi.fn(chat) }
  const cache = createServerQueryClient()

  const panel = ({ sendUnavailable, grouped, ...shown }: Shown) => (
    <SessionPanel
      batchId={H.batch}
      job={job}
      currentJob={job}
      client={client}
      composer={composerGate({ sendUnavailable, grouped })}
      standing="current"
      {...shown}
    />
  )

  const view = render(panel(props), { cache })
  return Object.assign(client, {
    cache,
    show: (shown: Shown) => view.rerender(panel(shown)),
  })
}

function send(text: string) {
  fireEvent.change(screen.getByLabelText('Message Research'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

test('a session’s history shows a skeleton, not a loading line, until it is read', async () => {
  const page = deferred<SessionHistoryDto>()
  mount(() => page.promise)

  expect(screen.queryByText(/Loading session/)).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Loading')
  await act(async () => {
    page.reject(new Error('offline'))
    await page.promise.catch(() => undefined)
  })
  expect(await screen.findByText(/Session history is unavailable\./)).toBeVisible()
  expect(screen.getByRole('link', { name: 'Open full session' })).toBeInTheDocument()
})

test('a full history with no older page links to where it can be checked', async () => {
  mount(() => Promise.resolve(history([chat(1, 1, 'Count them')], { page_full: true })))
  expect(await screen.findByRole('link', { name: 'Check older history' })).toBeInTheDocument()
  expect(screen.queryByText('Older entries are on the full session page.')).toBeNull()
})

test('the drawer reads only the newest page and folds photo views and web reads into one line', async () => {
  const client = mount(() =>
    Promise.resolve(
      history(
        [
          ...proposal(6, 6, { pages: [] }),
          ...proposal(5, 5, {
            pages: ['https://a.example/1', 'https://b.example/2', 'https://c.example/3'],
          }).slice(1),
          photoView(4, 4),
          photoView(3, 3),
          reply(2, 2, 'On it.'),
          chat(1, 1, 'Check the datasheet'),
          status(1, 1, 'Reading the slip'),
        ],
        { before: 'older' },
      ),
    ),
  )
  const list = await screen.findByRole('list', { name: 'Session history' })

  expect(client.history).toHaveBeenCalledTimes(1)
  expect(client.history).toHaveBeenCalledWith(H.batch, H.job, undefined, H.attempt)
  expect(list).toHaveTextContent('Read 3 web pages · viewed 1 photo · see full session')
  // Messages sit in the history in their place; there is no separate message list.
  expect(within(list).getByText('Check the datasheet')).toBeInTheDocument()
  expect(within(list).getByText('On it.')).toBeInTheDocument()
  expect(screen.queryByRole('log')).toBeNull()
  expect(screen.getByText('Older entries are on the full session page.')).toBeInTheDocument()
  // "Open full session" sits in the drawer's header, above the panel (`SessionDrawerTop`).
  expect(screen.queryByRole('link', { name: 'Open full session' })).not.toBeInTheDocument()
  expectLinksName(H.attempt)
})

/** Every link to a session page names the session the view shows. */
function expectLinksName(attemptId: string) {
  const pages = screen
    .getAllByRole('link')
    .map((link) => link.getAttribute('href') ?? '')
    .filter((href) => href.includes('/sessions/'))
  expect(pages.length).toBeGreaterThan(0)
  expect(pages.filter((href) => !href.endsWith(`/${attemptId}`))).toEqual([])
}

test('a failed current attempt shows its failure summary from the history metadata', async () => {
  mount(() =>
    Promise.resolve(
      history([status(1, 1, 'Stopped')], {
        attempts: [
          attemptHeader({
            state: 'failed',
            session_state: 'failed',
            failure: {
              id: H.failure,
              category: 'provider_network',
              summary: 'The provider had no capacity for the request.',
              recovery:
                "Wait a while, then run the step again. If it keeps happening, check the provider's status.",
              details_available: false,
              failed_at: '2026-11-06T01:10:00.000Z',
              cause: {
                code: 'agent_turn_failed',
                provider: 'claude',
                provider_error: { kind: 'overloaded', result: null, http_status: 529 },
              },
            },
          }),
        ],
      }),
    ),
  )

  expect(
    await screen.findByText("Couldn't reach Claude: the API was overloaded (HTTP 529)"),
  ).toBeInTheDocument()
})

/** A Research session's newest page: two lots with a message, a reply and an answer between. */
function conversationPage(waiting = false) {
  return history(
    [
      status(4, 6, 'Checking packet A'),
      input(
        3,
        5,
        {
          kind: 'answer',
          answer: {
            question_id: H.question,
            answer_id: H.inboxItem,
            steps: [
              {
                step_id: 'labels',
                value: { kind: 'choice', option_id: 'mix', label: 'A mixture' },
              },
            ],
          },
          effects: [{ kind: 'note', subject_id: H.lot }],
        },
        {
          links: [
            {
              kind: 'question',
              question_id: H.question,
              label: 'Do the photos show the same parts?',
            },
          ],
        },
      ),
      status(3, 4, 'Formed 1N2904, code 344'),
      reply(2, 4, 'Thanks, one lot of 10.'),
      chat(2, 4, 'The yellow ones are from one reel.'),
      status(2, 3, 'Recorded 10 observations'),
      status(1, 3, 'Formed 1N2904, code 409'),
    ],
    {
      attempts: [
        waiting
          ? attemptHeader({ state: 'waiting_for_user', session_state: 'waiting_input' })
          : attemptHeader(),
      ],
    },
  )
}

function rows(list: HTMLElement) {
  return [...list.children] as HTMLElement[]
}

test('the drawer shows messages, replies and answers in one list in history order', async () => {
  mount(() => Promise.resolve(conversationPage()))
  const list = await screen.findByRole('list', { name: 'Session history' })
  const text = rows(list).map((row) => row.textContent)
  expect(text[0]).toContain('Formed 1N2904, code 409')
  expect(text[1]).toContain('Recorded 10 observations')
  // Equal times keep the read's order: the message, then its reply.
  expect(text[2]).toMatch(/^You.*The yellow ones are from one reel\./)
  expect(text[3]).toMatch(/^Research.*Thanks, one lot of 10\./)
  expect(text[4]).toContain('Formed 1N2904, code 344')
  // The answer shows once, quoting the question with a link to it, its effect beside its time.
  expect(text[5]).toMatch(/^YouResearch asked/)
  expect(
    within(rows(list)[5]).getByRole('link', { name: 'Do the photos show the same parts?' }),
  ).toHaveAttribute('href', `#${H.batch}/processing/research/${H.question}`)
  expect(text[5]).toContain('A mixture')
  expect(text[5]).toContain('Note added')
  expect(screen.getAllByText('A mixture')).toHaveLength(1)
  expect(screen.queryByText(/^Answered:/)).toBeNull()
})

test('the rail dots each action, none on bubbles, solid between actions and dashed across bubbles', async () => {
  mount(() => Promise.resolve(conversationPage()))
  const list = await screen.findByRole('list', { name: 'Session history' })
  const marks = rows(list).map((row) => [
    row.dataset.rail ?? '-',
    row.dataset.line ?? '-',
    row.dataset.now ? 'now' : '-',
  ])
  expect(marks).toEqual([
    ['action', 'solid', '-'],
    ['action', 'dashed', '-'],
    ['-', 'dashed', '-'],
    ['-', 'dashed', '-'],
    ['action', 'dashed', '-'],
    ['-', 'dashed', '-'],
    ['action', '-', 'now'],
  ])
  // The live region still names the current activity for screen readers.
  expect(screen.getByRole('status', { hidden: true })).toHaveTextContent(
    'Current activity: Checking packet A',
  )
  // Under reduced motion the now dot's ring stands still.
  const css = [...document.querySelectorAll('style')].map((style) => style.textContent).join('')
  expect(css).toMatch(/prefers-reduced-motion: reduce\)\{[^}]*animation:none/)
})

test('the latest action is a plain dot while the session waits', async () => {
  mount(() => Promise.resolve(conversationPage(true)), undefined, {
    currentJob: { ...job, session_state: 'waiting_input' },
  })
  const list = await screen.findByRole('list', { name: 'Session history' })
  expect(rows(list).some((row) => row.dataset.now)).toBe(false)
  expect(rows(list).at(-1)?.dataset.rail).toBe('action')
})

test('a cancelled session stops showing as working before its history says so', async () => {
  mount(() => Promise.resolve(conversationPage()), undefined, {
    currentJob: { ...job, session_state: 'cancelled', chat_eligible: false },
  })
  const list = await screen.findByRole('list', { name: 'Session history' })
  expect(rows(list).some((row) => row.dataset.now)).toBe(false)
})

test('the working mark is held back while Processing’s read is behind, and the line stays busy', async () => {
  const { show } = mount(() => Promise.resolve(history([status(1, 1, 'Reading the slip')])))
  const list = await screen.findByRole('list', { name: 'Session history' })
  const line = screen.getByText('Current activity: Reading the slip')
  expect(rows(list).some((row) => row.dataset.now)).toBe(true)
  expect(line).toHaveAttribute('aria-busy', 'false')

  show({ attemptId: H.attempt, standing: 'updating' })
  expect(rows(list).some((row) => row.dataset.now)).toBe(false)
  expect(line).toHaveAttribute('aria-busy', 'true')
  show({ attemptId: H.attempt, standing: 'unavailable' })
  expect(screen.queryByText(/Current activity/)).toBeNull()
})

test('only the running attempt’s own line is its current activity', async () => {
  const attempts = [
    attemptHeader({ id: H.attempt2, number: 1, state: 'failed', session_state: 'failed' }),
    attemptHeader({ number: 2 }),
  ]
  mount(() => Promise.resolve(history([status(1, 1, 'Reading the slip')], { attempts })))
  expect(await screen.findByText('Reading the slip')).toBeVisible()
  expect(screen.queryByText(/Current activity/)).toBeNull()
  expect(screen.queryByText(/No status yet/)).toBeNull()
})

test('a message being sent shows last with “Sending…” until the read returns it', async () => {
  const sent = deferred<{ seq: string; item_id: string }>()
  mount(
    () => Promise.resolve(conversationPage()),
    () => sent.promise,
  )
  const list = await screen.findByRole('list', { name: 'Session history' })
  send('Is the date code readable?')
  const last = await within(list).findByRole('listitem', { name: 'Your message, sending' })
  expect(last).toHaveTextContent('You')
  expect(last).toHaveTextContent('Is the date code readable?')
  expect(last).toHaveTextContent('Sending…')
  expect(rows(list).at(-1)).toBe(last)
  await act(async () => {
    sent.resolve({ seq: '9', item_id: H.inboxItem })
    await sent.promise
  })
  expect(within(list).queryByRole('listitem', { name: 'Your message, sending' })).toBeNull()
})

test('a message the read holds before its send returns shows once, never twice', async () => {
  const sent = deferred<{ seq: string; item_id: string }>()
  let page = conversationPage()
  const client = mount(
    () => Promise.resolve(page),
    () => sent.promise,
  )
  const list = await screen.findByRole('list', { name: 'Session history' })
  send('Is the date code readable?')
  await within(list).findByRole('listitem', { name: 'Your message, sending' })

  // A live read lands with the saved row before the send's response does.
  page = history([chat(9, 7, 'Is the date code readable?'), ...conversationPage().entries], {
    attempts: conversationPage().session.attempts,
  })
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await waitFor(() =>
    expect(within(list).getAllByText('Is the date code readable?')).toHaveLength(1),
  )
  expect(within(list).queryByRole('listitem', { name: /^Your message/ })).toBeNull()
  await act(async () => {
    sent.resolve({ seq: '9', item_id: H.inboxItem })
    await sent.promise
  })
  expect(within(list).getAllByText('Is the date code readable?')).toHaveLength(1)
})

test('a message read before its receipt stays gone once agent actions push it off the page', async () => {
  const sent = deferred<{ seq: string; item_id: string }>()
  let page = conversationPage()
  const client = mount(
    () => Promise.resolve(page),
    () => sent.promise,
  )
  const list = await screen.findByRole('list', { name: 'Session history' })
  send('Is the date code readable?')
  await within(list).findByRole('listitem', { name: 'Your message, sending' })
  page = history([chat(9, 7, 'Is the date code readable?'), ...conversationPage().entries], {
    attempts: conversationPage().session.attempts,
  })
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await act(async () => {
    sent.resolve({ seq: '9', item_id: H.inboxItem })
    await sent.promise
  })

  // The newest page now holds only newer agent actions: no inbox row at all.
  page = history([status(40, 30, 'Still working'), status(39, 29, 'Checking the label')], {
    attempts: conversationPage().session.attempts,
  })
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await within(list).findByText('Still working')
  expect(within(list).queryByText('Is the date code readable?')).toBeNull()
  expect(within(list).queryByRole('listitem', { name: /^Your message/ })).toBeNull()
})

test('a send whose own refresh finds only newer agent actions is not shown again', async () => {
  let page = conversationPage()
  const client = mount(() => Promise.resolve(page))
  const list = await screen.findByRole('list', { name: 'Session history' })
  // The refresh after the receipt returns a page that newer actions have filled.
  page = history([status(40, 30, 'Still working'), status(39, 29, 'Checking the label')], {
    attempts: conversationPage().session.attempts,
  })
  send('Is the date code readable?')
  await within(list).findByText('Still working')
  expect(client.history).toHaveBeenCalledTimes(2)
  expect(within(list).queryByText('Is the date code readable?')).toBeNull()
})

test('a saved message whose refresh fails stays shown as saved until a read holds it', async () => {
  let page: () => Promise<SessionHistoryDto> = () => Promise.resolve(conversationPage())

  const client = mount(() => page())
  const list = await screen.findByRole('list', { name: 'Session history' })
  page = () => Promise.reject(new Error('offline'))
  send('Is the date code readable?')

  const saved = await within(list).findByRole('listitem', { name: 'Your message, saved' })
  expect(saved).toHaveTextContent('✓ Sent')
  page = () =>
    Promise.resolve(
      history([chat(9, 7, 'Is the date code readable?'), ...conversationPage().entries], {
        attempts: conversationPage().session.attempts,
      }),
    )
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await waitFor(() =>
    expect(within(list).queryByRole('listitem', { name: /^Your message/ })).toBeNull(),
  )
  expect(within(list).getAllByText('Is the date code readable?')).toHaveLength(1)
})

test('two sends before a read both stay shown, and a held row never comes back as pending', async () => {
  const replies = [
    { seq: '9', item_id: H.inboxItem },
    { seq: '10', item_id: H.inboxItem },
  ]

  let page: () => Promise<SessionHistoryDto> = () => Promise.resolve(conversationPage())

  const client = mount(
    () => page(),
    () => Promise.resolve(replies.shift()!),
  )
  const list = await screen.findByRole('list', { name: 'Session history' })
  page = () => Promise.reject(new Error('offline'))
  send('First message')
  await within(list).findByRole('listitem', { name: 'Your message, saved' })
  send('Second message')
  await waitFor(() =>
    expect(within(list).getAllByRole('listitem', { name: 'Your message, saved' })).toHaveLength(2),
  )

  const held = history(
    [chat(10, 8, 'Second message'), chat(9, 7, 'First message'), ...conversationPage().entries],
    { attempts: conversationPage().session.attempts },
  )
  page = () => Promise.resolve(held)
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await waitFor(() =>
    expect(within(list).queryByRole('listitem', { name: /^Your message/ })).toBeNull(),
  )
  // Once newer rows push them off the newest page, they don't reappear as pending.
  const rolled = history([chat(11, 9, 'A later message'), status(5, 8, 'Still working')], {
    attempts: conversationPage().session.attempts,
  })
  page = () => Promise.resolve(rolled)
  await act(async () => {
    await client.cache.refetchQueries()
  })
  await waitFor(() => expect(within(list).queryByText('First message')).toBeNull())
  expect(within(list).queryByRole('listitem', { name: /^Your message/ })).toBeNull()
})

test('a pending message stays with its server scope', async () => {
  const sent = deferred<{ seq: string; item_id: string }>()
  mount(
    () => Promise.resolve(conversationPage()),
    () => sent.promise,
  )
  await screen.findByRole('list', { name: 'Session history' })
  send('Only in this scope')
  await screen.findByRole('listitem', { name: 'Your message, sending' })
  cleanup()

  // Another origin serving the same batch and job IDs shows none of it.
  const client = { history: vi.fn(() => Promise.resolve(conversationPage())), chat: vi.fn() }
  renderUi(
    <ServerStateProvider
      scope={{
        origin: 'http://elsewhere.test',
        actorId: H.part,
        targetId: H.proposal,
        targetContextId: H.failure,
      }}
    >
      <SessionPanel
        batchId={H.batch}
        job={job}
        client={client}
        composer={composerGate()}
        standing="current"
      />
    </ServerStateProvider>,
  )
  await screen.findByRole('list', { name: 'Session history' })
  expect(screen.queryByText('Only in this scope')).toBeNull()
})

test('a send that fails after its scope ended does not come back when the scope returns', async () => {
  const sent = deferred<{ seq: string; item_id: string }>()
  mount(
    () => Promise.resolve(conversationPage()),
    () => sent.promise,
  )
  await screen.findByRole('list', { name: 'Session history' })
  send('Sent before leaving')
  await screen.findByRole('listitem', { name: 'Your message, sending' })
  cleanup()
  await act(async () => {
    sent.reject(new Error('offline'))
    await sent.promise.catch(() => undefined)
  })

  mount(() => Promise.resolve(conversationPage()))
  await screen.findByRole('list', { name: 'Session history' })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/Sent before leaving/)).toBeNull()
  fireEvent.change(screen.getByLabelText('Message Research'), { target: { value: 'Again' } })
  expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled()
})

test('a drawer pinned to its session reads and sends to that session', async () => {
  const client = mount(() => Promise.resolve(history([status(1, 5, 'Reading')])), undefined, {
    attemptId: H.attempt,
  })
  await screen.findByLabelText('Message Research')
  expect(client.history).toHaveBeenCalledWith(H.batch, H.job, undefined, H.attempt)

  send('Check the reel label')
  await waitFor(() =>
    expect(client.chat).toHaveBeenCalledWith(
      H.batch,
      H.job,
      expect.objectContaining({ text: 'Check the reel label', attempt_id: H.attempt }),
      expect.any(String),
      {},
    ),
  )
})

test('a drawer sends only once it has pinned its session', async () => {
  mount(() => Promise.resolve(history([status(1, 5, 'Reading')])), undefined, {})
  const box = await screen.findByLabelText('Message Research')
  fireEvent.change(box, { target: { value: 'Too early' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(screen.getByText(/Waiting for this session/)).toBeVisible()
})

test('an unconfirmed send is shown by the lot’s next session, and its retry names its own', async () => {
  const client = mount(
    () => Promise.resolve(history([status(1, 5, 'Reading')])),
    () => Promise.reject(new TypeError('connection reset')),
  )
  await screen.findByLabelText('Message Research')
  send('Check the reel label')
  expect(await screen.findByText(/was not confirmed/)).toBeVisible()
  const key = (client.chat.mock.calls[0] as unknown[])[3] as string

  // The lot's next session keeps it in reach, and holds a new message until it is settled.
  const moved = { ...job, attempt_id: H.attempt2 }
  client.show({ attemptId: H.attempt2, currentJob: moved })
  expect(await screen.findByText(/to another session of this lot was not confirmed/)).toBeVisible()
  fireEvent.change(screen.getByLabelText('Message Research'), { target: { value: 'Next' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

  // Back on its own session after the lot moved on: no new message, but the retry recovers it.
  client.chat.mockResolvedValue({ seq: '9', item_id: H.inboxItem })
  client.show({ attemptId: H.attempt, currentJob: { ...job, attempt_id: H.attempt2 } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  const retry = await screen.findByRole('button', { name: 'Retry this message' })
  expect(retry).toBeEnabled()
  fireEvent.click(retry)
  await waitFor(() => expect(client.chat).toHaveBeenCalledTimes(2))
  await waitFor(() =>
    expect(client.chat).toHaveBeenLastCalledWith(
      H.batch,
      H.job,
      { idempotency_key: key, text: 'Check the reel label', attempt_id: H.attempt },
      key,
      { receipt_only: 'true' },
    ),
  )
})

test('an unconfirmed send asks only for its receipt while a read is pending or the batch is archived', async () => {
  const reply = vi.fn(() => Promise.reject(new Error('lost acknowledgement')))
  const client = mount(() => Promise.resolve(history([])), reply)
  await screen.findByLabelText('Message Research')
  send('Check the reel')
  const retry = await screen.findByRole('button', { name: 'Retry this message' })
  expect(retry).toBeEnabled()

  const reason = 'Resume the batch to send messages.'
  client.show({ attemptId: H.attempt, sendUnavailable: reason })
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  await waitFor(() => expect(client.chat).toHaveBeenCalledTimes(2))
  expect(client.chat.mock.calls[1].slice(4)).toEqual([{ receipt_only: 'true' }])
  // What is typed is kept, with Send closed for the same reason.
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

  client.show({ attemptId: H.attempt })
  fireEvent.click(await screen.findByRole('button', { name: 'Retry this message' }))
  await waitFor(() => expect(client.chat).toHaveBeenCalledTimes(3))
  expect(client.chat.mock.calls[2]).toEqual(client.chat.mock.calls[0])
})

test('a group’s unconfirmed send shows through another lot, and retries through its own', async () => {
  const read = vi.fn(() => Promise.resolve(history([])))
  const chat = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'session_not_reading'))

  const panel = (jobId: string) => (
    <SessionPanel
      key={jobId}
      batchId={H.batch}
      job={{ ...job, id: jobId }}
      currentJob={{ ...job, id: jobId }}
      client={{ history: read, chat }}
      standing="current"
      attemptId={H.attempt}
      composer={composerGate()}
    />
  )

  const view = render(panel(H.job), { cache: createServerQueryClient() })
  await screen.findByLabelText('Message Research')
  send('Check the reel')
  await screen.findByText(/was not confirmed/)
  fireEvent.change(screen.getByLabelText('Message Research'), { target: { value: 'For lot A' } })

  view.rerender(panel(H.otherJob))
  await screen.findByLabelText('Message Research')
  expect(screen.getByText(/“Check the reel” was not confirmed/)).toBeVisible()
  // A draft goes to the lot it is typed for, so it stays there.
  expect(screen.getByLabelText('Message Research')).toHaveValue('')
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    '“Check the reel” is back in the message box of the lot it went through. It wasn’t sent: that session isn’t reading these messages now.',
  )
  const [first, second] = chat.mock.calls
  expect(first[1]).toBe(H.job)
  expect(second).toEqual(first)

  // The text is lot A's, so it waits in that lot's box, ahead of its draft.
  expect(screen.getByLabelText('Message Research')).toHaveValue('')
  view.rerender(panel(H.job))
  expect(await screen.findByLabelText('Message Research')).toHaveValue(
    'Check the reel\n\nFor lot A',
  )
})

const STOPPED = { action: 'fresh' as const, needs: [], stopped: 'resume_unavailable' as const }

test('a stopped group’s drawer says Start fresh moves only this lot’s messages', async () => {
  const lots = [H.job, H.otherJob].map((id) => ({
    job_id: id,
    lot_id: id === H.job ? H.lot : H.otherLot,
    state: 'failed' as const,
    membership: 'active' as const,
    held: false,
  }))
  mount(
    () =>
      Promise.resolve(
        history([status(1, 5, 'Stopped')], {
          attempts: [
            attemptHeader({
              lots,
              session_state: 'resume_unavailable',
              continuation: STOPPED,
            }),
          ],
        }),
      ),
    undefined,
    {
      attemptId: H.attempt,
      currentJob: { ...job, session_state: 'resume_unavailable', continuation: STOPPED },
      grouped: true,
    },
  )

  expect(await screen.findByText(/messages sent through this lot that/)).toBeVisible()
})

test('a send the session refuses says it wasn’t sent', async () => {
  mount(
    () => Promise.resolve(history([status(1, 5, 'Reading')])),
    () => Promise.reject(new IntakeRequestError(409, 'session_not_reading')),
  )
  await screen.findByLabelText('Message Research')
  send('Check the reel label')
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /The refused message is back in the message box\. It wasn’t sent: that session isn’t reading these messages now/,
  )
  expect(screen.queryByText(/was not confirmed/)).toBeNull()
})

test('a refused send goes back in the box, ahead of what was typed since', async () => {
  const refused = deferred<never>()
  mount(
    () => Promise.resolve(history([status(1, 5, 'Reading')])),
    () => refused.promise,
  )
  const box = await screen.findByLabelText('Message Research')
  send('Check the reel label')
  await waitFor(() => expect(box).toHaveValue(''))
  fireEvent.change(box, { target: { value: 'And the back' } })
  refused.reject(new IntakeRequestError(409, 'session_not_reading'))

  await screen.findByRole('alert')
  expect(box).toHaveValue('Check the reel label\n\nAnd the back')
})

test('text too long once a refused send is back can’t be sent until it is shortened', async () => {
  const refused = deferred<never>()
  const client = mount(
    () => Promise.resolve(history([status(1, 5, 'Reading')])),
    () => refused.promise,
  )
  const box = await screen.findByLabelText('Message Research')
  send('a'.repeat(3000))
  await waitFor(() => expect(box).toHaveValue(''))
  fireEvent.change(box, { target: { value: 'b'.repeat(3000) } })
  refused.reject(new IntakeRequestError(409, 'session_not_reading'))

  expect(await screen.findByText('Shorten this to 4096 characters to send it.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  fireEvent.change(box, { target: { value: 'b'.repeat(4096) } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  expect(client.chat).toHaveBeenCalledOnce()
})

test('with every lot of its group held, the drawer says no lot can message the session, and nothing else', async () => {
  const other = 'f6000000-0000-4000-8000-00000000000f'
  const lots = [H.job, other].map((id) => ({
    job_id: id,
    lot_id: id === H.job ? H.lot : other,
    state: 'running' as const,
    membership: 'active' as const,
    held: true,
  }))
  const client = mount(
    () =>
      Promise.resolve(
        history([status(1, 5, 'Waiting')], {
          attempts: [attemptHeader({ lots, session_state: 'finished', continuation: ALL_HELD })],
        }),
      ),
    undefined,
    {
      attemptId: H.attempt,
      currentJob: {
        ...job,
        session_state: 'finished',
        chat_eligible: false,
        continuation: ALL_HELD,
      },
    },
  )
  await screen.findByLabelText('Message Research')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(client.chat).not.toHaveBeenCalled()
  expect(screen.getByText('This session isn’t reading this lot’s messages.')).toBeVisible()
  expect(
    screen.getByText(
      "Match holds this lot, so the session doesn't read its messages. No lot in the session can take a message now; it goes on once Match clears one.",
    ),
  ).toBeVisible()
  expect(screen.queryByText(/send (the message )?from/i)).toBeNull()
})
