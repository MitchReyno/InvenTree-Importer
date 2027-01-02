import { continuationFor, EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { clearPending } from '#/processing/pending-messages'
import { clearUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { onlineManager } from '@tanstack/react-query'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  validate,
  type CaptureSnapshotDto,
  type ProcessingSnapshotDto,
  type SessionContinuationDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { createServerQueryClient, RETAINED_POLL_INTERVAL_MS } from '#/queries/client'
import { RetainedPollIntervalContext } from '#/context'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import type { ProcessingClient } from '#/processing/types'
import { setDebugMode } from '#/test/debug-mode'
import { deferred } from '#/test/deferred'
import {
  H,
  at,
  attemptHeader,
  briefRef,
  chat,
  history,
  historyBrief,
  input,
  observation,
  photoView,
  proposal,
  question,
  reply,
  status,
} from '#/test/session-history'
import { ALL_HELD } from '#/test/continuation'
import { ProcessingWorkspace } from './ProcessingWorkspace'

const scope: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'd0000000-0000-4000-8000-00000000000d',
  targetId: 'e0000000-0000-4000-8000-00000000000e',
  targetContextId: 'f0000000-0000-4000-8000-00000000000f',
}
const batch: CaptureSnapshotDto = {
  ...EMPTY_CAPTURE,
  id: H.batch,
  source_id: 'f1000000-0000-4000-8000-00000000000f',
  title: 'Spill',
  revision: '8',
  archived: false,
  updated_at: '2026-11-24T00:00:00Z',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  defaults: { location: { mode: 'clear' } },
  parts: [],
  notes: [],
  observations: [],
  lots: [
    {
      ...OPERATOR_LOT,
      id: H.lot,
      label: 'ATmega328P',
      revision: '3',
      contribution_key: 'f2000000-0000-4000-8000-00000000000f',
      part_subject_id: null,
      quantity: { mode: 'inherit' },
      location: { mode: 'inherit' },
    },
  ],
  cursor: { stream_id: 'f3000000-0000-4000-8000-00000000000f', sequence: '8' },
}
const asked = question(4, 4)
const askedQuestion = asked.details.kind === 'question' ? asked.details.question : undefined
const snapshot: ProcessingSnapshotDto = {
  batch_id: H.batch,
  capture_revision: '8',
  runner_status: 'native_unverified',
  archived: false,
  cursor: batch.cursor,
  jobs: [
    {
      id: H.job,
      subject_id: H.lot,
      stage: 'research',
      revision: '2',
      state: 'running',
      session_state: 'running',
      chat_eligible: true,
      attempt_id: H.attempt,
      input_sha256: 'a'.repeat(64),
      attempt_number: '1',
      qualification: 'native_unverified',
      can_cancel: true,
      proposals: [],
      questions: [
        {
          id: H.question,
          job_id: H.job,
          attempt_id: H.attempt,
          input_sha256: 'a'.repeat(64),
          revision: '1',
          state: 'open',
          ...askedQuestion!,
        } as ProcessingSnapshotDto['jobs'][number]['questions'][number],
      ],
    },
  ],
}
validate('CaptureSnapshot', batch)
validate('ProcessingSnapshot', snapshot)

afterEach(() => {
  setDebugMode(false)
  onlineManager.setOnline(true)
  // A composer's unsent text outlives its page, so one test's draft never reaches the next.
  clearPending('')
  clearUnsavedDrafts()
})

type HistoryPages = (before?: string, attemptId?: string) => Promise<SessionHistoryDto>

function client(pages: SessionHistoryDto | HistoryPages) {
  const read = typeof pages === 'function' ? pages : () => Promise.resolve(pages)
  const history = vi.fn((_batchId: string, _jobId: string, before?: string, attemptId?: string) =>
    read(before, attemptId),
  )
  return {
    read: vi.fn().mockResolvedValue(snapshot),
    start: vi.fn(),
    cancel: vi.fn(),
    answer: vi.fn().mockResolvedValue({
      answer_id: 'f4000000-0000-4000-8000-00000000000f',
      question_id: H.question,
      attempt_id: H.attempt,
      capture_revision: '9',
      command_id: 'f5000000-0000-4000-8000-00000000000f',
    }),
    history,
    brief: vi.fn().mockResolvedValue(historyBrief()),
    chat: vi.fn().mockResolvedValue({ item_id: H.inboxItem, seq: '9' }),
    replaceSession: vi.fn(),
  } satisfies ProcessingClient
}

function mount(
  processing: ProcessingClient,
  cache = createServerQueryClient(),
  attemptId?: string,
  capture = batch,
  /** The retained poll interval; `false` is a healthy live socket, which suspends routine polls. */
  poll: number | false = RETAINED_POLL_INTERVAL_MS,
) {
  const onSaved = vi.fn().mockResolvedValue(undefined)

  const page = (shown?: string) => (
    <ServerStateProvider scope={scope} client={cache}>
      <RetainedPollIntervalContext.Provider value={poll}>
        <ProcessingWorkspace
          batch={capture}
          client={processing}
          view="research"
          sessionPageJobId={H.job}
          sessionPageAttemptId={shown}
          navigate={vi.fn()}
          onDirtyChange={vi.fn()}
          onSaved={onSaved}
        />
      </RetainedPollIntervalContext.Provider>
    </ServerStateProvider>
  )

  const view = render(page(attemptId))

  const invalidate = () =>
    act(() => cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', H.batch) }))

  const show = (shown: string) => view.rerender(page(shown))

  return { cache, onSaved, invalidate, show }
}

const conversationOf = () => screen.getByRole('list', { name: 'Session conversation' })

test('a session opens on the brief it started from, collapsed, with your correction marked', async () => {
  const user = userEvent.setup()
  const processing = client(history([status(1, 5, 'Reading the brief')], { briefs: [briefRef()] }))
  mount(processing)
  const list = await screen.findByRole('list', { name: 'Session conversation' })
  const rows = [...list.children] as HTMLElement[]

  // The first item under its day, summarised from its sealed counts.
  expect(rows[0].querySelector('time')).not.toBeNull()
  const brief = within(rows[1]).getByRole('group', { name: /^Brief at start/ })
  const summary = brief.querySelector('summary')!
  expect(summary).toHaveTextContent(
    'Brief at start · Examine’s findings · 2 observations · 3 saved facts · 1 question already asked',
  )
  expect(rows[1].dataset.rail).toBeUndefined()
  // Collapsed, and not read until opened.
  expect(brief).not.toHaveAttribute('open')
  expect(processing.brief).not.toHaveBeenCalled()

  await user.click(summary)
  expect(brief).toHaveAttribute('open')
  expect(processing.brief).toHaveBeenCalledWith(H.batch, H.job, H.attempt)
  await within(brief).findByRole('heading', { name: 'Observations' })
  for (const heading of [
    'Examine’s identity',
    'Observations',
    'Your facts',
    'Already asked',
    'Evidence it may read itself',
  ]) {
    expect(within(brief).getByRole('heading', { name: heading })).toBeVisible()
  }
  const identity = within(brief).getByRole('list', { name: 'Examine’s identity' })
  expect(within(identity).getByText('ATmega328P-AU')).toBeVisible()
  // The correction, under the reading it changed: the earlier reading struck through, the one
  // it became, marked as yours.
  const observations = within(brief).getByRole('list', { name: 'Observations' })
  const corrections = within(observations).getByRole('list', { name: 'Corrections' })
  const earlier = within(corrections).getByText('ATMEGA328P 2338')
  expect(earlier.tagName).toBe('DEL')
  expect(corrections).toHaveTextContent(
    'Previous reading: ATMEGA328P 2338 → Corrected to: ATMEGA328P 2348',
  )
  expect(within(corrections).getByText(/Your correction/)).toBeVisible()
  expect(corrections.closest('li')).toHaveTextContent('MCU close-up, page 1 · 1 visible')
  // Your facts: the answer and the note, each marked as yours.
  const facts = within(brief).getByRole('list', { name: 'Your facts' })
  expect(facts).toHaveTextContent('Which ATmega328P variant is this? → ATmega328P-AU')
  expect(facts).toHaveTextContent('Mouser order 3381-22 plus a loose bench bag')
  const asked = within(brief).getByRole('list', { name: 'Already asked' })
  expect(asked).toHaveTextContent('Which ATmega328P variant is this?')
  expect(asked).toHaveTextContent('Answered')
  expect(
    within(brief).getByRole('list', { name: 'Evidence it may read itself' }),
  ).toHaveTextContent('MCU close-up')
})

test('a brief that can’t be read says so inside it and leaves the conversation', async () => {
  const user = userEvent.setup()
  const processing = client(history([status(1, 5, 'Reading the brief')], { briefs: [briefRef()] }))
  processing.brief.mockRejectedValueOnce(new Error('unavailable'))
  mount(processing)
  const list = await screen.findByRole('list', { name: 'Session conversation' })
  const brief = within(list).getByRole('group', { name: /^Brief at start/ })
  await user.click(brief.querySelector('summary')!)

  const failed = await within(brief).findByRole('alert')
  expect(failed).toHaveTextContent('The brief this attempt started from couldn’t be read.')
  expect(within(list).getByText('Reading the brief')).toBeVisible()
  // Retrying from the keyboard moves focus to the brief once it is read.
  within(failed).getByRole('button', { name: 'Try again' }).focus()
  await user.keyboard('{Enter}')
  await within(brief).findByRole('heading', { name: 'Observations' })
  expect(brief.querySelector('summary')).toHaveFocus()
})

test('a lot group’s page names the lots its session serves and where each stands', async () => {
  const other = 'f6000000-0000-4000-8000-00000000000f'
  const lots = [
    {
      job_id: H.job,
      lot_id: H.lot,
      state: 'running' as const,
      membership: 'active' as const,
      held: false,
    },
    {
      job_id: other,
      lot_id: other,
      state: 'running' as const,
      membership: 'active' as const,
      held: true,
    },
  ]
  mount(
    client(history([status(1, 5, 'Reading both lots')], { attempts: [attemptHeader({ lots })] })),
  )

  const list = await screen.findByRole('list', { name: /^Lots in Research · 2 lots/ })
  expect(
    within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual(['ATmega328P⟳Working', expect.stringMatching(/…Waiting on Match$/)])
})

/** The read of a lot whose session doesn't read its messages (`jobsTakingMessages`). */
function unreadLot(continuation: SessionContinuationDto) {
  const read = structuredClone(snapshot)
  Object.assign(read.jobs[0], { session_state: 'finished', chat_eligible: false, continuation })
  validate('ProcessingSnapshot', read)
  return read
}

test('a lot that left a still-running group can’t message it from its page, and says why', async () => {
  const other = 'f6000000-0000-4000-8000-00000000000f'
  const lots = [
    {
      job_id: H.job,
      lot_id: H.lot,
      state: 'cancelled' as const,
      membership: 'cancelled' as const,
      held: false,
    },
    {
      job_id: other,
      lot_id: other,
      state: 'running' as const,
      membership: 'active' as const,
      held: false,
      // The session takes this lot's message, and it wakes a turn.
      continuation: { action: 'message' as const, needs: [] },
    },
  ]
  // The server names the lot to send from instead (`decideContinuation`).
  const continuation: SessionContinuationDto = {
    action: 'message',
    needs: [],
    lot: { standing: 'departed', via: { job_id: other, lot_id: other } },
  }
  const processing = client(
    history([status(1, 5, 'Reading the other lot')], {
      attempts: [attemptHeader({ lots, session_state: 'finished', continuation })],
    }),
  )
  processing.read.mockResolvedValue(unreadLot(continuation))
  mount(processing)

  const composer = await screen.findByRole('textbox', { name: /^Message/ })
  await userEvent.type(composer, 'Check again{Enter}')
  expect(processing.chat).not.toHaveBeenCalled()
  expect(screen.getByText('This session isn’t reading this lot’s messages.')).toBeVisible()
  expect(
    screen.getByText(
      /This lot has left the session, so the session doesn't read its messages\. Send the message from .*, a lot still in this session\./,
    ),
  ).toBeVisible()
})

test('with every lot of its group held, a lot’s page says no lot can message it, and nothing else', async () => {
  const other = 'f6000000-0000-4000-8000-00000000000f'
  const lots = [H.job, other].map((id) => ({
    job_id: id,
    lot_id: id === H.job ? H.lot : other,
    state: 'running' as const,
    membership: 'active' as const,
    held: true,
  }))
  const processing = client(
    history([status(1, 5, 'Waiting')], {
      attempts: [attemptHeader({ lots, session_state: 'finished', continuation: ALL_HELD })],
    }),
  )
  processing.read.mockResolvedValue(unreadLot(ALL_HELD))
  mount(processing)

  const composer = await screen.findByRole('textbox', { name: /^Message/ })
  await userEvent.type(composer, 'Check again{Enter}')
  expect(processing.chat).not.toHaveBeenCalled()
  expect(screen.getByText('This session isn’t reading this lot’s messages.')).toBeVisible()
  expect(
    screen.getByText(
      "Match holds this lot, so the session doesn't read its messages. No lot in the session can take a message now; it goes on once Match clears one.",
    ),
  ).toBeVisible()
  expect(screen.queryByText(/send (the message )?from/i)).toBeNull()
})

test('a one-lot group’s page keeps its lot’s title and says when Match holds the lot', async () => {
  const lots = [
    {
      job_id: H.job,
      lot_id: H.lot,
      state: 'running' as const,
      membership: 'active' as const,
      held: true,
    },
  ]
  mount(client(history([status(1, 5, 'Waiting')], { attempts: [attemptHeader({ lots })] })))

  const list = await screen.findByRole('list', { name: 'Lots in Research · ATmega328P' })
  expect(within(list).getByRole('listitem')).toHaveTextContent(/Waiting on Match$/)
})

test('one conversation in time order, with a divider for each attempt', async () => {
  const first = attemptHeader({
    state: 'failed',
    session_state: 'failed',
    ended: { at: at(9), source: 'transition' },
  })
  const second = attemptHeader({
    id: H.attempt2,
    number: 2,
    queued_at: at(10),
    started_because: null,
  })
  mount(
    client(
      history(
        [
          status(1, 11, 'Comparing pin-outs', { attempt: 2, id: `outbox:${H.attempt2}:1` }),
          input(
            3,
            8,
            {
              kind: 'revision',
              fields: ['identity'],
              reason: 'Top marking reads ATMEGA328PB',
              revision_source: { kind: 'app' },
              change_kinds: ['field'],
            },
            { who: 'app', summary: 'Revision: Top marking reads ATMEGA328PB' },
          ),
          reply(5, 7, 'Will do.'),
          chat(2, 6, 'Check the top marking again?'),
          asked,
          ...proposal(1, 3).slice(1),
        ],
        { attempts: [first, second] },
      ),
    ),
  )
  const list = await screen.findByRole('list', { name: 'Session conversation' })
  const rows = within(list).getAllByRole('listitem', { name: undefined })
  const text = rows.map((row) => row.textContent ?? '')

  const order = [
    'Attempt 1 · first attempt',
    'Read ww1.microchip.com',
    'Which ATmega328P variant is this?',
    'Check the top marking again?',
    'Will do.',
    'Top marking reads ATMEGA328PB',
    'Attempt 2',
    'Comparing pin-outs',
  ].map((part) => text.findIndex((row) => row.includes(part)))
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(order.every((index) => index >= 0)).toBe(true)
  // Attempt 2 has no retained reason, so it reads only its number.
  expect(within(list).getByRole('separator', { name: 'Attempt 2' })).toBeInTheDocument()
  // The correction is the app's notice of the operator's correction.
  expect(text.find((row) => row.includes('ATMEGA328PB'))).toMatch(/App/)
  // Chat shows as bubbles: the operator's on the right, the agent's reply on the left.
  expect(
    within(list).getByText('Check the top marking again?').closest('[data-mine]'),
  ).toHaveAttribute('data-mine', 'true')
  expect(within(list).getByText('Will do.').closest('[data-mine]')).toHaveAttribute(
    'data-mine',
    'false',
  )
  // The same rail as the drawer: dots on the agent's actions, none on the bubbles.
  const items = [...list.children] as HTMLElement[]
  const bubble = within(list).getByText('Will do.').closest('li')!
  expect(bubble.dataset.rail).toBeUndefined()
  expect(items.find((row) => row.textContent?.includes('Comparing pin-outs'))?.dataset.rail).toBe(
    'action',
  )
  expect(items.filter((row) => row.dataset.now)).toHaveLength(1)
})

test('a web read opens the group its proposal sits in, and moves to that proposal', async () => {
  const user = userEvent.setup()
  const [replaced] = proposal(1, 1, { pages: [] })
  mount(client(() => Promise.resolve(history([...proposal(2, 3), replaced]))))
  await screen.findByRole('list', { name: 'Session conversation' })
  const list = within(conversationOf())
  const group = list.getByText('Researched ATmega328P-AU · 1 earlier version').closest('details')!
  expect(group.open).toBe(false)

  await user.click(list.getByText('Read ww1.microchip.com'))
  await user.click(screen.getByRole('button', { name: 'Show the proposal that cites it' }))

  await waitFor(() => expect(group.open).toBe(true))
  const cited = document.getElementById(`outbox:${H.attempt}:2`)!
  expect(group).toContainElement(cited)
  expect(document.activeElement?.parentElement).toBe(cited)
})

test('filter chips narrow the conversation, and Load older adds the older page above', async () => {
  const user = userEvent.setup()
  const newest = history([photoView(3, 5), chat(2, 4, 'Hello'), ...proposal(2, 3)], {
    before: 'older-1',
  })
  const older = history([
    photoView(1, 1, { evidence: H.evidence2, version: H.version2, photo: 'Packet back' }),
  ])
  const processing = client((before) => Promise.resolve(before === 'older-1' ? older : newest))
  mount(processing)
  await screen.findByRole('list', { name: 'Session conversation' })

  // A filter hides rows rather than removing them, so drafts in hidden cards survive.
  const shown = (text: string | RegExp) => within(conversationOf()).getByText(text)

  await user.click(screen.getByRole('button', { name: /^Messages,/ }))
  expect(shown('Hello')).toBeVisible()
  expect(shown(/Prepared/)).not.toBeVisible()
  await user.click(screen.getByRole('button', { name: /^Photos,/ }))
  expect(shown('Hello')).not.toBeVisible()
  expect(shown(/Prepared part of MCU close-up/)).toBeVisible()
  // The rail follows the rows a filter shows: the visible photo view keeps its dot.
  expect(shown(/Prepared part of MCU close-up/).closest('li')?.dataset.rail).toBe('action')
  // A hidden row is not drawn, whatever display its row style sets.
  expect(getComputedStyle(shown('Hello').closest('li')!).display).toBe('none')
  await user.click(screen.getByRole('button', { name: /^Web,/ }))
  expect(shown('Read ww1.microchip.com')).toBeVisible()
  expect(shown('Researched ATmega328P-AU')).not.toBeVisible()
  // A web read leads back to the proposal that cites it, clearing the filter.
  await user.click(shown('Read ww1.microchip.com'))
  await user.click(screen.getByRole('button', { name: 'Show the proposal that cites it' }))
  expect(shown('Researched ATmega328P-AU')).toBeVisible()
  await waitFor(() =>
    expect(document.activeElement?.textContent).toContain('Researched ATmega328P-AU'),
  )
  await user.click(screen.getByRole('button', { name: /^All,/ }))

  await user.click(screen.getByRole('button', { name: 'Load older' }))
  await waitFor(() => expect(processing.history).toHaveBeenCalledWith(H.batch, H.job, 'older-1'))
  expect(
    await within(conversationOf()).findByText('Prepared part of Packet back for the agent'),
  ).toBeInTheDocument()
  // Nothing older remains.
  expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull()
})

test('a failed re-read says so, and so does Load older while the history can’t be read', async () => {
  const user = userEvent.setup()
  const newest = history([status(3, 3, 'Three')], { before: 'older-1' })
  const older = history([status(1, 1, 'One')])
  let fail = false
  const processing = client((before) =>
    fail ? Promise.reject(new Error('offline')) : Promise.resolve(before ? older : newest),
  )
  const { invalidate } = mount(processing)
  await screen.findByText('Three')
  fail = true
  await invalidate()
  expect(await screen.findByText(/could not be refreshed/)).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Load older' }))
  expect(await screen.findByText('Older entries couldn’t be loaded.')).toBeInTheDocument()
  expect(screen.getByText(/could not be refreshed/)).toBeInTheDocument()
  expect(screen.getByText('Three')).toBeInTheDocument()
})

test('a failed re-read of the newest page retries on its own, with no further frame or focus', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  let newest = history([status(3, 3, 'Three')])
  let fail = false
  const processing = client(() =>
    fail ? Promise.reject(new Error('offline')) : Promise.resolve(newest),
  )
  const { invalidate } = mount(processing, undefined, undefined, batch, false)
  await screen.findByText('Three')
  fail = true
  await invalidate()
  expect(await screen.findByText(/could not be refreshed/)).toBeInTheDocument()

  fail = false
  newest = history([status(4, 4, 'Four'), status(3, 3, 'Three')])
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15_000)
  })
  expect(await screen.findByText('Four')).toBeInTheDocument()
  expect(screen.queryByText(/could not be refreshed/)).toBeNull()
})

