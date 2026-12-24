import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { CredentialHoldDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { credentialClient, hold, holdId } from '#/test/credential-api'
import { useCredentialCheck } from './useCredentialCheck'

/** Texts of a key's shape; none is a real one. */
const KEY = `sk-ant-api03-${'a'.repeat(95)}`
const OTHER = `sk-ant-api03-${'b'.repeat(95)}`

function setup(inDraft: string | null = null) {
  const client = credentialClient(vi.fn())
  const send = vi.spyOn(client, 'checkCredential')
  const release = vi
    .spyOn(client, 'releaseCredential')
    .mockImplementation(async ({ hold_id }) => ({ hold_id, released: true }))
  const kind = { provider: 'claude', method: 'api_key' } as const
  const hook = renderHook(() => useCredentialCheck({ client, kind, inDraft }))

  const check = (text: string) => act(() => hook.result.current.check(text))

  const releasedHolds = () => release.mock.calls.map(([{ hold_id }]) => hold_id)

  return { ...hook, check, releasedHolds, send }
}

describe('useCredentialCheck', () => {
  it('offers a checked credential, and doesn’t release one it has handed over', async () => {
    const { check, releasedHolds, result, send, unmount } = setup()
    send.mockResolvedValueOnce(hold(1))
    await check(KEY)

    expect(send.mock.calls[0][0]).toMatchObject({ provider: 'claude', key: KEY })
    expect(result.current.state).toEqual({ phase: 'checked', hold: hold(1) })
    expect(result.current.take()).toEqual(hold(1))
    unmount()
    expect(releasedHolds()).toEqual([])
  })

  it('sends nothing that can’t be a key', async () => {
    const { check, result, send } = setup()
    await check('hello')

    expect(result.current.state).toMatchObject({ phase: 'problem', again: false })
    expect(result.current.take()).toBeNull()
    expect(send).not.toHaveBeenCalled()
  })

  it('releases what it holds once the text changes, or the dialog closes', async () => {
    const { check, releasedHolds, result, send, unmount } = setup()
    send.mockResolvedValueOnce(hold(1)).mockResolvedValueOnce(hold(2))
    await check(KEY)
    act(() => result.current.edited())
    expect(result.current.state).toEqual({ phase: 'idle' })
    expect(releasedHolds()).toEqual([holdId(1)])
    await check(OTHER)
    unmount()

    expect(releasedHolds()).toEqual([holdId(1), holdId(2)])
  })

  it('never releases the hold the draft already uses', async () => {
    const { check, releasedHolds, send, unmount } = setup(holdId(1))
    send.mockResolvedValueOnce(hold(1))
    await check(KEY)
    unmount()

    expect(releasedHolds()).toEqual([])
  })

  it('uses the answer still out when the same text is put back', async () => {
    const answer = deferred<CredentialHoldDto>()
    const { result, send } = setup()
    send.mockReturnValueOnce(answer.promise)
    act(() => void result.current.check(KEY))
    act(() => result.current.edited())
    act(() => void result.current.check(KEY))
    expect(result.current.state).toEqual({ phase: 'checking' })
    await act(async () => answer.resolve(hold(1)))

    expect(result.current.state).toMatchObject({ phase: 'checked' })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('releases an answer nobody waits for any more', async () => {
    const answer = deferred<CredentialHoldDto>()
    const { releasedHolds, result, send } = setup()
    send.mockReturnValueOnce(answer.promise)
    act(() => void result.current.check(KEY))
    act(() => result.current.edited())
    await act(async () => answer.resolve(hold(1)))

    await waitFor(() => expect(releasedHolds()).toEqual([holdId(1)]))
    expect(result.current.state).toEqual({ phase: 'idle' })
  })

  it('says nothing of a check that failed after the text changed', async () => {
    const answer = deferred<CredentialHoldDto>()
    const { result, send } = setup()
    send.mockReturnValueOnce(answer.promise)
    act(() => void result.current.check(KEY))
    act(() => result.current.edited())
    await act(async () => answer.reject(new TypeError('Failed to fetch')))

    expect(result.current.state).toEqual({ phase: 'idle' })
  })

  it('checks again as the same request only when the first may have held it', async () => {
    const { check, result, send } = setup()
    send
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new IntakeRequestError(422, 'credential_refused'))
      .mockResolvedValueOnce(hold(1))
    await check(KEY)
    expect(result.current.state).toMatchObject({ phase: 'problem', again: true })
    await check(KEY)
    await check(KEY)
    const [first, second, third] = send.mock.calls.map(([request]) => request.idempotency_key)

    expect(second).toBe(first)
    expect(third).not.toBe(first)
  })
})
