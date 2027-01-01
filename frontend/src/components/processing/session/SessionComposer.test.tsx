import { act, cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import type { ProcessingJobDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { clearPending } from '#/processing/pending-messages'
import { clearPendingSends, pendingSendKey } from '#/processing/pending-sends'
import { composerGate } from '#/test/composer'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { attemptHeader, H, history } from '#/test/session-history'
import { SessionComposer } from './SessionComposer'

type Props = Parameters<typeof SessionComposer>[0]

afterEach(() =>
  act(() => {
    clearPending('')
    clearPendingSends()
  }),
)

const scope = { origin: 'o', actorId: 'a', targetId: 't', targetContextId: 'c' }

const jobIn = (attempt_id?: string, more: Partial<ProcessingJobDto> = {}) =>
  ({
    id: H.job,
    attempt_id,
    session_state: 'running',
    chat_eligible: true,
    ...more,
  }) as ProcessingJobDto

function show(first: Partial<Props> = {}) {
  const chat = vi.fn<Props['chat']>(async () => ({ item_id: H.inboxItem, seq: '9' }))

  const composer = (props: Partial<Props>) => {
    const attemptId = 'attemptId' in props ? props.attemptId : H.attempt
    return (
      <SessionComposer
        {...composerGate()}
        storeKey={pendingSendKey(scope, H.batch, attemptId ?? 'unpinned')}
        batchId={H.batch}
        jobId={H.job}
        job={jobIn(H.attempt)}
        attemptId={attemptId}
        label="Message"
        chat={chat}
        history={undefined}
        onScreen={props.history?.session.current_attempt_id}
        refresh={vi.fn()}
        {...props}
      />
    )
  }

  const view = render(composer(first))
  return { chat, show: (props: Partial<Props>) => view.rerender(composer(props)) }
}

const box = () => screen.getByRole('textbox', { name: 'Message' })

const sendButton = () => screen.getByRole('button', { name: 'Send' })

const next = { attemptId: H.attempt2, job: jobIn(H.attempt2) }

test('a message goes to the session Processing names, with no history read', async () => {
  const { chat } = show()
  await userEvent.type(box(), 'Look again{Enter}')
  expect(chat).toHaveBeenCalledExactlyOnceWith(
    H.batch,
    H.job,
    expect.objectContaining({ text: 'Look again', attempt_id: H.attempt }),
    expect.any(String),
    {},
  )
  expect(await screen.findByText('Queued.')).toBeVisible()
})

test.each([
  ['before a read names the session', { attemptId: undefined }, /Waiting for this session’s read/],
  [
    'while the session takes none',
    { job: jobIn(H.attempt, { chat_eligible: false }) },
    /isn’t taking/,
  ],
  ['while the page’s read is landing', { sendUnavailable: 'Updating…' }, 'Updating…'],
])('%s a draft is kept but not sent', async (_when, props, reason) => {
  const { chat } = show(props)
  await userEvent.type(box(), 'Look again{Enter}')
  expect(screen.getByText(reason)).toBeVisible()
  expect(box()).toHaveValue('Look again')
  expect(sendButton()).toBeDisabled()
  expect(chat).not.toHaveBeenCalled()
})

test('a read made stale since it was shown stops the press, and keeps the draft', async () => {
  const { chat } = show({ readyNow: () => false })
  await userEvent.type(box(), 'Look again{Enter}')
  expect(chat).not.toHaveBeenCalled()
  expect(box()).toHaveValue('Look again')
})

test('a draft stays as the lot moves to a new session, and goes there only when told to', async () => {
  const composer = show()
  await userEvent.type(box(), 'Look again')
  composer.show(next)
  expect(box()).toHaveValue('Look again')
  expect(screen.getByText(/written for another session of this lot/)).toBeVisible()
  // More typing doesn't readdress it.
  await userEvent.type(box(), ', please{Enter}')
  expect(composer.chat).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Use it for this session' }))
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[0][2]).toMatchObject({
    text: 'Look again, please',
    attempt_id: H.attempt2,
  })
})

test('a draft typed before the session is named goes to the one that was on screen', async () => {
  const shown = history([], { attempts: [attemptHeader()] })
  const composer = show({ attemptId: undefined, history: shown })
  await userEvent.type(box(), 'Look again')
  composer.show({ history: shown })
  expect(screen.queryByText(/written for another session/)).toBeNull()
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[0][2]).toMatchObject({ attempt_id: H.attempt })
})

test('a draft typed with no session on screen asks before it goes to one', async () => {
  const composer = show({ attemptId: undefined })
  await userEvent.type(box(), 'Look again')
  composer.show({})
  expect(sendButton()).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Use it for this session' })).toBeVisible()
})