test('a change re-reads the newest page, keeping loaded older entries without duplicates', async () => {
  const user = userEvent.setup()
  let newest = history([status(3, 3, 'Three'), status(2, 2, 'Two')], { before: 'older-1' })
  let older = history([status(1, 1, 'One')])
  const processing = client((before) => Promise.resolve(before ? older : newest))
  const { invalidate } = mount(processing)
  await screen.findByText('Three')
  await user.click(screen.getByRole('button', { name: 'Load older' }))
  await screen.findByText('One')

  newest = history([status(4, 4, 'Four'), status(3, 3, 'Three')], { before: 'older-2' })
  older = history([status(2, 2, 'Two'), status(1, 1, 'One')])
  await invalidate()
  await screen.findByText('Four')
  expect(screen.getAllByText('Three')).toHaveLength(1)
  // The entry the new one pushed off the newest page stays.
  expect(screen.getByText('Two')).toBeInTheDocument()
  expect(screen.getByText('One')).toBeInTheDocument()

  // More than a page arrived: the whole range is read down to what was showing, leaving no gap.
  newest = history([status(6, 6, 'Six'), status(5, 5, 'Five')], { before: 'older-5' })
  older = history([4, 3, 2, 1].map((n) => status(n, n, ['One', 'Two', 'Three', 'Four'][n - 1])))
  await invalidate()
  await screen.findByText('Six')
  for (const text of ['Five', 'Four', 'Three', 'Two', 'One']) {
    expect(await screen.findByText(text)).toBeInTheDocument()
  }
})

