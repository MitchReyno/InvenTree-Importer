import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import {
  SESSION_HISTORY_PAGE_SIZE,
  type ProcessingJobDto,
  type SessionHistoryDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { composerGate } from '#/test/composer'
import { attemptHeader, H, history, input, proposal, status } from '#/test/session-history'
import { SessionPage } from './SessionPage'

type Props = Parameters<typeof SessionPage>[0]

const chat = input(1, 1, { kind: 'chat', text: 'Use the reel' })
const reading = status(1, 2, 'Reading the bag')
const job = {
  id: H.job,
  attempt_id: H.attempt,
  state: 'running',
  session_state: 'running',
  chat_eligible: true,
} as ProcessingJobDto

function show(
  read: Props['client']['history'] | SessionHistoryDto = history([chat, reading]),
  props: Partial<Props> = {},
) {
  const reads = vi.fn<Props['client']['history']>(
    typeof read === 'function' ? read : async () => read,
  )
  const send = vi.fn<Props['client']['chat']>(async () => ({ item_id: H.inboxItem, seq: '9' }))
  const cache = createServerQueryClient()
  render(
    <SessionPage
      batchId={H.batch}
      jobId={H.job}
      step="research"
      client={{ history: reads, chat: send }}
      job={job}
      subjectLabel={(id) => (id === H.lot ? 'Packet A' : 'Packet B')}
      isLot={(id) => id === H.lot}
      answerForm={() => null}
      openQuestions={() => []}
      isAnswerDirty={() => false}
      verified
      standing="current"
      composer={composerGate()}
      {...props}
    />,
    { cache },
  )

  return { reads, send, cache }
}

const loaded = () => screen.findByRole('heading', { name: 'Research · Packet A' })

const chip = (name: RegExp) =>
  within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })

test('the page shows the whole session, under its step and lot', async () => {
  show()
  await loaded()
  expect(screen.getByText('Use the reel')).toBeVisible()
  expect(screen.getByText('Reading the bag')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Back to Research' })).toHaveAttribute(
    'href',
    `#${H.batch}/processing/research`,
  )
})

test('the page stops showing a cancelled session as working before its history says so', async () => {
  const now = () => document.querySelector('[data-now]')

  show()
  await loaded()
  expect(now()).not.toBeNull()
  cleanup()
  show(undefined, { job: { ...job, session_state: 'cancelled', chat_eligible: false } })
  await loaded()
  expect(now()).toBeNull()
})

test('a filter counts and keeps its own entries', async () => {
  show()
  await loaded()
  expect(chip(/^All/)).toHaveTextContent('2')
  expect(chip(/^Messages/)).toHaveTextContent('1')
  await userEvent.click(chip(/^Messages/))
  expect(screen.getByText('Use the reel')).toBeVisible()
  expect(screen.getByText('Reading the bag')).not.toBeVisible()
})

test('a kept output leads to the one it was kept from, whatever is filtered', async () => {
  const [earlier] = proposal(1, 1, { pages: [], summary: 'The first output' })
  const [later] = proposal(2, 2, { pages: [], summary: 'The kept output' })
  const details = { ...later.details, proposal_id: H.answer, kept_from: H.proposal }
  show(history([earlier, { ...later, details } as typeof later]))
  await loaded()
  const back = screen.getByText('an earlier output', { selector: 'button' })
  await userEvent.click(back)
  expect(document.getElementById(earlier.id)).toContainElement(
    document.activeElement as HTMLElement,
  )
})

test('only a live lot is linked in Review', async () => {
  show(undefined, { isLot: () => false })
  await loaded()
  expect(document.querySelector('a[href*="/review/lots"]')).toBeNull()
  show()
  await waitFor(() =>
    expect(document.querySelector('a[href*="/review/lots"]')).toHaveAttribute(
      'href',
      expect.stringContaining(H.lot),
    ),
  )
})

test('a message can be sent while the history loads, in the same box', async () => {
  const read = deferred<SessionHistoryDto>()
  const { send } = show(() => read.promise)
  const box = screen.getByRole('textbox', { name: 'Message Research' })
  await userEvent.type(box, 'Look again')
  await act(async () => read.resolve(history([chat])))
  await loaded()
  // The box that was being typed in is the one still on screen.
  expect(box).toBeVisible()
  expect(box).toHaveFocus()
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0][2]).toMatchObject({ text: 'Look again', attempt_id: H.attempt })
})

test.each([
  ['a session that isn’t there', new IntakeRequestError(404, 'session_not_found'), 'not found'],
  ['a read that fails', new Error('down'), 'Session history is unavailable.'],
])('%s is told apart', async (_case, error, words) => {
  show(async () => {
    throw error
  })
  expect(await screen.findByText(new RegExp(words), {}, { timeout: 5000 })).toBeVisible()
})

test('older entries are loaded on request, and a failure can be tried again', async () => {
  let down = true
  const { reads } = show(async (_batch, _job, before) => {
    if (!before) {
      return history([reading], { before: '100' })
    }
    if (down) {
      throw new Error('down')
    }

    return history([chat])
  })
  await loaded()
  const older = screen.getByRole('button', { name: 'Load older' })
  await userEvent.click(older)
  expect(await screen.findByRole('alert')).toHaveTextContent('Older entries couldn’t be loaded.')
  down = false
  await userEvent.click(older)
  expect(await screen.findByText('Use the reel')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull()
  expect(reads).toHaveBeenLastCalledWith(H.batch, H.job, '100')
})

test('a full history offers to look below it, and says when nothing is there', async () => {
  show(async (_batch, _job, before) =>
    before
      ? history([], { bottom_cursor: before, page_full: false })
      : history([reading], { bottom_cursor: '100', page_full: true }),
  )
  await loaded()
  expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Check older history' }))
  expect(await screen.findByText('Nothing older was found.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Check older history' })).toBeEnabled()
})

