import { describe, expect, it, vi } from 'vitest'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked, type WriteGate } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { attemptSend, forgetNotFound, keyFor, recipientOf, sendRequest } from './agent-requests'

const request = { jobId: 'job', attemptId: 'attempt', text: 'Count them', key: 'key' }

describe('recipientOf', () => {
  it('names the job’s session while it takes messages', () => {
    const job = { id: 'job', attempt_id: 'attempt', session_state: 'running' as const }
    expect(recipientOf(job)).toEqual({ jobId: 'job', attemptId: 'attempt' })
    expect(recipientOf({ ...job, session_state: 'cancelled' })).toBeUndefined()
    expect(recipientOf({ ...job, session_state: 'cancelling' })).toBeUndefined()
    expect(recipientOf({ ...job, session_state: undefined })).toBeUndefined()
    expect(recipientOf({ ...job, attempt_id: undefined })).toBeUndefined()
    expect(recipientOf(undefined)).toBeUndefined()
  })
})

describe('sendRequest', () => {
  it('sends the same message however often, adding only what it asks', async () => {
    const chat = vi.fn(async () => ({ item_id: 'item', seq: '1' }))
    const source = { recordKey: 'part:1', captureRevision: '8' }
    await sendRequest(chat, 'batch', request, false)
    await sendRequest(chat, 'batch', { ...request, source }, true)
    const input = { idempotency_key: 'key', text: 'Count them', attempt_id: 'attempt' }
    expect(chat.mock.calls).toEqual([
      ['batch', 'job', input, 'key', {}],
      [
        'batch',
        'job',
        input,
        'key',
        { receipt_only: 'true', record_key: 'part:1', capture_revision: '8' },
      ],
    ])
  })

  it('keeps the key of a message a lookup didn’t find, until it is taken', async () => {
    const chat = vi
      .fn()
      .mockRejectedValueOnce(new IntakeRequestError(409, 'message_not_committed'))
      .mockResolvedValue({ item_id: 'item', seq: '1' })

    const message = { jobId: 'job', attemptId: 'attempt', text: 'Overtaken' }
    const first = { ...message, key: keyFor(message) }
    await expect(sendRequest(chat, 'batch', first, true)).rejects.toThrow()
    expect(keyFor({ ...message, attemptId: 'later' })).not.toBe(first.key)
    const again = { ...message, key: keyFor(message) }
    expect(again.key).toBe(first.key)
    // Another form sends the same words first; this request still repeats its own key.
    await sendRequest(chat, 'batch', again, false)
    await sendRequest(chat, 'batch', again, false)
    expect(new Set(chat.mock.calls.map((call) => call[3]))).toEqual(new Set([first.key]))
    expect(keyFor(message)).not.toBe(first.key)
  })

  it('forgets those keys once the database is restored, even from a lookup still out', async () => {
    const miss = new IntakeRequestError(409, 'message_not_committed')
    const message = { jobId: 'job', attemptId: 'attempt', text: 'Before the restore' }
    await expect(
      sendRequest(vi.fn().mockRejectedValue(miss), 'batch', { ...message, key: 'old' }, true),
    ).rejects.toThrow()
    expect(keyFor(message)).toBe('old')
    const late = deferred<never>()
    const lookup = sendRequest(() => late.promise, 'batch', { ...message, key: 'late' }, true)
    forgetNotFound()
    expect(keyFor(message)).not.toBe('old')
    late.reject(miss)
    await expect(lookup).rejects.toThrow()
    expect(keyFor(message)).not.toBe('late')
  })
})

describe('attemptSend', () => {
  const first = { sentBefore: false, gate: undefined }
  const retry = { sentBefore: true, gate: undefined }

  const fails = (error: unknown) => () => Promise.reject(error)

  it.each([
    'session_not_reading',
    'batch_archived',
    'message_not_committed',
    'ask_source_changed',
    'sign_in_required',
  ])('takes %s as proof a first send queued nothing', async (code) => {
    const sent = await attemptSend(fails(new IntakeRequestError(409, code)), first)
    expect(sent).toEqual({ outcome: 'refused', problem: expect.any(String) })
  })

  it('takes a lost answer or a server failure as unconfirmed', async () => {
    for (const error of [new TypeError('reset'), new IntakeRequestError(503, 'unavailable')]) {
      expect(await attemptSend(fails(error), first)).toEqual({ outcome: 'unconfirmed' })
    }
  })

  it('keeps a retry unconfirmed when the refusal came before the server looked for it', async () => {
    const signedOut = await attemptSend(
      fails(new IntakeRequestError(401, 'sign_in_required')),
      retry,
    )
    expect(signedOut).toEqual({ outcome: 'unconfirmed', problem: expect.any(String) })
    const blocked = await attemptSend(fails(new WritesBlocked('update_required')), retry)
    expect(blocked.outcome).toBe('unconfirmed')
    const ended = await attemptSend(
      fails(new IntakeRequestError(409, 'message_not_committed')),
      retry,
    )
    expect(ended.outcome).toBe('refused')
  })

  it('confirms nothing from an answer that belongs to another database history', async () => {
    let generation = 1
    const gate = { generation: () => generation, blocked: () => null } as unknown as WriteGate
    const sent = await attemptSend(
      async () => {
        generation = 2
        return 'receipt'
      },
      { sentBefore: false, gate },
    )
    expect(sent).toEqual({ outcome: 'unconfirmed' })
    const changed = await attemptSend(fails(new HistoryChanged(200)), first)
    expect(changed.outcome).toBe('unconfirmed')
  })
})