test('a re-read refreshes a proposal’s links, shows another tab’s chat and what the session read', async () => {
  let newest = history(
    [
      chat(3, 3, 'Sent from here', { read: false }),
      ...proposal(1, 1, { currentness: { state: 'provisional', question_ids: [H.question] } }),
    ],
    { acked: '2' },
  )
  const processing = client(() => Promise.resolve(newest))
  const { invalidate } = mount(processing)
  await screen.findByText('Researched ATmega328P-AU · provisional')
  expect(screen.getByText('Sent')).toBeInTheDocument()

  // A matching question answered in another job, a chat from another tab and an acknowledgement.
  newest = history([
    chat(4, 4, 'Sent from another tab'),
    chat(3, 3, 'Sent from here'),
    ...proposal(1, 1),
  ])
  await invalidate()
  await screen.findByText('Sent from another tab')
  expect(screen.getByText('Researched ATmega328P-AU')).toBeInTheDocument()
  expect(screen.queryByText('Sent')).toBeNull()
})

test('the message box sends once to the session’s inbox, and the message shows as yours', async () => {
  const user = userEvent.setup()
  let newest = history([status(1, 1, 'Working')])
  const processing = client(() => Promise.resolve(newest))
  processing.chat.mockImplementation(async () => {
    newest = history([
      chat(1, 2, 'Check the Microchip PB datasheet first'),
      status(1, 1, 'Working'),
    ])
    return { item_id: H.inboxItem, seq: '1' }
  })
  mount(processing)
  const box = await screen.findByRole('textbox', { name: 'Message Research' })
  await user.type(box, 'Check the Microchip PB datasheet first')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await user.click(screen.getByRole('button', { name: 'Send' }))

  await waitFor(() => expect(processing.chat).toHaveBeenCalledTimes(1))
  expect(processing.chat.mock.calls[0].slice(0, 3)).toEqual([
    H.batch,
    H.job,
    // It names the session the verified Processing read shows the lot in.
    expect.objectContaining({
      text: 'Check the Microchip PB datasheet first',
      attempt_id: H.attempt,
    }),
  ])
  const bubble = await within(conversationOf()).findByText('Check the Microchip PB datasheet first')
  expect(bubble.closest('[data-mine]')).toHaveAttribute('data-mine', 'true')
})