test('loaded older entries say when they wait to be read again', async () => {
  const { cache } = show(async (_batch, _job, before) =>
    before ? history([chat]) : history([reading], { before: '100' }),
  )
  await loaded()
  await userEvent.click(screen.getByRole('button', { name: 'Load older' }))
  expect(await screen.findByText('Use the reel')).toBeVisible()
  // Live updates are off here, so the time shows though nothing has changed.
  expect(screen.getByText(/Older entries:/)).toHaveTextContent(/Last checked at .*[^…]$/)

  act(() => void freshReads(cache).noteHint())
  expect(await screen.findByText(/Older entries:/)).toHaveTextContent(/Last checked at .*Updating…/)
})

test('a message goes to the session shown', async () => {
  const { send } = show()
  await loaded()
  await userEvent.type(screen.getByRole('textbox', { name: 'Message Research' }), 'Look again')
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  const [batchId, jobId, body, key] = send.mock.calls[0]
  expect([batchId, jobId]).toEqual([H.batch, H.job])
  expect(body).toEqual({ idempotency_key: key, text: 'Look again', attempt_id: H.attempt })
})

const both = history([chat], {
  attempts: [
    attemptHeader({ state: 'superseded', session_state: 'interrupted' }),
    attemptHeader({ id: H.attempt2, number: 2 }),
  ],
})

test('a session its lot has moved on from can be read but not messaged', async () => {
  // A read pinned to a session names that session as current (`history.service.ts`).
  const pinned = { ...both, session: { ...both.session, current_attempt_id: H.attempt } }
  const { reads } = show(pinned, {
    attemptId: H.attempt,
    job: { ...job, attempt_id: H.attempt2 },
  })
  await loaded()
  expect(reads.mock.calls[0]).toContain(H.attempt)
  expect(screen.queryByText(/Attempt 2/)).toBeNull()
  expect(screen.getByText(/Open its newest session to send a message\./)).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message Research' })).toBeDisabled()
  expect(
    screen.getByText('This session is kept as history, so it can’t take messages.'),
  ).toBeVisible()
  expect(screen.queryByText(/was cancelled/)).toBeNull()
})

test('a message goes to a session the history doesn’t show yet only when told to', async () => {
  const { send } = show(undefined, { job: { ...job, attempt_id: H.attempt2 } })
  await loaded()
  const reply = deferred<{ item_id: string; seq: string }>()
  send.mockReturnValue(reply.promise)
  await userEvent.type(screen.getByRole('textbox', { name: 'Message Research' }), 'Look again')
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Use this draft for that session' }))
  await userEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledOnce())
  expect(send.mock.calls[0][2]).toMatchObject({ attempt_id: H.attempt2 })
  // The transcript on screen is the earlier session's, which this didn't go to.
  expect(screen.queryByLabelText('Your message, sending')).toBeNull()
  await act(async () => reply.resolve({ item_id: H.inboxItem, seq: '9' }))
  expect(screen.getByText('Queued.')).toBeVisible()
})

test('the job’s own page shows every session it has had', async () => {
  show(both, { job: { ...job, attempt_id: H.attempt2 } })
  await loaded()
  expect(screen.getAllByText(/Attempt 2/).length).toBeGreaterThan(0)
})

test('a refresh that fails keeps the last copy, and says so', async () => {
  let down = false
  const { cache } = show(async () => {
    if (down) {
      throw new Error('down')
    }

    return history([chat])
  })
  await loaded()
  expect(screen.queryByText(/could not be refreshed/)).toBeNull()
  down = true
  await act(async () => cache.invalidateQueries())
  expect(await screen.findByText(/could not be refreshed/, {}, { timeout: 5000 })).toBeVisible()
  expect(screen.getByText('Use the reel')).toBeVisible()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a full page still offers to look below it after a refresh fails', async () => {
  let down = false
  const rows = Array.from({ length: SESSION_HISTORY_PAGE_SIZE }, (_, index) =>
    status(SESSION_HISTORY_PAGE_SIZE - index, 1, `Line ${SESSION_HISTORY_PAGE_SIZE - index}`),
  )
  // As `encodeHistoryCursor` in intake-server/src/agents/tools/history.service.ts writes the
  // oldest row's place: its time, the outbox's stream, its attempt and its sequence.
  const bottom = btoa(JSON.stringify([rows.at(-1)!.at, 1, H.attempt, '1'])).replaceAll('=', '')
  const { cache } = show(async (_batch, _job, before) => {
    if (down && !before) {
      throw new Error('down')
    }

    return history(rows, { bottom_cursor: bottom, page_full: true })
  })
  await loaded()
  down = true
  await act(async () => cache.invalidateQueries())
  await screen.findByText(/could not be refreshed/, {}, { timeout: 5000 })

  expect(screen.getByRole('button', { name: 'Check older history' })).toBeEnabled()
})

test('the page has its session’s state by Processing before the history lands, and once it can’t be read', async () => {
  show(() => new Promise(() => undefined), { standing: 'updating' })
  expect(screen.getByRole('region', { name: 'Session details' })).toHaveTextContent(
    /Working.*Updating…$/,
  )
  cleanup()

  show(undefined, { standing: 'unavailable' })
  const title = (await loaded()).parentElement
  expect(title).toHaveTextContent('Status unavailable')
  expect(document.querySelector('[data-now]')).toBeNull()
})
