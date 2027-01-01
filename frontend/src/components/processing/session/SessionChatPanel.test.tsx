import { StrictMode } from 'react'
import { IntakeRequestError, processingClient } from '@invimport/contracts/client'
import {
  START_FRESH_REFUSAL_TEXT,
  type SessionContinuationDto,
  type SessionStateDto,
} from '@invimport/contracts'
import { act, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import { WriteGateContext } from '#/context'
import { clearUnsavedDrafts, hasUnsavedDrafts } from '#/lifecycle/unsaved-drafts'
import { clearPending, hasPendingMessages, pendingMessage } from '#/processing/pending-messages'
import { chatDraftKey, clearPendingSends, hasAnyPendingSend } from '#/processing/pending-sends'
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
  expect(send).toHaveBeenCalledWith(
    'Is the date code readable?',
    expect.any(String),
    'job',
    false,
    'attempt',
  )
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
  await screen.findByText(/was queued/)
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
      continuation={{ action: 'fresh', needs: [], stopped: 'cancelled' }}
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
  await screen.findByText(/was queued/)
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
  await screen.findByText(/was queued/)
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
})

test('a failed session confirms only that the message is queued', async () => {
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
  expect(await screen.findByRole('status')).toHaveTextContent(/^Queued\.$/)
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
      continuation={{ action: 'fresh', needs: [], stopped: 'resume_unavailable' }}
      send={send}
      startFresh={startFresh}
    />,
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Message this session' }),
    'Keep my draft',
  )
  expect(
    screen.getByText(/kept, and messages that this session wasn’t given move to the new one/),
  ).toBeVisible()
  expect(startFresh).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Start a fresh session' }))
  expect(startFresh).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Message this session' })).toHaveValue('Keep my draft')
})

test('Start fresh on one lot of a group says only that lot’s messages move', () => {
  render(
    <SessionChat
      storeKey="batch:grouped"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="resume_unavailable"
      continuation={{ action: 'fresh', needs: [], stopped: 'resume_unavailable' }}
      grouped
      send={vi.fn()}
      startFresh={vi.fn()}
    />,
  )

  expect(screen.getByText(/messages sent through this lot that this session wasn’t/)).toBeVisible()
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
  expect(screen.getByText('This session was cancelled, so it can’t take messages.')).toBeVisible()
})

test('a retry while a new message can’t go asks only for the receipt of the original', async () => {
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
    />
  )

  const view = render(panel())
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Check the reel label' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText(/was not confirmed/)

  view.rerender(panel('Updating…'))
  fireEvent.click(screen.getByRole('button', { name: 'Retry this message' }))
  await screen.findByText(/was queued/)
  const [text, key, job] = send.mock.calls[0]
  expect(send.mock.calls).toEqual([
    [text, key, job, false, 'attempt'],
    [text, key, job, true, 'attempt'],
  ])
})

test('a cancelled session still offers to retry its unconfirmed message', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new IntakeRequestError(409, 'message_not_committed'))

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
  // It asks only for the receipt, learns there is none, and no longer holds the message.
  expect(await screen.findByText(/The server has no record of it/)).toBeVisible()
  expect(send.mock.calls[1]).toEqual([...send.mock.calls[0].slice(0, 3), true, 'attempt'])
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
  expect(pendingMessage(chatDraftKey('batch:cancel-draft', 'job')).text).toBe(
    'Keep across cancellation',
  )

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
  expect(pendingMessage(chatDraftKey('batch:pre-dispatch-race', 'job')).text).toBe(
    'Draft kept on refusal',
  )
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
  expect(
    pendingMessage(chatDraftKey('batch:retry-blocked-race', '30000000-0000-4000-8000-000000000003'))
      .text,
  ).toBe('Separate draft stays in box')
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
  expect(pendingMessage(chatDraftKey('batch:early-guard-race', 'job')).text).toBe(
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

  // It never left the page, so it goes back ahead of the newer draft.
  expect(await screen.findByRole('alert')).toHaveTextContent('is back in the message box')
  expect(screen.queryByText(/was not confirmed/)).toBeNull()
  expect(box).toHaveValue('Message A\n\nMessage B in progress')
  expect(pendingMessage(chatDraftKey('batch:delayed-refusal-preserves-next', 'job')).text).toBe(
    'Message A\n\nMessage B in progress',
  )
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
  expect(pendingMessage(chatDraftKey('batch:discard-before-refusal', 'job')).text).toBe('')
  expect(hasAnyPendingSend()).toBe(false)
})

