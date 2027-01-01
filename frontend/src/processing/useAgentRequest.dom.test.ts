import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import type { AgentRequest } from './agent-requests'
import { clearPending, editPending, pendingMessage } from './pending-messages'
import { useAgentRequest } from './useAgentRequest'

type Send = (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>

const recipient = { jobId: 'job', attemptId: 'attempt' }

afterEach(() => act(() => clearPending('')))

it('keeps that a message was queued for the next form to say', async () => {
  const { result } = renderHook(() => useAgentRequest('a', async () => 'receipt'))
  await act(async () => expect(await result.current.submit(recipient, 'Count them')).toBe(true))
  expect(pendingMessage('a')).toEqual({ text: '', request: null, queued: 'Count them' })
})

it('repeats an unconfirmed request exactly, even from a page opened later', async () => {
  const send = vi.fn<Send>().mockRejectedValueOnce(new Error('lost')).mockResolvedValue('receipt')
  const first = renderHook(() => useAgentRequest('a', send))
  const source = { recordKey: 'part:1', captureRevision: '8' }
  await act(async () => {
    await first.result.current.submit(recipient, 'Count them', source)
  })
  first.unmount()

  const second = renderHook(() => useAgentRequest('a', send))
  expect(second.result.current.unconfirmed).toBe(true)
  // Nothing new goes out while that one is unresolved.
  await act(async () =>
    expect(await second.result.current.submit(recipient, 'Another')).toBe(false),
  )
  await act(async () => expect(await second.result.current.retry(true)).toBe(true))
  const request = { ...recipient, text: 'Count them', key: expect.any(String), source }
  expect(send.mock.calls).toEqual([
    [request, false],
    [{ ...request, key: send.mock.calls[0][0].key }, true],
  ])
})

it('keeps the text of a refused message as an unsent one', async () => {
  const send = vi.fn<Send>().mockRejectedValue(new IntakeRequestError(409, 'session_not_reading'))
  const { result } = renderHook(() => useAgentRequest('a', send))
  await act(async () => {
    await result.current.submit(recipient, 'Count them')
  })
  expect(result.current.held).toBeNull()
  expect(result.current.problem).toMatch(/wasn’t sent/)
  expect(pendingMessage('a')).toEqual({
    text: 'Count them',
    request: null,
    problem: result.current.problem,
  })
})

it('leaves what was typed after a discard alone when the discarded send settles', async () => {
  const reply = deferred<unknown>()
  const { result } = renderHook(() => useAgentRequest('a', () => reply.promise))
  let sent!: Promise<boolean>
  act(() => {
    sent = result.current.submit(recipient, 'Count them')
  })
  act(() => {
    result.current.discard()
    editPending('a', 'Something else')
  })
  await act(async () => {
    reply.resolve('receipt')
    expect(await sent).toBe(false)
  })
  expect(pendingMessage('a').text).toBe('Something else')
})