test('a refused message stays shown when the next read names a newer session', async () => {
  const user = userEvent.setup()
  let newest = history([status(1, 1, 'Working')])
  const processing = client(() => Promise.resolve(newest))
  processing.chat.mockImplementation(async () => {
    // The lot moved to another session, which this tab hasn't read yet.
    newest = history([], {
      attempts: [
        attemptHeader({ state: 'failed' }),
        attemptHeader({ id: H.attempt2, number: 2, queued_at: at(5) }),
      ],
    })
    throw new IntakeRequestError(409, 'session_not_reading')
  })
  mount(processing)
  await user.type(
    await screen.findByRole('textbox', { name: 'Message Research' }),
    'Check the reel{Enter}',
  )

  expect(await screen.findByText(/^Attempt 2/)).toBeVisible()
  expect(screen.getByText(/The refused message is back in the message box/)).toBeVisible()
})

test('a refused message isn’t shown on another session’s page', async () => {
  const user = userEvent.setup()
  const attempts = [
    attemptHeader({ id: H.attempt2, number: 1, queued_at: at(0), state: 'failed' }),
    attemptHeader({ number: 2, queued_at: at(5) }),
  ]
  const processing = client(history([status(1, 1, 'Working')], { attempts }))
  processing.chat.mockRejectedValue(new IntakeRequestError(409, 'session_not_reading'))
  // With both histories read, following a link never unmounts the page.
  const { show } = mount(processing, undefined, H.attempt2)
  await screen.findByRole('textbox', { name: 'Message Research' })
  show(H.attempt)
  await user.type(
    await screen.findByRole('textbox', { name: 'Message Research' }),
    'Check the reel{Enter}',
  )
  await screen.findByText(/The refused message is back in the message box/)

  show(H.attempt2)

  expect(screen.getByRole('textbox', { name: 'Message Research' })).toHaveValue('')
  expect(screen.queryByText(/The refused message is back in the message box/)).toBeNull()

  // The notice was the page's; the text is still in the first session's box.
  show(H.attempt)
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toHaveValue('Check the reel')
})