/** Continuations as the server's `decideContinuation` returns them (`agents/session/continuation.service.ts`). */
const MESSAGE: SessionContinuationDto = { action: 'message', needs: [] }
const PAUSED: SessionContinuationDto = { action: 'message', needs: ['resume_agents'] }
const SETTLING: SessionContinuationDto = {
  action: 'queued',
  needs: [],
  waits_for: ['notices_settling'],
}
const FAILED: SessionContinuationDto = { action: 'fresh', needs: [], stopped: 'failed' }
const CANCELLED: SessionContinuationDto = { action: 'fresh', needs: [], stopped: 'cancelled' }
const REPLACED: SessionContinuationDto = { action: 'replaced', needs: [] }

/** What the panel says for each continuation, written out by hand; null where it says nothing. */
const NEXT_STEP: [string, SessionStateDto, SessionContinuationDto, string | null, boolean][] = [
  ['running', 'running', { action: 'running', needs: [] }, null, false],
  ['waiting for an answer', 'waiting_input', MESSAGE, null, false],
  [
    'interrupted',
    'interrupted',
    MESSAGE,
    'This session was interrupted. Send the session a message to continue it.',
    true,
  ],
  [
    'interrupted while paused',
    'interrupted',
    PAUSED,
    "This session was interrupted. The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
    true,
  ],
  [
    'interrupted while its notices settle',
    'interrupted',
    SETTLING,
    "This session was interrupted. The queued session continues once the notices of the operator's recent changes settle.",
    true,
  ],
  [
    'finished while its notices settle',
    'finished',
    SETTLING,
    "The queued session continues once the notices of the operator's recent changes settle.",
    false,
  ],
  [
    'finished while paused',
    'finished',
    PAUSED,
    "The batch's agents are paused. Resume the batch's agents, then send the session a message to continue it.",
    false,
  ],
  [
    'interrupted in an archived batch',
    'interrupted',
    { action: 'message', needs: ['unarchive'] },
    'This session was interrupted. The batch is archived. Press Resume archived batch, then send the session a message to continue it.',
    true,
  ],
  ['queued', 'queued', { action: 'queued', needs: [] }, null, false],
  [
    'queued while paused',
    'queued',
    { action: 'queued', needs: ['resume_agents'] },
    "The batch's agents are paused. Resume the batch's agents, then the queued session continues.",
    false,
  ],
  ['failed', 'failed', FAILED, "This session can't continue. Start a fresh session.", true],
  [
    'signed out',
    'waiting_for_login',
    { action: 'fresh', needs: ['sign_in'], stopped: 'waiting_for_login' },
    "This session can't continue. The agent is signed out. Sign the agent in again, then start a fresh session.",
    true,
  ],
  [
    'cancelled before the worker settles its row',
    'interrupted',
    CANCELLED,
    "This session was cancelled, so it won't continue. Start a fresh session.",
    true,
  ],
  [
    'held by Match',
    'interrupted',
    {
      action: 'message',
      needs: [],
      lot: { standing: 'held', via: { job_id: 'j2', lot_id: 'l2' } },
    },
    "Match holds this lot, so the session doesn't read its messages. Send the message from Lot B, a lot still in this session.",
    false,
  ],
]

