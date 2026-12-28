import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexHoldStatusDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { credentialClient, DEVICE_URL, hold, holdId, loginId } from '#/test/credential-api'
import {
  BUSY_RETRIES,
  BUSY_RETRY_MS,
  forgetStartOut,
  POLL_MS,
  useChatGPTSignIn,
} from './useChatGPTSignIn'

const started = (n = 1, verification_url = DEVICE_URL) =>
  ({ state: 'pending', login_id: loginId(n), verification_url }) as const

const pending: CodexHoldStatusDto = { ...started(), user_code: 'ABCD-1234' }
const held = {
  state: 'held',
  hold: hold(1, { provider: 'codex', authentication: 'subscription' }),
} satisfies CodexHoldStatusDto

describe('useChatGPTSignIn', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    forgetStartOut()
    vi.useRealTimers()
  })

  function setup() {
    const client = credentialClient(vi.fn())
    const command = vi.spyOn(client, 'codexHoldCommand').mockResolvedValue(started())
    const poll = vi.spyOn(client, 'codexHoldStatus').mockResolvedValue(pending)
    const release = vi
      .spyOn(client, 'releaseCredential')
      .mockImplementation(async ({ hold_id }) => ({ hold_id, released: true }))

    const open = () => renderHook(() => useChatGPTSignIn({ client, inDraft: null }))

    const actions = () => command.mock.calls.map(([{ action }]) => action)

    const releasedHolds = () => release.mock.calls.map(([{ hold_id }]) => hold_id)

    return { actions, command, open, poll, releasedHolds }
  }

  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  /** Lets a start answer, then the first poll, which its answer schedules. */
  const settle = async () => {
    await pass(0)
    await pass(0)
  }

  it('starts as it opens, shows the code, and offers the sign-in ChatGPT confirms', async () => {
    const { actions, open, poll, releasedHolds } = setup()
    const { result, unmount } = open()
    expect(result.current.state).toEqual({ phase: 'starting' })
    await settle()

    expect(result.current.state).toMatchObject({ phase: 'pending', userCode: 'ABCD-1234' })
    poll.mockResolvedValueOnce(held)
    await pass(POLL_MS - 1)
    expect(poll).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(result.current.state).toEqual({ phase: 'held', hold: held.hold })
    expect(result.current.take()).toEqual(held.hold)
    unmount()
    expect(actions()).toEqual(['start'])
    expect(releasedHolds()).toEqual([])
  })

  it('cancels a pending login, and releases one it holds, as it closes', async () => {
    const waiting = setup()
    const first = waiting.open()
    await settle()
    first.unmount()
    expect(waiting.actions()).toEqual(['start', 'cancel'])

    const confirmed = setup()
    confirmed.poll.mockResolvedValue(held)
    const second = confirmed.open()
    await settle()
    second.unmount()
    expect(confirmed.actions()).toEqual(['start'])
    expect(confirmed.releasedHolds()).toEqual([holdId(1)])
  })

  it('stops at a sign-in page that isn’t ChatGPT’s', async () => {
    const { actions, command, open, poll } = setup()
    command.mockResolvedValueOnce(started(1, 'https://example.test/device'))
    const { result } = open()
    await settle()

    expect(result.current.state).toMatchObject({
      phase: 'ended',
      text: expect.stringContaining('unexpected sign-in page'),
    })
    expect(actions()).toEqual(['start', 'cancel'])
    expect(poll).not.toHaveBeenCalled()
  })

  it('waits its turn while the agent VM is busy, up to a limit', async () => {
    const { actions, command, open } = setup()
    const busy = new IntakeRequestError(409, 'credential_busy')
    command.mockRejectedValueOnce(busy)
    const { result, unmount } = open()
    await settle()
    expect(result.current.state).toEqual({ phase: 'starting' })
    await pass(BUSY_RETRY_MS)
    expect(result.current.state).toMatchObject({ phase: 'pending' })
    unmount()

    const other = setup()
    other.command.mockRejectedValue(busy)
    const second = other.open()
    await pass(BUSY_RETRY_MS * BUSY_RETRIES)
    expect(second.result.current.state).toMatchObject({
      phase: 'ended',
      text: expect.stringContaining('busy'),
    })
    expect(other.actions()).toHaveLength(BUSY_RETRIES + 1)
    expect(actions()).toEqual(['start', 'start', 'cancel'])
  })

  it('stops polling when one goes unanswered, until asked to check again', async () => {
    const { open, poll } = setup()
    const { result } = open()
    await settle()
    poll.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await pass(POLL_MS)

    expect(result.current.state).toMatchObject({
      phase: 'pending',
      userCode: 'ABCD-1234',
      polling: false,
      problem: 'The agent VM didn’t answer. Try again.',
    })
    await pass(POLL_MS * 3)
    expect(poll).toHaveBeenCalledTimes(2)
    act(() => result.current.checkAgain())
    await pass(POLL_MS)
    expect(poll).toHaveBeenCalledTimes(3)
    expect(result.current.state).toMatchObject({ polling: true })
  })

  it.each([
    [new WritesBlocked('no_database'), /running without its database/],
    [new HistoryChanged(200), /database was restored during the sign-in/],
    [new TypeError('Failed to fetch'), /didn’t answer/],
    [new IntakeRequestError(409, 'credential_hold_limit'), /^Too many sign-ins/],
    [new IntakeRequestError(409, 'codex_sign_in_expired'), /earlier sign-in had expired/],
    [new IntakeRequestError(503, 'credential_vm_unreachable'), /^Couldn’t reach the agent VM/],
  ])('says why it could not start: %s', async (error, words) => {
    const { command, open } = setup()
    command.mockRejectedValueOnce(error)
    const { result } = open()
    await settle()

    expect(result.current.state).toEqual({ phase: 'ended', text: expect.stringMatching(words) })
  })

  it('releases a sign-in confirmed after it was stopped, and one replaced by a new start', async () => {
    const answer = deferred<CodexHoldStatusDto>()
    const { open, poll, releasedHolds } = setup()
    const second = { ...held, hold: { ...held.hold, hold_id: holdId(2) } }
    poll.mockReturnValueOnce(answer.promise).mockResolvedValue(second)
    const { result } = open()
    await settle()
    act(() => result.current.cancel())
    await act(async () => answer.resolve(held))
    expect(releasedHolds()).toEqual([holdId(1)])
    expect(result.current.state).toMatchObject({ phase: 'ended' })

    act(() => void result.current.start())
    await settle()
    expect(result.current.state).toMatchObject({ phase: 'held' })
    act(() => void result.current.start())
    expect(releasedHolds()).toEqual([holdId(1), holdId(2)])
  })

  it('ends when declined or stopped, and can start again', async () => {
    const { actions, open, poll } = setup()
    poll.mockResolvedValueOnce({ state: 'denied' })
    const { result } = open()
    await settle()
    expect(result.current.state).toMatchObject({
      phase: 'ended',
      text: expect.stringContaining('declined'),
    })
    act(() => void result.current.start())
    await settle()
    expect(result.current.state).toMatchObject({ phase: 'pending' })
    act(() => result.current.cancel())

    expect(result.current.state).toMatchObject({ phase: 'ended' })
    expect(actions()).toEqual(['start', 'start', 'cancel'])
    act(() => result.current.cancel())
    expect(actions()).toHaveLength(3)
  })
})