test('a page a link pinned to an earlier session reads that session and can’t message it', async () => {
  const user = userEvent.setup()
  const earlier = attemptHeader({ id: H.attempt2, number: 1, queued_at: at(0), state: 'failed' })
  // The read lists every attempt of the job, as the server does; the later one has answered a
  // question, which isn't this session's.
  const later = attemptHeader({ id: H.attempt, number: 2, queued_at: at(5) })
  const processing = client(history([status(1, 1, 'Working')], { attempts: [earlier, later] }))
  const open = snapshot.jobs[0].questions[0]
  const read = structuredClone(snapshot)
  read.jobs[0].questions = [
    {
      ...open,
      state: 'answered',
      revision: '2',
      session_history: true,
      answer: {
        answer_id: H.inboxItem,
        answered_at: at(6),
        values: [{ step_id: open.steps[0].id, prompt: 'Later', text: 'Yes', truncated: false }],
        effects: [],
        delivery: { state: 'waiting', read_at: null },
      },
    },
  ]
  validate('ProcessingSnapshot', read)
  processing.read.mockResolvedValue(read)
  mount(processing, undefined, H.attempt2)
  const box = await screen.findByRole('textbox', { name: 'Message Research' })
  expect(processing.history).toHaveBeenCalledWith(H.batch, H.job, undefined, H.attempt2)
  await user.type(box, 'Still there?{Enter}')
  expect(processing.chat).not.toHaveBeenCalled()
  expect(screen.getByText(/moved on from this session/)).toBeVisible()
  // Only this session: its own header, no later divider or answers.
  const header = screen.getByRole('region', { name: /^Research/ })
  expect(header).toHaveTextContent(/· 1 attempt(?!s)/)
  expect(screen.queryByText(/Attempt 2/)).toBeNull()
  expect(screen.queryByRole('region', { name: 'Answered' })).toBeNull()
})

test('an open question is answered in place through the session question path', async () => {
  const user = userEvent.setup()
  const processing = client(history([asked]))
  const { onSaved } = mount(processing)
  const card = await screen.findByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  await user.click(await within(card).findByRole('radio', { name: /ATmega328PB-AU/ }))
  const send = within(card).getByRole('button', { name: /Send/ })
  await waitFor(() => expect(send).toBeEnabled())
  await user.click(send)

  await waitFor(() => expect(processing.answer).toHaveBeenCalledTimes(1))
  expect(processing.answer.mock.calls[0].slice(0, 2)).toEqual([H.batch, H.question])
  expect(processing.answer.mock.calls[0][2]).toMatchObject({
    expected_capture_revision: '8',
    attempt_id: H.attempt,
  })
  await waitFor(() => expect(onSaved).toHaveBeenCalled())
})

test('a group’s page names each lot on its answer form when two lots get the same question', async () => {
  const otherJob = 'f6000000-0000-4000-8000-00000000000f'
  const otherLot = 'f7000000-0000-4000-8000-00000000000f'
  const otherQuestion = 'f8000000-0000-4000-8000-00000000000f'
  const capture: CaptureSnapshotDto = {
    ...batch,
    lots: [
      ...batch.lots,
      {
        ...batch.lots[0],
        id: otherLot,
        label: 'Reel B',
        contribution_key: 'f9000000-0000-4000-8000-00000000000f',
      },
    ],
  }
  const [lotA] = snapshot.jobs
  const read: ProcessingSnapshotDto = {
    ...snapshot,
    jobs: [
      lotA,
      {
        ...lotA,
        id: otherJob,
        subject_id: otherLot,
        questions: [
          { ...lotA.questions[0], id: otherQuestion, job_id: otherJob, subject_id: otherLot },
        ],
      },
    ],
  }
  validate('CaptureSnapshot', capture)
  validate('ProcessingSnapshot', read)
  const processing = client(history([question(5, 5, { id: otherQuestion }), asked]))
  processing.read.mockResolvedValue(read)
  mount(processing, undefined, undefined, capture)

  const prompt = 'Which ATmega328P variant is this?'
  const forA = await screen.findByRole('form', {
    name: `Session question for ATmega328P: ${prompt}`,
  })
  const forB = screen.getByRole('form', { name: `Session question for Reel B: ${prompt}` })
  expect(forA).not.toBe(forB)
})

