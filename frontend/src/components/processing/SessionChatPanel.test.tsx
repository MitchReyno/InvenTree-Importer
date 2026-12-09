import { StrictMode } from 'react'
import { IntakeRequestError, processingClient } from '@invimport/contracts/client'
import { act, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { clearPending, hasPendingMessages, pendingMessage } from '#/processing/pending-messages'
import { clearPendingSends, hasAnyPendingSend } from '#/processing/pending-sends'
import { createWriteGate, HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { render } from '#/test/render'
import { SessionChatPanel as SessionChat } from './SessionChatPanel'

afterEach(() => {
  clearPending('')
  clearUnsavedDrafts()
})

test('the composer queues a message for a finished session', async () => {
  const send = vi.fn().mockResolvedValue({ seq: '1' })
  render(
    <SessionChat
      storeKey="batch:finished"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="finished"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  const field = screen.getByLabelText('Message this session')
  expect(field).toBeEnabled()
  fireEvent.change(field, { target: { value: 'Is the date code readable?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/Queued/)
  expect(send).toHaveBeenCalledWith('Is the date code readable?', expect.any(String))
  await waitFor(() => expect(field).toHaveValue(''))
})

test('an unconfirmed send keeps its message and key until retried or discarded', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ seq: '1' })
  render(
    <SessionChat
      storeKey="batch:running-1"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Is the date code readable?' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)
  // A new draft cannot be sent, nor can it change the pending message or its key.
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Another' } })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/Queued/)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
  expect(send.mock.calls[1][0]).toBe('Is the date code readable?')
  expect(screen.getByLabelText('Message this session')).toHaveValue('Another')
})

test('discarding an unconfirmed send frees the composer', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('offline'))
  render(
    <SessionChat
      storeKey="batch:running-2"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Hello' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
  expect(screen.queryByText(/was not confirmed/)).not.toBeInTheDocument()
})

test('a cancelled session offers a fresh session and takes no messages', () => {
  const startFresh = vi.fn()
  render(
    <SessionChat
      storeKey="batch:cancelled"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="cancelled"
      send={vi.fn()}
      startFresh={startFresh}
    />,
  )
  expect(screen.getByLabelText('Message this session')).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Start a fresh session' }))
  expect(startFresh).toHaveBeenCalled()
})

test('an unconfirmed send survives leaving and returning to the session', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ seq: '1' })
  const view = render(
    <SessionChat
      storeKey="batch:navigate"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="finished"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Back label?' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)
  view.unmount()
  render(
    <SessionChat
      storeKey="batch:navigate"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="finished"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/Queued/)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

test('leaving during an unresolved send cannot start a second send of it', async () => {
  let reject: (error: Error) => void = () => {}

  const send = vi
    .fn()
    .mockImplementationOnce(() => new Promise((_, fail) => (reject = fail)))
    .mockResolvedValue({ seq: '1' })
  const view = render(
    <SessionChat
      storeKey="batch:in-flight"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="finished"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Back label?' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  view.unmount()
  render(
    <SessionChat
      storeKey="batch:in-flight"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="finished"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Back label?' },
  })
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  reject(new Error('lost'))
  fireEvent.click(await screen.findByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/Queued/)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

test('a failed session explains that a fresh session is needed after sending', async () => {
  const send = vi.fn().mockResolvedValue({ seq: '1' })
  render(
    <SessionChat
      storeKey="batch:failed"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="failed"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Hello?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(/start a fresh session to continue/)).toBeVisible()
})

test('offers explicit replacement for an incompatible conversation without losing the draft', async () => {
  const startFresh = vi.fn()
  const send = vi.fn()
  render(
    <SessionChat
      storeKey="batch:legacy"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="resume_unavailable"
      send={send}
      startFresh={startFresh}
    />,
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Message this session' }),
    'Keep my draft',
  )
  expect(screen.getByText(/History and queued messages will be kept/)).toBeVisible()
  expect(startFresh).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Start a fresh session' }))
  expect(startFresh).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Message this session' })).toHaveValue('Keep my draft')
})

test('a cancelled session takes no messages', () => {
  render(
    <SessionChat
      storeKey="batch:cancelled-history"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="cancelled"
      send={vi.fn()}
      startFresh={vi.fn()}
    />,
  )
  // The conversation is the history above; the box has no message list of its own.
  expect(screen.queryByRole('log')).toBeNull()
  expect(screen.getByLabelText('Message this session')).toBeDisabled()
})

test('a retry waits while sending is unavailable, then reuses the original message and key', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ seq: '1' })

  const panel = (unavailable?: string) => (
    <SessionChat
      storeKey="batch:guarded-retry"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={send}
      startFresh={vi.fn()}
      sendUnavailable={unavailable}
      retryUnavailable={unavailable}
    />
  )

  const view = render(panel())
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Check the reel label' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)

  view.rerender(panel('Updating…'))
  expect(screen.getByRole('button', { name: 'Retry this message' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  expect(send).toHaveBeenCalledTimes(1)

  view.rerender(panel())
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/Queued/)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

test('a cancelled session still offers to retry its unconfirmed message', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'session_not_reading'))

  const panel = (state: 'running' | 'cancelled') => (
    <SessionChat
      storeKey="batch:cancelled-retry"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state={state}
      send={send}
      startFresh={vi.fn()}
    />
  )

  const view = render(panel('running'))
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Check the reel label' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)

  view.rerender(panel('cancelled'))
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  // Never saved: the retry learns so, and the message is no longer held.
  expect(await screen.findByText(/wasn’t sent/)).toBeVisible()
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
  expect(screen.queryByText(/was not confirmed/)).toBeNull()
})

test('a decoded receipt arriving after a boundary begins stays unconfirmed and triggers no refresh', async () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const decode = deferred<{ seq: string }>()
  const send = vi.fn().mockReturnValue(decode.promise)
  const refresh = vi.fn()
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:post-fence-boundary"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={send}
        refresh={refresh}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Arrives during decode' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))

  act(() => {
    gate.observeHistory('70000000-0000-4000-8000-00000000000b')
  })
  await act(async () => {
    decode.resolve({ seq: '9' })
  })
  expect(await screen.findByText(/was not confirmed/)).toBeVisible()
  expect(refresh).not.toHaveBeenCalled()
})

test('an unsent chat draft still registers under React StrictMode', () => {
  clearUnsavedDrafts()
  const view = render(
    <StrictMode>
      <SessionChat
        storeKey="batch:strict-mode"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={vi.fn()}
        startFresh={vi.fn()}
      />
    </StrictMode>,
  )
  try {
    fireEvent.change(screen.getByLabelText('Message this session'), {
      target: { value: 'Draft under StrictMode' },
    })
    expect(hasUnsavedDrafts()).toBe(true)
  } finally {
    view.unmount()
    clearUnsavedDrafts()
  }
})

test('a typed chat draft survives switching to cancelled and remains in pending-messages', () => {
  const startFresh = vi.fn()
  const view = render(
    <SessionChat
      storeKey="batch:cancel-draft"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={vi.fn()}
      startFresh={startFresh}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Keep across cancellation' },
  })

  view.rerender(
    <SessionChat
      storeKey="batch:cancel-draft"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="cancelled"
      send={vi.fn()}
      startFresh={startFresh}
    />,
  )

  const box = screen.getByLabelText('Message this session')
  expect(box).toHaveAttribute('readonly')
  expect(box).not.toBeDisabled()
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(box).toHaveValue('Keep across cancellation')
  expect(hasPendingMessages()).toBe(true)
  expect(hasUnsavedDrafts()).toBe(true)
  expect(pendingMessage('draft:batch:cancel-draft').text).toBe('Keep across cancellation')

  fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }))
  expect(box).toHaveValue('')
  expect(box).toBeDisabled()
  expect(hasPendingMessages()).toBe(false)
  expect(hasUnsavedDrafts()).toBe(false)
})