test('an earlier session’s box is closed, and doesn’t show the newer one’s draft', async () => {
  const composer = show(next)
  await userEvent.type(box(), 'For the newer one')
  composer.show({ attemptId: H.attempt, job: jobIn(H.attempt2) })
  expect(box()).toBeDisabled()
  expect(box()).toHaveValue('')
  expect(screen.getByText(/Open its newest session to send a message/)).toBeVisible()
  composer.show(next)
  expect(box()).toHaveValue('For the newer one')
})

test('a message lost on the way to a replaced session is recovered from the lot’s newer one', async () => {
  const composer = show()
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  const [first] = composer.chat.mock.calls

  composer.show(next)
  expect(screen.getByText(/to another session of this lot was not confirmed/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  // The same request, to its own session, asking only whether it arrived.
  expect(composer.chat.mock.calls[1]).toEqual([...first.slice(0, 4), { receipt_only: 'true' }])
  expect(await screen.findByText('“Look again” was queued.')).toBeVisible()
  expect(screen.queryByText(/was not confirmed/)).toBeNull()
})

test('a message the replaced session never got waits beside the newer one’s box', async () => {
  const composer = show()
  composer.chat
    .mockRejectedValueOnce(new TypeError('connection reset'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'message_not_committed'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  composer.show(next)
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))

  expect(
    await screen.findByText(/Draft for another session of this lot: “Look again”/),
  ).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('no record of it')
  expect(box()).toHaveValue('')
  await userEvent.click(screen.getByRole('button', { name: 'Use it for this session' }))
  expect(box()).toHaveValue('Look again')
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[2][2]).toMatchObject({ attempt_id: H.attempt2 })
})

test('a draft answers the session on screen, though the lot has moved on from it', async () => {
  // Processing lands first; the history still shows the earlier session.
  const shown = history([], { attempts: [attemptHeader()] })
  const composer = show({ ...next, history: shown })
  await userEvent.type(box(), 'Look again{Enter}')
  expect(composer.chat).not.toHaveBeenCalled()
  expect(screen.getByText(/current session isn’t shown here yet/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Use it for this session' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Use this draft for that session' }))
  expect(box()).toHaveValue('Look again')
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[0][2]).toMatchObject({ attempt_id: H.attempt2 })
})

test('a refused message stays apart from a draft for the newer session', async () => {
  const composer = show()
  const reply = deferred<never>()
  composer.chat.mockReturnValueOnce(reply.promise)
  await userEvent.type(box(), 'For the first{Enter}')
  composer.show(next)
  await userEvent.type(box(), 'For the second')
  await act(async () => reply.reject(new IntakeRequestError(409, 'session_not_reading')))

  expect(box()).toHaveValue('For the second')
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Draft for another session of this lot: “For the first” It wasn’t sent: that session isn’t reading these messages now.',
  )
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[1][2]).toMatchObject({
    text: 'For the second',
    attempt_id: H.attempt2,
  })
  await userEvent.click(screen.getByRole('button', { name: 'Use it for this session' }))
  expect(box()).toHaveValue('For the first')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a message recovered where nothing more can be sent is still said to be queued', async () => {
  const composer = show()
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  composer.show({ job: jobIn(H.attempt, { session_state: 'cancelled', chat_eligible: false }) })
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByText('“Look again” was queued.')).toBeVisible()
})

test('a kept draft can be let go without touching the one in the box', async () => {
  show()
  await userEvent.type(box(), 'For the first')
  cleanup()

  show(next)
  await userEvent.type(box(), 'For the second')
  await userEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
  expect(screen.queryByText(/For the first/)).toBeNull()
  expect(box()).toHaveValue('For the second')
})

test('what became of a recovered message is told by the lot’s next box, until dismissed', async () => {
  const composer = show()
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  const reply = deferred<{ item_id: string; seq: string }>()
  composer.chat.mockReturnValueOnce(reply.promise)
  composer.show(next)
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  cleanup()
  await act(async () => reply.resolve({ item_id: H.inboxItem, seq: '9' }))

  show(next)
  expect(screen.getByText('“Look again” was queued.')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText('“Look again” was queued.')).toBeNull()
})

test('a draft for a newer session isn’t in the box of a view showing the earlier one', async () => {
  const stale = history([], { attempts: [attemptHeader()] })
  show(next)
  await userEvent.type(box(), 'For the second')
  cleanup()

  const composer = show({ ...next, history: stale })
  expect(box()).toHaveValue('')
  expect(screen.getByText(/Draft for another session of this lot: “For the second”/)).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'Write to that session' }))
  expect(box()).toHaveValue('For the second')
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[0][2]).toMatchObject({ attempt_id: H.attempt2 })
})