test('the page folds answered questions into one Answered group, newest first, below the conversation', async () => {
  const user = userEvent.setup()
  const open = snapshot.jobs[0].questions[0]

  const answeredAt = (minute: number) => `2026-11-24T02:${String(minute).padStart(2, '0')}:00.000Z`

  const folded = (id: string, prompt: string, asked: string, at: string) => ({
    ...open,
    id,
    state: 'answered' as const,
    revision: '2',
    asked_at: asked,
    session_history: true,
    steps: [{ ...open.steps[0], prompt }],
    answer: {
      answer_id: H.inboxItem,
      answered_at: at,
      values: [{ step_id: 'variant', prompt, text: 'ATmega328P-AU', truncated: false }],
      effects: [],
      delivery: { state: 'waiting' as const, read_at: null },
    },
  })

  const read = structuredClone(snapshot)
  // Asked first but answered last, so it leads the group.
  read.jobs[0].questions.push(
    folded('c1000000-0000-4000-8000-00000000000c', 'Older question', answeredAt(1), answeredAt(30)),
    folded('c2000000-0000-4000-8000-00000000000c', 'Newer question', answeredAt(2), answeredAt(20)),
  )
  validate('ProcessingSnapshot', read)
  const processing = client(history([asked]))
  processing.read.mockResolvedValue(read)
  mount(processing)
  const group = await screen.findByRole('region', { name: 'Answered' })
  const lines = [...group.querySelectorAll('summary')].map((line) => line.textContent)
  expect(lines[0]).toContain('Older question')
  expect(lines[1]).toContain('Newer question')
  expect(
    conversationOf().compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()

  // Answering the open one folds it too, and focus goes to the Answered heading.
  const answeredNow = structuredClone(read)
  answeredNow.jobs[0].questions[0] = folded(
    H.question,
    'Which ATmega328P variant is this?',
    answeredAt(4),
    answeredAt(40),
  )
  processing.read.mockResolvedValue(answeredNow)
  const card = screen.getByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  await user.click(await within(card).findByRole('radio', { name: /ATmega328PB-AU/ }))
  await user.click(within(card).getByRole('button', { name: /Send/ }))
  await waitFor(() => expect(screen.getByRole('heading', { name: /^Answered/ })).toHaveFocus())
  expect(screen.getByRole('region', { name: 'Answered' })).toHaveTextContent(
    'Which ATmega328P variant is this?',
  )
})

test('after answering on the page, a next question outside the loaded history gives way to the Answered heading', async () => {
  const user = userEvent.setup()
  const open = snapshot.jobs[0].questions[0]
  const read = structuredClone(snapshot)
  // An older open question the newest history page doesn't hold.
  read.jobs[0].questions.push({ ...open, id: 'c3000000-0000-4000-8000-00000000000c' })
  validate('ProcessingSnapshot', read)
  const processing = client(history([asked]))
  processing.read.mockResolvedValue(read)
  mount(processing)
  const card = await screen.findByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  const answered = structuredClone(read)
  answered.jobs[0].questions[0] = { ...open, state: 'answered', revision: '2' }
  processing.read.mockResolvedValue(answered)
  await user.click(await within(card).findByRole('radio', { name: /ATmega328PB-AU/ }))
  await user.click(within(card).getByRole('button', { name: /Send/ }))
  await waitFor(() => expect(screen.getByRole('heading', { name: /^Answered/ })).toHaveFocus(), {
    timeout: 5000,
  })
})

test('answering waits for the page’s own Processing read, and stops while it fails or pauses', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  cache.setDefaultOptions({
    queries: { ...cache.getDefaultOptions().queries, networkMode: 'online' },
  })
  // A warm cache from an earlier visit verifies nothing until this mount's read lands.
  cache.setQueryData(serverQueryKey(scope, 'processing', H.batch), snapshot)
  const processing = client(history([asked]))
  const pending = deferred<ProcessingSnapshotDto>()
  processing.read.mockReturnValueOnce(pending.promise)
  const { invalidate } = mount(processing, cache)
  // Until this mount's own read lands, the question offers only its link, never a form.
  await screen.findByText('Asked: Which ATmega328P variant is this?')
  expect(screen.queryByRole('form', { name: /Session question/ })).toBeNull()
  await act(async () => {
    pending.resolve(snapshot)
    await pending.promise
  })
  const card = await screen.findByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  await user.click(within(card).getByRole('radio', { name: /ATmega328PB-AU/ }))

  const send = () => within(card).getByRole('button', { name: /Send/ })

  const unavailable = () =>
    send().hasAttribute('disabled') || send().getAttribute('aria-disabled') === 'true'

  await waitFor(() => expect(unavailable()).toBe(false))

  processing.read.mockRejectedValueOnce(new Error('offline'))
  await invalidate()
  await waitFor(() => expect(unavailable()).toBe(true))

  processing.read.mockResolvedValue(snapshot)
  await invalidate()
  await waitFor(() => expect(unavailable()).toBe(false))
  act(() => {
    onlineManager.setOnline(false)
    void cache.invalidateQueries({ queryKey: serverQueryKey(scope, 'processing', H.batch) })
  })
  await waitFor(() =>
    expect(cache.getQueryState(serverQueryKey(scope, 'processing', H.batch))?.fetchStatus).toBe(
      'paused',
    ),
  )
  expect(unavailable()).toBe(true)
  expect(processing.answer).not.toHaveBeenCalled()
})

test('a session outside the batch or the caller’s scope is not found and shows no history', async () => {
  mount(
    client(() =>
      Promise.reject(new IntakeRequestError(404, 'session_not_found', 'Session not found')),
    ),
  )

  expect(await screen.findByText('This session was not found.')).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Session conversation' })).toBeNull()
})

test('the header names the session, and debug details show only in debug mode', async () => {
  const processing = client(history([status(1, 1, 'Working')]))
  mount(processing)
  const header = await screen.findByRole('region', { name: 'Research · ATmega328P' })

  expect(header).toHaveTextContent('Claude Opus 5.5')
  expect(header).toHaveTextContent('agent VM')
  expect(header).toHaveTextContent('web pages allowed')
  expect(header).toHaveTextContent('1 attempt')
  expect(screen.queryByText(H.job)).toBeNull()

  setDebugMode(true)
  expect(await screen.findByText(new RegExp(H.job))).toBeInTheDocument()
})

test('the photos and sources panels say older entries are not loaded, then list them', async () => {
  const user = userEvent.setup()
  const newest = history([status(3, 3, 'Working')], { before: 'older-1' })
  const older = history([...proposal(2, 2), photoView(1, 1)])
  mount(client((before) => Promise.resolve(before ? older : newest)))
  const photos = await screen.findByRole('region', { name: 'Photos it viewed' })
  const sources = screen.getByRole('region', { name: 'Sources it cited' })

  expect(photos).toHaveTextContent('Older entries are not loaded yet')
  expect(sources).toHaveTextContent('Older entries are not loaded yet')
  await user.click(screen.getByRole('button', { name: 'Load older' }))

  expect(await within(photos).findByText('MCU close-up')).toBeInTheDocument()
  expect(within(sources).getByRole('link', { name: /ww1\.microchip\.com/ })).toBeInTheDocument()
  expect(photos).not.toHaveTextContent('Older entries are not loaded yet')
})

test('observations from different photos stay apart on the page', async () => {
  mount(
    client(
      history([
        observation(2, 2, {
          id: H.part,
          evidence: H.evidence2,
          version: H.version2,
          photo: 'Packet back',
        }),
        observation(1, 1),
      ]),
    ),
  )

  expect(await screen.findByText('Recorded an observation in Packet back')).toBeInTheDocument()
  expect(screen.getByText('Recorded an observation in Bench bag spill')).toBeInTheDocument()
})

test('an unsaved answer on the page stays, marked answered elsewhere, when another place answers it', async () => {
  const user = userEvent.setup()
  let page = history([asked])
  const processing = client(() => Promise.resolve(page))
  const { invalidate } = mount(processing)
  const card = await screen.findByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  await user.click(within(card).getByRole('radio', { name: /ATmega328PB-AU/ }))

  // The drawer in another tab answered it: both reads now say so.
  const answered = structuredClone(snapshot)
  answered.jobs[0].questions[0].state = 'answered'
  processing.read.mockResolvedValue(answered)
  page = history([question(4, 4, { state: 'answered' })])
  await invalidate()

  await waitFor(() =>
    expect(card).toHaveTextContent('Answered elsewhere; your unsaved answer can’t be sent.'),
  )
  expect(within(card).getByRole('radio', { name: /ATmega328PB-AU/ })).toBeChecked()
  expect(processing.answer).not.toHaveBeenCalled()
})

test('the history shows while the Processing read fails', async () => {
  const failing = client(history([status(1, 1, 'Reading the slip')]))
  failing.read.mockRejectedValue(new Error('offline'))
  mount(failing)
  expect(await screen.findByText('Reading the slip')).toBeInTheDocument()
  // Nothing can be answered without this mount's own Processing read.
  expect(screen.queryByRole('form', { name: /Session question/ })).toBeNull()
})