test('a decoded receipt arriving after update_required latches stays unconfirmed and triggers no refresh', async () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const decode = deferred<{ seq: string }>()
  const send = vi.fn().mockReturnValue(decode.promise)
  const refresh = vi.fn()
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:post-fence-update-required"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={send}
        refresh={refresh}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Arrives after update_required' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))

  act(() => {
    gate.latch('update_required')
  })
  await act(async () => {
    decode.resolve({ seq: '10' })
  })
  expect(await screen.findByText(/was not confirmed/)).toBeVisible()
  expect(refresh).not.toHaveBeenCalled()
})

test('disables Send and Retry when the write gate is blocked', async () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const send = vi.fn().mockRejectedValueOnce(new Error('offline'))
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:blocked-controls"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={send}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'First message' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)
  fireEvent.change(box, { target: { value: 'Queued draft' } })

  act(() => {
    gate.latch('update_required')
  })

  expect(screen.getByRole('button', { name: 'Retry this message' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  expect(box).toHaveValue('Queued draft')
})

test('restores the draft to pending-messages without marking unconfirmed on a pre-dispatch WritesBlocked race', async () => {
  const send = vi.fn().mockRejectedValueOnce(new WritesBlocked('update_required'))
  render(
    <SessionChat
      storeKey="batch:pre-dispatch-race"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={send}
      startFresh={vi.fn()}
    />,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'Draft kept on refusal' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))

  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(screen.queryByText(/was not confirmed/)).not.toBeInTheDocument()
  expect(box).toHaveValue('Draft kept on refusal')
  expect(pendingMessage('draft:batch:pre-dispatch-race').text).toBe('Draft kept on refusal')
})

test('a Retry hitting a pre-dispatch WritesBlocked race via the real client keeps the unconfirmed send and draft intact', async () => {
  const transport = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('offline'))
  const gate = createWriteGate(transport)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const client = processingClient(location.origin, 'a'.repeat(64), gate.bound())
  let calls = 0
  const send = vi.fn(async (text: string, key: string) => {
    calls += 1
    if (calls === 2) {
      gate.latch('update_required')
    }
    return client.chat(
      '10000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000003',
      { idempotency_key: key, text },
      key,
    )
  })
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:retry-blocked-race"
        batchId="10000000-0000-4000-8000-000000000001"
        jobId="30000000-0000-4000-8000-000000000003"
        attemptId="attempt"
        state="running"
        send={send}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'First unconfirmed message' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)

  fireEvent.change(box, { target: { value: 'Separate draft stays in box' } })
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))

  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(transport).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/First unconfirmed message/)).toBeVisible()
  expect(screen.getByText(/was not confirmed/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Retry this message' })).toBeDisabled()
  expect(box).toHaveValue('Separate draft stays in box')
  expect(pendingMessage('draft:batch:retry-blocked-race').text).toBe('Separate draft stays in box')
})