test.each(NEXT_STEP)(
  'a session %s says how it continues, from its continuation',
  (_, state, continuation, expected, fresh) => {
    render(
      <SessionChat
        storeKey={`batch:${_}`}
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state={state}
        continuation={continuation}
        lotLabel={(lotId) => (lotId === 'l2' ? 'Lot B' : undefined)}
        send={vi.fn()}
        startFresh={vi.fn()}
      />,
    )
    const button = screen.queryByRole('button', { name: 'Start a fresh session' })
    expect(button !== null).toBe(fresh)
    const paragraph = expected === null ? null : screen.getByText(expected, { exact: false })
    if (expected === null) {
      expect(screen.queryByText(/continue|can't|cancelled/)).toBeNull()
    } else {
      expect(paragraph).toBeVisible()
    }
  },
)

test('a send says only that it is queued, whatever the session will do next', async () => {
  for (const [key, state, continuation] of [
    ['interrupted', 'interrupted', MESSAGE],
    ['paused', 'interrupted', PAUSED],
    ['failed', 'failed', FAILED],
  ] as const) {
    const view = render(
      <SessionChat
        storeKey={`batch:queued-${key}`}
        batchId="batch"
        jobId="job"
        attemptId="attempt"
        state={state}
        continuation={continuation}
        send={vi.fn().mockResolvedValue({ seq: '1' })}
        startFresh={vi.fn()}
      />,
    )
    fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Go on' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByRole('status')).toHaveTextContent(/^Queued\.$/)
    view.unmount()
  }
})

/** A panel showing an interrupted session, its continuation from whichever read landed last. */
function interruptedPanel(continuation: SessionContinuationDto) {
  return (
    <SessionChat
      storeKey="batch:pause-order"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="interrupted"
      continuation={continuation}
      send={vi.fn().mockResolvedValue({ seq: '1' })}
      startFresh={vi.fn()}
    />
  )
}

test.each([
  ['a pause, then Resume', [PAUSED, MESSAGE]],
  ['Resume, then a pause', [MESSAGE, PAUSED]],
] as const)('after %s lands, the advice follows the latest read', async (_, [first, last]) => {
  const view = render(interruptedPanel(first))
  fireEvent.change(screen.getByLabelText('Message this session'), { target: { value: 'Go on' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByRole('status')).toHaveTextContent(/^Queued\.$/)
  view.rerender(interruptedPanel(last))
  const paused = last === PAUSED
  expect(screen.queryByText(/The batch's agents are paused/) !== null).toBe(paused)
  expect(screen.getByText(/send the session a message to continue it/i)).toBeVisible()
  // The confirmation stays true whichever way the batch went: the message is queued.
  expect(screen.getByRole('status')).toHaveTextContent(/^Queued\.$/)
})

test.each([
  ['replaced', REPLACED, "A newer session took over from this one, so this one won't continue."],
  [
    'back in the queue',
    { action: 'history', needs: [] } as SessionContinuationDto,
    "This session won't continue. It is kept as history.",
  ],
])('a %s session is history: no Start fresh, no composer', (_, continuation, text) => {
  render(
    <SessionChat
      storeKey={`batch:history-${_}`}
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="interrupted"
      continuation={continuation}
      send={vi.fn()}
      startFresh={vi.fn()}
    />,
  )
  expect(screen.getByText(text)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Start a fresh session' })).toBeNull()
  expect(screen.queryByText(/send the session a message/i)).toBeNull()
  expect(screen.getByLabelText('Message this session')).toBeDisabled()
  expect(
    screen.getByText('This session is kept as history, so it can’t take messages.'),
  ).toBeVisible()
})

test('a refusal that lands while the drawer is closed is told when it opens again', async () => {
  const reply = deferred<{ seq: string }>()

  const panel = () => (
    <SessionChat
      storeKey="batch:refused-while-closed"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="running"
      send={() => reply.promise}
      startFresh={vi.fn()}
    />
  )

  const first = render(panel())
  fireEvent.change(screen.getByLabelText('Message this session'), {
    target: { value: 'Count them' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  first.unmount()
  await act(async () => reply.reject(new IntakeRequestError(409, 'batch_archived')))
  render(panel())
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The refused message is back in the message box. It wasn’t sent: this batch is archived.',
  )
  const box = screen.getByLabelText('Message this session')
  expect(box).toHaveValue('Count them')
  // A changed message is a new one, so the old answer goes.
  fireEvent.change(box, { target: { value: 'Count them again' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(box, { target: { value: '' } })
})

test.each([
  [
    'while the button gives it too',
    START_FRESH_REFUSAL_TEXT.agent_settings_required,
    /^This session can't continue\. .*can’t start yet/,
  ],
  [
    'until the button waits for a newer answer',
    'Updating…',
    /^This session can't continue\. .*Checking whether/,
  ],
  [
    'until its read fails',
    'Status unavailable',
    /^This session can't continue\. .*can’t tell whether/,
  ],
])('the advice gives a Start fresh refusal %s', (_when, freshReason, advice) => {
  render(
    <SessionChat
      storeKey="batch:refused"
      batchId="batch"
      jobId="job"
      attemptId="attempt"
      state="failed"
      continuation={{ action: 'fresh', needs: [], fresh_refusal: 'agent_settings_required' }}
      freshReason={freshReason}
      send={vi.fn()}
      startFresh={vi.fn()}
    />,
  )
  expect(screen.getByText(advice)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Start a fresh session' })).toBeVisible()
})