test('a missing session says so even when the Processing read fails', async () => {
  const missing = client(() =>
    Promise.reject(new IntakeRequestError(404, 'session_not_found', 'Session not found')),
  )
  missing.read.mockRejectedValue(new Error('offline'))
  mount(missing)
  expect(await screen.findByText('This session was not found.')).toBeInTheDocument()
})

test('each attempt divider says how that attempt ended', async () => {
  const first = attemptHeader({
    state: 'cancelled',
    session_state: 'cancelled',
    ended: { at: at(9), source: 'transition' },
  })
  const second = attemptHeader({
    id: H.attempt2,
    number: 2,
    queued_at: at(10),
    started_because: null,
  })
  mount(
    client(
      history([status(1, 11, 'Again', { attempt: 2, id: `outbox:${H.attempt2}:1` })], {
        attempts: [first, second],
      }),
    ),
  )
  const list = await screen.findByRole('list', { name: 'Session conversation' })

  expect(list).toHaveTextContent(/Cancelled · ended/)
  // The header says how the attempt at work stands.
  expect(list).not.toHaveTextContent(/Running/)
})

test('the header spans from the first attempt’s queue time, and an end with no transition reads as last activity', async () => {
  const first = attemptHeader({
    state: 'failed',
    session_state: 'failed',
    ended: { at: at(9), source: 'last_activity' },
  })
  const second = attemptHeader({
    id: H.attempt2,
    number: 2,
    queued_at: at(10),
    started_because: null,
    state: 'cancelled',
    session_state: 'cancelled',
    ended: { at: at(12), source: 'last_activity' },
  })
  mount(
    client(
      history([status(1, 11, 'Again', { attempt: 2, id: `outbox:${H.attempt2}:1` })], {
        attempts: [first, second],
      }),
    ),
  )
  const header = await screen.findByRole('region', { name: 'Research · ATmega328P' })

  // The read lists attempt 2 first; the span still starts at attempt 1's queue time.
  const headerTimes = [...header.querySelectorAll('time')].map((time) => time.dateTime)
  expect(headerTimes).toEqual([at(1), at(12)])
  expect(header).toHaveTextContent(/last activity/)
  expect(header).not.toHaveTextContent(/\d to /)
  const list = screen.getByRole('list', { name: 'Session conversation' })

  const divider = (name: string) => within(list).getByRole('separator', { name }).parentElement!

  const dividerTimes = (name: string) =>
    [...divider(name).querySelectorAll('time')].map((time) => time.dateTime)

  expect(divider('Attempt 1 · first attempt')).toHaveTextContent(/Failed · last activity/)
  expect(dividerTimes('Attempt 1 · first attempt')).toEqual([at(1), at(9)])
  expect(divider('Attempt 2')).toHaveTextContent(/Cancelled · last activity/)
  expect(dividerTimes('Attempt 2')).toEqual([at(10), at(12)])
})

test('a refresh that drops a question keeps its unsaved answer on the page', async () => {
  const user = userEvent.setup()
  let page = history([asked])
  const processing = client(() => Promise.resolve(page))
  const { invalidate } = mount(processing)
  const card = await screen.findByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  await user.click(within(card).getByRole('radio', { name: /ATmega328PB-AU/ }))

  // More than a page arrived and the question was answered elsewhere.
  const answered = structuredClone(snapshot)
  answered.jobs[0].questions[0].state = 'answered'
  processing.read.mockResolvedValue(answered)
  page = history([status(9, 30, 'Much later')], { before: 'older-9' })
  await invalidate()
  await screen.findByText('Much later')

  const kept = screen.getByRole('form', {
    name: 'Session question: Which ATmega328P variant is this?',
  })
  expect(within(kept).getByRole('radio', { name: /ATmega328PB-AU/ })).toBeChecked()
})

test('messages wait for the page’s own Processing read, while the history stays shown', async () => {
  const user = userEvent.setup()
  const processing = client(history([status(1, 1, 'Reading the slip')]))
  const pending = deferred<ProcessingSnapshotDto>()
  processing.read.mockReturnValueOnce(pending.promise)
  mount(processing)
  expect(await screen.findByText('Reading the slip')).toBeInTheDocument()
  const box = screen.getByRole('textbox', { name: 'Message Research' })
  await user.type(box, 'Check the datasheet')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

  await act(async () => {
    pending.resolve(snapshot)
    await pending.promise
  })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
  expect(box).toHaveValue('Check the datasheet')
})

test('a not-found read replaces history read earlier', async () => {
  let fail = false
  const processing = client(() =>
    fail
      ? Promise.reject(new IntakeRequestError(404, 'session_not_found', 'Session not found'))
      : Promise.resolve(history([status(1, 1, 'Reading the slip')])),
  )
  const { invalidate } = mount(processing)
  await screen.findByText('Reading the slip')
  fail = true
  await invalidate()

  expect(await screen.findByText('This session was not found.')).toBeInTheDocument()
  expect(screen.queryByText('Reading the slip')).toBeNull()
})