test('keeps the draft when submit runs after the gate latches but before composer props disable', () => {
  const gate = createWriteGate()
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const send = vi.fn()
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:early-guard-race"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={send}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'Kept if gate latches before re-render' } })

  gate.latch('update_required')
  fireEvent.submit(box.closest('form')!)

  expect(send).not.toHaveBeenCalled()
  expect(box).toHaveValue('Kept if gate latches before re-render')
  expect(pendingMessage('draft:batch:early-guard-race').text).toBe(
    'Kept if gate latches before re-render',
  )
})

test('preserves a newer composer draft when a delayed send refusal lands', async () => {
  const firstReply = deferred<{ seq: string }>()
  const send = vi.fn().mockReturnValueOnce(firstReply.promise)
  render(
    <SessionChat
      storeKey="batch:delayed-refusal-preserves-next"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={send}
      startFresh={vi.fn()}
    />,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'Message A' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

  fireEvent.change(box, { target: { value: 'Message B in progress' } })

  await act(async () => {
    firstReply.reject(new WritesBlocked('update_required'))
  })

  expect(box).toHaveValue('Message B in progress')
  expect(pendingMessage('draft:batch:delayed-refusal-preserves-next').text).toBe(
    'Message B in progress',
  )
  expect(await screen.findByText(/Sending “Message A” was not confirmed/)).toBeVisible()
})

test('does not resurrect a discarded send when delayed request preparation hits a post-adoption boundary', async () => {
  const prep = deferred<void>()
  const transport = vi.fn<typeof fetch>()
  const refresh = vi.fn()
  const gate = createWriteGate(transport)
  gate.observeHistory('70000000-0000-4000-8000-00000000000a')
  const sendFetch = gate.bound()
  let caught: unknown
  const send = vi.fn(async () => {
    await prep.promise
    try {
      await sendFetch(`${location.origin}/api/v1/batches/b/sessions/s/messages`, {
        method: 'POST',
      })
    } catch (error) {
      caught = error
      throw error
    }
    return { seq: '1' }
  })
  render(
    <WriteGateContext.Provider value={gate}>
      <SessionChat
        storeKey="batch:discard-before-refusal"
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state="running"
        send={send}
        refresh={refresh}
        startFresh={vi.fn()}
      />
    </WriteGateContext.Provider>,
  )

  const box = screen.getByLabelText('Message this session')
  fireEvent.change(box, { target: { value: 'Message A to discard' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))

  act(() => {
    gate.observeHistory('80000000-0000-4000-8000-00000000000b')
    clearPending('')
    clearPendingSends()
    gate.adoptHistory('80000000-0000-4000-8000-00000000000b')
  })
  expect(hasAnyPendingSend()).toBe(false)
  expect(box).toHaveValue('')

  await act(async () => {
    prep.resolve()
    await Promise.resolve()
  })

  expect(caught).toBeInstanceOf(HistoryChanged)
  expect((caught as HistoryChanged).dispatched).toBe(false)
  expect(transport).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
  expect(box).toHaveValue('')
  expect(pendingMessage('draft:batch:discard-before-refusal').text).toBe('')
  expect(hasAnyPendingSend()).toBe(false)
})

/**
 * A message resumes only the session runner's `RESUMABLE` states, and these need a fresh session.
 * The server's failure advice keeps the same table (`intake-server/tests/session-failures.test.ts`).
 */
const RESUMES_ON_MESSAGE = new Set(['interrupted', 'waiting_input', 'finished'])
const NEEDS_FRESH_SESSION = new Set([
  'failed',
  'resume_unavailable',
  'waiting_for_login',
  'cancelled',
])

/** What the panel says each stopped session needs, written out by hand. */
const NEXT_STEP = {
  interrupted:
    'This session was interrupted. Send a message to continue it, or start a fresh session. History and queued messages will be kept.',
  failed:
    "This session stopped with an error and can't continue. Start a fresh session to go on. History and queued messages will be kept.",
  resume_unavailable:
    "This session can't be resumed. Start a fresh session to go on. History and queued messages will be kept.",
  waiting_for_login:
    'Sign the agent in again, then start a fresh session to go on. History and queued messages will be kept.',
  cancelled: 'This session was cancelled.',
} as const

const SESSION_STATES = [
  'queued',
  'running',
  'waiting_input',
  'finished',
  'cancelling',
  'cancelled',
  'interrupted',
  'failed',
  'waiting_for_login',
  'waiting_for_capacity',
  'resume_unavailable',
] as const

test.each(SESSION_STATES)(
  'a %s session says what continues it, and offers resuming only where a message does',
  (state) => {
    render(
      <SessionChat
        storeKey={`batch:${state}`}
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state={state}
        send={vi.fn()}
        startFresh={vi.fn()}
      />,
    )
    const fresh = screen.queryByRole('button', { name: 'Start a fresh session' })
    // The line's own words, without the button that follows them.
    const paragraph = fresh?.closest('p')?.textContent
    const line = paragraph?.slice(0, paragraph.lastIndexOf(fresh!.textContent!)).trim()
    const expected = (NEXT_STEP as Partial<Record<string, string>>)[state]
    expect(line).toBe(expected)
    expect(screen.queryByText(/needs a fresh conversation|can be resumed/)).toBeNull()
    if (NEEDS_FRESH_SESSION.has(state)) {
      expect(line).toMatch(/start a fresh session|cancelled/i)
      expect(line ?? '').not.toMatch(/send a message/i)
    }
    if (line !== undefined) {
      expect(/send a message/i.test(line)).toBe(RESUMES_ON_MESSAGE.has(state))
    }
  },
)

test('a message to an interrupted session says it resumes to answer', async () => {
  const send = vi.fn().mockResolvedValue({ seq: '1' })
  render(
    <SessionChat
      storeKey="batch:interrupted-send"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="interrupted"
      send={send}
      startFresh={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Go on' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText('Queued. The session resumes to answer.')).toBeVisible()
})

/** What a paused batch's interrupted session says, by hand: the wake sweep skips a paused batch. */
const PAUSED_INTERRUPTED =
  "This session was interrupted and the batch's agents are paused. A message you send waits until you press Resume, then continues it. Or start a fresh session. History and queued messages will be kept."

test('an interrupted session in a paused batch says a message waits for Resume', async () => {
  const send = vi.fn().mockResolvedValue({ seq: '1' })
  render(
    <SessionChat
      storeKey="batch:paused-interrupted"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="interrupted"
      paused
      send={send}
      startFresh={vi.fn()}
    />,
  )
  const fresh = screen.getByRole('button', { name: 'Start a fresh session' })
  const paragraph = fresh.closest('p')!.textContent!
  expect(paragraph.slice(0, paragraph.lastIndexOf(fresh.textContent!)).trim()).toBe(
    PAUSED_INTERRUPTED,
  )
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Go on' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(
    await screen.findByText(
      "Queued. The batch's agents are paused, so the session reads it once you press Resume.",
    ),
  ).toBeVisible()
  expect(screen.queryByText('Queued. The session resumes to answer.')).toBeNull()
})

test.each(['waiting_input', 'finished', 'queued'] as const)(
  'a message to a %s session in a paused batch waits for Resume',
  async (state) => {
    render(
      <SessionChat
        storeKey={`batch:paused-${state}`}
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state={state}
        paused
        send={vi.fn().mockResolvedValue({ seq: '1' })}
        startFresh={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Go on' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText(/once you press Resume/)).toBeVisible()
  },
)

test('an interrupted session in an archived batch says to resume the batch, without Start fresh', () => {
  render(
    <SessionChat
      storeKey="batch:archived-interrupted"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="interrupted"
      archived
      send={vi.fn()}
      startFresh={vi.fn()}
    />,
  )
  expect(
    screen.getByText('The batch is archived. Resume the batch to continue this session.'),
  ).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Start a fresh session' })).toBeNull()
  expect(screen.queryByText(/send a message/i)).toBeNull()
})

test.each(SESSION_STATES)(
  'a replaced %s session is history: no message advice, no Start fresh, no composer',
  (state) => {
    render(
      <SessionChat
        storeKey={`batch:replaced-${state}`}
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state={state}
        replaced
        send={vi.fn()}
        startFresh={vi.fn()}
      />,
    )
    expect(
      screen.getByText(
        'A newer session has taken over from this one. This one is kept as history.',
      ),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Start a fresh session' })).toBeNull()
    expect(screen.queryByText(/send a message|start a fresh/i)).toBeNull()
    expect(screen.getByLabelText('Message this session')).toBeDisabled()
  },
)
