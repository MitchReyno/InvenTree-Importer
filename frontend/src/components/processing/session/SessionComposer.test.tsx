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

test('a message the replaced session never got comes back still addressed to it', async () => {
  const composer = show()
  composer.chat
    .mockRejectedValueOnce(new TypeError('connection reset'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'message_not_committed'))
  await userEvent.type(box(), 'Look again{Enter}')
  await screen.findByText(/was not confirmed/)
  composer.show(next)
  await userEvent.click(screen.getByRole('button', { name: 'Retry this message' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('no record of it')
  expect(box()).toHaveValue('Look again')
  expect(sendButton()).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Use it for this session' }))
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[2][2]).toMatchObject({ attempt_id: H.attempt2 })
})

test('a draft answers the session on screen, though the lot has moved on from it', async () => {
  // Processing lands first; the history still shows the earlier session.
  const shown = history([], { attempts: [attemptHeader()] })
  const composer = show({ ...next, history: shown })
  await userEvent.type(box(), 'Look again{Enter}')
  expect(composer.chat).not.toHaveBeenCalled()
  // The page says the destination isn't what it shows, rather than calling it this session.
  expect(screen.getByText(/newer session, which isn’t shown here yet/)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Use it for this session' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Use it for the newer session' }))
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
    '“For the first” to another session of this lot wasn’t queued. It wasn’t sent: that session isn’t reading these messages now.',
  )
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[1][2]).toMatchObject({
    text: 'For the second',
    attempt_id: H.attempt2,
  })
  await userEvent.click(screen.getByRole('button', { name: 'Put it in the message box' }))
  expect(box()).toHaveValue('For the first')
  expect(screen.queryByRole('alert')).toBeNull()
  await userEvent.click(sendButton())
  expect(composer.chat.mock.calls[2][2]).toMatchObject({
    text: 'For the first',
    attempt_id: H.attempt2,
  })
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

test('a refused message put back is for the session on screen, not one it doesn’t show', async () => {
  const shown = history([], { attempts: [attemptHeader()] })
  const composer = show({ history: shown })
  const reply = deferred<never>()
  composer.chat.mockReturnValueOnce(reply.promise)
  await userEvent.type(box(), 'For the first{Enter}')
  const moved = history([], { attempts: [attemptHeader({ id: H.attempt2, number: 2 })] })
  composer.show({ ...next, history: moved })
  await userEvent.type(box(), 'For the second')
  await act(async () => reply.reject(new IntakeRequestError(409, 'session_not_reading')))
  // A third session takes over, which the page doesn't show yet.
  const third = 'f4000000-0000-4000-8000-00000000000f'
  composer.show({ attemptId: third, job: jobIn(third), history: moved })
  await userEvent.click(screen.getByRole('button', { name: 'Put it in the message box' }))
  expect(box()).toHaveValue('For the first\n\nFor the second')
  expect(sendButton()).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Use it for the newer session' })).toBeVisible()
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

test('a draft for a newer session asks again on a view still showing the earlier one', async () => {
  const stale = history([], { attempts: [attemptHeader()] })
  show(next)
  await userEvent.type(box(), 'For the second')
  cleanup()

  const composer = show({ ...next, history: stale })
  expect(screen.getByText(/isn’t shown here yet. This draft is for it/)).toBeVisible()
  expect(sendButton()).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Use it for the newer session' }))
  composer.chat.mockRejectedValueOnce(new TypeError('connection reset'))
  await userEvent.click(sendButton())
  await userEvent.click(await screen.findByRole('button', { name: 'Retry this message' }))
  expect(composer.chat.mock.calls[1]).toContainEqual({ receipt_only: 'true' })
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

test('an earlier session’s page neither shows nor replaces a newer one’s draft while it loads', async () => {
  show(next)
  await userEvent.type(box(), 'For the second')
  cleanup()

  const composer = show({ attemptId: H.attempt, job: undefined })
  expect(box()).toHaveValue('')
  expect(box()).toBeDisabled()
  expect(screen.getByText(/has a draft for another session/)).toBeVisible()
  composer.show({ attemptId: H.attempt, job: jobIn(H.attempt2) })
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