test('after Start fresh, reopening the replaced session shows it as history with no way to continue it', async () => {
  const user = userEvent.setup()
  const host = { profile_id: 'native-agent/3', runs_on: 'host' as const, web: null }
  const crashed = {
    id: H.failure,
    category: 'interrupted' as const,
    summary: 'The provider CLI stopped before the turn finished.',
    // As `latestSessionFailures` gives it while the session is interrupted and current.
    recovery: 'Send the session a message to continue it, or start a fresh session.',
    details_available: true,
    failed_at: at(3),
  }
  const interrupted = attemptHeader({
    ...host,
    state: 'interrupted',
    session_state: 'interrupted',
    failure: crashed,
  })
  const before = structuredClone(snapshot)
  Object.assign(before.jobs[0], {
    state: 'interrupted',
    session_state: 'interrupted',
    chat_eligible: true,
    continuation: continuationFor({
      session_state: 'interrupted',
      attempt_state: 'interrupted',
      current: true,
    }),
    questions: [],
  })
  validate('ProcessingSnapshot', before)

  let pages: HistoryPages = async () =>
    history([status(1, 1, 'Working')], { attempts: [interrupted] })

  const processing = client((older, attemptId) => pages(older, attemptId))
  processing.read.mockResolvedValue(before)
  processing.replaceSession.mockResolvedValue({
    batch_id: H.batch,
    job_ids: [H.job],
    attempt_ids: [H.attempt2],
  })
  const first = mount(processing)
  await user.click(await screen.findByRole('button', { name: 'Start a fresh session' }))
  await waitFor(() => expect(processing.replaceSession).toHaveBeenCalledTimes(1))
  expect(processing.replaceSession.mock.calls[0][2]).toMatchObject({ attempt_id: H.attempt })

  // Start fresh supersedes the old attempt and moves the job on (`session-replacement.service.ts`); the
  // idle sweep leaves the old session interrupted, and the read projects its advice.
  const after = structuredClone(before)
  Object.assign(after.jobs[0], {
    state: 'queued',
    session_state: 'queued',
    chat_eligible: true,
    attempt_id: H.attempt2,
    attempt_number: '2',
    revision: '3',
    continuation: continuationFor({
      session_state: 'queued',
      attempt_state: 'queued',
      current: true,
    }),
  })
  validate('ProcessingSnapshot', after)
  processing.read.mockResolvedValue(after)
  const replaced = {
    ...interrupted,
    state: 'superseded' as const,
    failure: {
      ...crashed,
      recovery: "A newer session took over from this one, so this one won't continue.",
    },
  }
  const fresh = attemptHeader({
    ...host,
    id: H.attempt2,
    number: 2,
    queued_at: at(5),
    state: 'queued',
    session_state: 'queued',
    started_because: 'after_failure',
  })
  const both = history([status(1, 1, 'Working')], { attempts: [replaced, fresh] })
  // A pinned read names the pinned session as its current one (`agents/tools/history.service.ts`).
  pages = async (_older, attemptId) =>
    attemptId ? { ...both, session: { ...both.session, current_attempt_id: attemptId } } : both
  first.cache.clear()
  cleanup()
  mount(processing, undefined, H.attempt)

  // The pinned attempt's continuation says it is replaced; the failure's recovery agrees.
  const tookOver = "A newer session took over from this one, so this one won't continue."
  expect((await screen.findAllByText(tookOver)).some((node) => node.tagName === 'P')).toBe(true)
  expect(screen.getByText(/moved on from this session/)).toBeVisible()
  expect(screen.getByRole('region', { name: /^Research/ })).toHaveTextContent('Replaced')
  expect(screen.queryByRole('button', { name: 'Start a fresh session' })).toBeNull()
  expect(screen.queryByText(/send a message to continue|send the session a message/i)).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeDisabled()
})

test('only filters with something to show are offered', async () => {
  mount(client(history([status(2, 2, 'Working'), photoView(1, 1)])))
  const filters = await screen.findByRole('group', { name: 'Show' })

  expect(
    within(filters)
      .getAllByRole('button')
      .map((chip) => chip.textContent),
  ).toEqual(['All 2', 'Photos 1'])
})

test('a session with nothing to filter shows no filters', async () => {
  mount(client(history([status(1, 1, 'Working')])))
  await screen.findByText('Working', { selector: 'li *' })

  expect(screen.queryByRole('group', { name: 'Show' })).toBeNull()
})

test('a session with no history yet says there is nothing to show', async () => {
  mount(client(history([])))

  expect(await screen.findByText('Nothing from this session to show.')).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Session conversation' })).toBeNull()
})

test.each([
  ['its question is loaded', [asked, status(1, 1, 'Working')], false],
  ['its question is among older entries', [status(9, 9, 'Working')], true],
])(
  'a waiting session leads to its question only when it isn’t shown: %s',
  async (_, entries, leads) => {
    const processing = client(history(entries))
    const waiting = structuredClone(snapshot)
    waiting.jobs[0].state = 'waiting_for_user'
    waiting.jobs[0].session_state = 'waiting_input'
    processing.read.mockResolvedValue(waiting)
    mount(processing)
    const header = await screen.findByRole('region', { name: 'Research · ATmega328P' })
    await waitFor(() => expect(header).toHaveTextContent('Waiting for you'))

    const link = screen.queryByRole('link', { name: 'Open its question' })
    expect(link?.getAttribute('href') ?? null).toBe(
      leads ? `#${H.batch}/processing/research/${H.question}` : null,
    )
  },
)

test('the rail breaks where a new day is named', async () => {
  const late = { ...status(1, 1, 'Before midnight'), at: new Date(2026, 10, 6, 23).toISOString() }
  const early = { ...status(2, 2, 'After midnight'), at: new Date(2026, 10, 7, 1).toISOString() }
  const last = { ...status(3, 3, 'Later'), at: new Date(2026, 10, 7, 2).toISOString() }
  mount(client(history([last, early, late])))

  const row = async (text: string) => (await screen.findByText(text)).closest('li')

  expect(await row('Before midnight')).not.toHaveAttribute('data-line')
  expect(await row('After midnight')).toHaveAttribute('data-line', 'solid')
})

test('a waiting session’s question hidden by a filter can be shown again', async () => {
  const user = userEvent.setup()
  const processing = client(history([asked, photoView(1, 1)]))
  const waiting = structuredClone(snapshot)
  waiting.jobs[0].state = 'waiting_for_user'
  waiting.jobs[0].session_state = 'waiting_input'
  processing.read.mockResolvedValue(waiting)
  mount(processing)
  const form = await screen.findByRole('form', { name: /Session question/ })
  expect(screen.queryByRole('button', { name: 'Show its question' })).toBeNull()

  await user.click(screen.getByRole('button', { name: /^Photos/ }))
  expect(form).not.toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Show its question' }))

  expect(form).toBeVisible()
  expect(form.closest('[data-question-card]')).toContainElement(
    document.activeElement as HTMLElement,
  )
})

test('a shared session waiting on another lot’s question leads to that question', async () => {
  const processing = client(history([status(9, 9, 'Working')]))
  const shared = structuredClone(snapshot)
  const [job] = shared.jobs
  const otherJob = 'f7000000-0000-4000-8000-00000000000f'
  const otherQuestion = 'f8000000-0000-4000-8000-00000000000f'
  job.state = 'waiting_for_user'
  job.session_state = 'waiting_input'
  shared.jobs.push({
    ...structuredClone(job),
    id: otherJob,
    questions: [{ ...job.questions[0], id: otherQuestion, job_id: otherJob }],
  })
  job.questions = []
  processing.read.mockResolvedValue(shared)
  mount(processing)

  expect(await screen.findByRole('link', { name: 'Open its question' })).toHaveAttribute(
    'href',
    `#${H.batch}/processing/research/${otherQuestion}`,
  )
})

test('a waiting session leads to its question while its history can’t be read', async () => {
  const processing = client(() => Promise.reject(new Error('offline')))
  const waiting = structuredClone(snapshot)
  waiting.jobs[0].state = 'waiting_for_user'
  waiting.jobs[0].session_state = 'waiting_input'
  processing.read.mockResolvedValue(waiting)
  mount(processing)

  expect(await screen.findByText('Session history is unavailable.')).toBeInTheDocument()
  expect(await screen.findByRole('link', { name: 'Open its question' })).toHaveAttribute(
    'href',
    `#${H.batch}/processing/research/${H.question}`,
  )
})