test('before Processing loads, typing leaves the newer session’s draft alone', async () => {
  const stale = history([], { attempts: [attemptHeader()] })
  show(next)
  await userEvent.type(box(), 'For the second')
  cleanup()

  const composer = show({ attemptId: undefined, job: undefined, history: stale })
  await userEvent.type(box(), 'For the first')
  composer.show({ ...next, history: undefined })
  expect(box()).toHaveValue('For the first')
  expect(sendButton()).toBeDisabled()
  expect(screen.getByText(/Draft for this session of this lot: “For the second”/)).toBeVisible()
})

test('a message sent through one lot of a group is told where its Retry was pressed', async () => {
  const other = 'f5000000-0000-4000-8000-00000000000f'
  const composer = show()
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  composer.show({ jobId: other, job: jobIn(H.attempt, { id: other }) })
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(await screen.findByText('“Look again” was queued.')).toBeVisible()
})

test('an earlier session’s page never puts a newer one’s draft in its box', async () => {
  show(next)
  await userEvent.type(box(), 'For the second')
  cleanup()

  const composer = show({ attemptId: H.attempt, job: undefined })
  expect(box()).toHaveValue('')
  // It may turn out to be an earlier one, so it can't move or drop that draft yet.
  expect(screen.getByText(/“For the second”/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Use it for this session' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull()
  composer.show({ attemptId: H.attempt, job: jobIn(H.attempt2) })
  expect(screen.queryByText(/For the second/)).toBeNull()
  composer.show(next)
  expect(box()).toHaveValue('For the second')
  expect(sendButton()).toBeEnabled()
})

test('a page still loading takes a draft where the lot has no other', async () => {
  const composer = show({ job: undefined })
  await userEvent.type(box(), 'Look again')
  composer.show({})
  expect(sendButton()).toBeEnabled()
})

test('a draft survives being given to the session it is already for', async () => {
  const composer = show()
  await userEvent.type(box(), 'Look again')
  // The history is ahead: it shows a session Processing hasn't named yet.
  const ahead = history([], { attempts: [attemptHeader({ id: H.attempt2, number: 2 })] })
  composer.show({ history: ahead })
  await userEvent.click(screen.getByRole('button', { name: 'Use this draft for that session' }))
  expect(box()).toHaveValue('Look again')
})

test('Retry may queue a message for a session the operator turned the box to', async () => {
  const stale = history([], { attempts: [attemptHeader()] })
  const composer = show({ ...next, history: stale })
  await userEvent.click(screen.getByRole('button', { name: 'Write to that session' }))
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.type(box(), 'Look again{Enter}')
  await userEvent.click(await screen.findByRole('button', { name: 'Retry this message' }))
  // The same message to the same session, as a new send from this box could go.
  expect(composer.chat.mock.calls[1]).toEqual(composer.chat.mock.calls[0])
  expect(composer.chat.mock.calls[1][2]).toMatchObject({ attempt_id: H.attempt2 })
})

test('a message confirmed after its box has gone is told by the lot’s next box', async () => {
  const composer = show()
  const reply = deferred<{ item_id: string; seq: string }>()
  composer.chat.mockReturnValueOnce(reply.promise)
  await userEvent.type(box(), 'Look again{Enter}')
  cleanup()
  show()
  await act(async () => reply.resolve({ item_id: H.inboxItem, seq: '9' }))
  expect(screen.getByText('“Look again” was queued.')).toBeVisible()
})

test('a message confirmed after its session was cancelled is still said to be queued', async () => {
  const composer = show()
  const reply = deferred<{ item_id: string; seq: string }>()
  composer.chat.mockReturnValueOnce(reply.promise)
  await userEvent.type(box(), 'Look again{Enter}')
  composer.show({ job: jobIn(H.attempt, { session_state: 'cancelled', chat_eligible: false }) })
  await act(async () => reply.resolve({ item_id: H.inboxItem, seq: '9' }))
  expect(box()).toBeDisabled()
  expect(screen.getByText('Queued.')).toBeVisible()
})

test.each(['before', 'after'])(
  'a message queued for a session is named once the box is another’s (answered %s)',
  async (answered) => {
    const composer = show()
    const reply = deferred<{ item_id: string; seq: string }>()
    composer.chat.mockReturnValueOnce(reply.promise)
    await userEvent.type(box(), 'Look again{Enter}')

    const answer = () => act(async () => reply.resolve({ item_id: H.inboxItem, seq: '9' }))

    if (answered === 'before') {
      await answer()
      expect(screen.getByText('Queued.')).toBeVisible()
    }
    composer.show(next)
    if (answered === 'after') {
      await answer()
    }
    expect(screen.queryByText('Queued.')).toBeNull()
    expect(screen.getByText('“Look again” was queued.')).toBeVisible()
  },
)
