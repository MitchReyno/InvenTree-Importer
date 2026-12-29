import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { executedTuples, fullCorpus, seedsFrom } from '@invimport/test-kit'
import { IntakeRequestError } from '@invimport/contracts/client'
import { HistoryChanged, WritesBlocked } from '#/lifecycle/write-gate'
import { deferred } from '#/test/deferred'
import { useRetainedCommand } from './useRetainedCommand'

describe('useRetainedCommand', () => {
  it('retains an unconfirmed intent on dispatched HistoryChanged without retrying until discard', async () => {
    const send = vi
      .fn<(input: string, key: string) => Promise<string>>()
      .mockRejectedValueOnce(new HistoryChanged(200, true))

    const { result } = renderHook(() => useRetainedCommand(send))

    let response: string | null = 'unset'
    await act(async () => {
      response = await result.current.submit('redo default')
    })

    expect(response).toBeNull()
    expect(result.current.hasPendingIntent()).toBe(true)
    expect(result.current.pending).toBe(true)
    expect(result.current.boundary).toBe(true)
    expect(result.current.failure).toEqual({ kind: 'boundary', code: 'history_changed' })

    await act(async () => {
      expect(await result.current.retry()).toBeNull()
      expect(await result.current.submit('second try')).toBeNull()
    })
    expect(send).toHaveBeenCalledTimes(1)

    act(() => {
      result.current.discard()
    })

    expect(result.current.hasPendingIntent()).toBe(false)
    expect(result.current.pending).toBe(false)
    expect(result.current.boundary).toBe(false)
    expect(result.current.failure).toBeNull()
  })

  it.each([
    [401, 'sign_in_required'],
    [403, 'access_unverified'],
    [403, 'access_denied'],
    [503, 'setup_required'],
  ])(
    'an unconfirmed attempt keeps its key when its retry is refused with %i %s',
    async (status, code) => {
      const send = vi
        .fn<(input: string, key: string) => Promise<string>>()
        .mockRejectedValueOnce(new TypeError('network_failed'))
        .mockRejectedValueOnce(new IntakeRequestError(status, code))
        .mockResolvedValueOnce('started')
      const { result } = renderHook(() => useRetainedCommand(send))
      await act(async () => void (await result.current.submit('start')))
      await act(async () => void (await result.current.retry()))
      expect(result.current.pending).toBe(true)
      await act(async () => expect(await result.current.retry()).toBe('started'))
      expect(new Set(send.mock.calls.map(([, key]) => key)).size).toBe(1)
    },
  )

  it('an unconfirmed attempt stays unconfirmed when its retry is refused before the server looked for it', async () => {
    const send = vi
      .fn<(input: string, key: string) => Promise<string>>()
      .mockRejectedValueOnce(new TypeError('network_failed'))
      .mockRejectedValueOnce(new IntakeRequestError(400, 'invalid_request'))
      .mockResolvedValueOnce('started')
    const { result } = renderHook(() => useRetainedCommand(send))
    await act(async () => void (await result.current.submit('start')))
    await act(async () => void (await result.current.retry()))
    expect(result.current.pending).toBe(true)
    expect(result.current.message).toMatch(/The outcome is not confirmed/)
    await act(async () => expect(await result.current.retry()).toBe('started'))
    expect(new Set(send.mock.calls.map(([, key]) => key)).size).toBe(1)
  })

  it('an unconfirmed attempt is over once its retry is definitely refused', async () => {
    const send = vi
      .fn<(input: string, key: string) => Promise<string>>()
      .mockRejectedValueOnce(new TypeError('network_failed'))
      .mockRejectedValueOnce(new IntakeRequestError(409, 'batch_archived'))
      .mockResolvedValueOnce('started')
    const { result } = renderHook(() => useRetainedCommand(send))
    await act(async () => void (await result.current.submit('start')))
    await act(async () => void (await result.current.retry()))
    expect(result.current.pending).toBe(false)
    await act(async () => expect(await result.current.submit('again')).toBe('started'))
    const [, refused, next] = send.mock.calls
    expect(next[0]).toBe('again')
    expect(next[1]).not.toBe(refused[1])
  })

  it('a first attempt refused for access is over, as nothing was recorded', async () => {
    const send = vi.fn().mockRejectedValueOnce(new IntakeRequestError(401, 'sign_in_required'))
    const { result } = renderHook(() => useRetainedCommand(send))
    await act(async () => void (await result.current.submit('start')))
    expect(result.current.pending).toBe(false)
    expect(result.current.message).toMatch(/session has ended/)
  })

  it('clears a first-attempt pre-dispatch refusal, while preserving an earlier dispatched intent on blocked retry', async () => {
    const send = vi
      .fn<(input: string, key: string) => Promise<string>>()
      .mockRejectedValueOnce(new WritesBlocked('update_required'))
      .mockRejectedValueOnce(new TypeError('network_failed'))
      .mockRejectedValueOnce(new WritesBlocked('update_required'))

    const { result } = renderHook(() => useRetainedCommand(send))

    await act(async () => {
      await result.current.submit('never dispatched')
    })
    expect(result.current.hasPendingIntent()).toBe(false)
    expect(result.current.boundary).toBe(false)
    expect(result.current.failure).toEqual({ kind: 'rejected', code: 'update_required' })

    await act(async () => {
      await result.current.submit('dispatched earlier')
    })
    expect(result.current.hasPendingIntent()).toBe(true)
    expect(result.current.boundary).toBe(false)
    expect(result.current.failure).toEqual({ kind: 'uncertain', code: null })

    await act(async () => {
      await result.current.retry()
    })
    expect(result.current.hasPendingIntent()).toBe(true)
    expect(result.current.pending).toBe(true)
    expect(result.current.boundary).toBe(true)
    expect(result.current.failure).toEqual({ kind: 'boundary', code: 'update_required' })
    expect(send.mock.calls[2]).toEqual(send.mock.calls[1])

    await act(async () => {
      expect(await result.current.retry()).toBeNull()
    })
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('preserves pending intents, key reuse, and non-retryable boundary lock across seeded event sequences', async () => {
    const seeds = seedsFrom(
      'frontend/retained-command',
      [
        0x13579bdf, 0x2468ace0, 0x31415926, 0x27182818, 0x9e3779b9, 0xfeedface, 0xdeadbeef,
        0xcafebabe,
        // These two retry into a refusal from before the lookup, which the others never reach.
        0x8a8042be, 0xd891921a,
      ],
    )
    const executed = executedTuples('frontend/retained-command', 'default')
    let sawDispatchedBoundary = false
    let sawBlockedRetry = false
    let sawPreDispatchFirstReject = false
    let sawUncertainRetrySuccess = false
    let sawDiscard = false
    let sawRefusedBeforeLookup = false
    try {
      for (const seed of seeds) {
        executed.add(seed, 48)
        let rng = seed

        const nextInt = (max: number) => {
          rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
          return (rng >>> 16) % max
        }

        let gateBlocked: null | 'history_changed' | 'update_required' | 'no_database' = null
        interface Inflight {
          input: string
          key: string
          reply: ReturnType<typeof deferred<string>>
        }
        let inflight: Inflight | null = null

        const takeInflight = (): Inflight | null => {
          const next = inflight
          inflight = null
          return next
        }

        let expectedPending = false
        let expectedBoundary = false
        let expectedKey: string | null = null
        let expectedInput: string | null = null
        let sendCount = 0

        const send = vi.fn(async (input: string, key: string) => {
          sendCount += 1
          if (gateBlocked === 'history_changed') {
            throw new HistoryChanged(null, false)
          }
          if (gateBlocked !== null) {
            throw new WritesBlocked(gateBlocked)
          }
          const reply = deferred<string>()
          inflight = { input, key, reply }
          return reply.promise
        })

        const { result } = renderHook(() => useRetainedCommand(send))

        for (let step = 0; step < 48; step++) {
          const current = takeInflight()
          if (current) {
            const outcome = nextInt(5)
            await act(async () => {
              if (outcome === 0) {
                if (expectedKey !== null) {
                  sawUncertainRetrySuccess = true
                }
                expectedPending = false
                expectedBoundary = false
                expectedKey = null
                expectedInput = null
                current.reply.resolve('ok')
              } else if (outcome === 1) {
                expectedPending = true
                expectedKey = current.key
                expectedInput = current.input
                current.reply.reject(new TypeError('network_lost'))
              } else if (outcome === 2) {
                expectedPending = false
                expectedBoundary = false
                expectedKey = null
                expectedInput = null
                current.reply.reject(
                  new IntakeRequestError(412, 'revision_conflict', 'Revision conflict'),
                )
              } else if (outcome === 3 && expectedPending) {
                // Refused before the server looked for the earlier send, which stays unknown.
                sawRefusedBeforeLookup = true
                current.reply.reject(new IntakeRequestError(400, 'invalid_request'))
              } else if (outcome === 3) {
                expectedPending = false
                expectedBoundary = false
                expectedKey = null
                expectedInput = null
                current.reply.reject(new IntakeRequestError(409, 'batch_archived', 'Archived'))
              } else {
                expectedPending = true
                expectedBoundary = true
                expectedKey = current.key
                expectedInput = current.input
                sawDispatchedBoundary = true
                current.reply.reject(new HistoryChanged(200, true))
              }
            })
          } else {
            const choices = [
              'submit',
              'retry',
              'discard',
              'latch_history',
              'latch_update',
              'clear_gate',
            ]
            const action = choices[nextInt(choices.length)]

            if (action === 'submit' || action === 'retry') {
              const payload = `payload-${step}`
              const beforeCalls = sendCount
              const wasPending = expectedPending
              const wasBoundary = expectedBoundary

              let callPromise: Promise<string | null>
              act(() => {
                callPromise =
                  action === 'submit' ? result.current.submit(payload) : result.current.retry()
              })

              if (wasBoundary || (action === 'retry' && !wasPending)) {
                await act(async () => {
                  expect(await callPromise!).toBeNull()
                })
                expect(sendCount).toBe(beforeCalls)
              } else {
                await vi.waitFor(() => expect(sendCount).toBe(beforeCalls + 1))
                const [sentInput, sentKey] = send.mock.calls.at(-1)!
                if (wasPending) {
                  expect(sentInput).toBe(expectedInput)
                  expect(sentKey).toBe(expectedKey)
                } else {
                  expectedInput = sentInput
                  expectedKey = sentKey
                }
                if (gateBlocked !== null) {
                  await act(async () => {
                    await callPromise!
                  })
                  if (wasPending) {
                    sawBlockedRetry = true
                    expectedPending = true
                    if (gateBlocked === 'history_changed' || gateBlocked === 'update_required') {
                      expectedBoundary = true
                    }
                  } else {
                    sawPreDispatchFirstReject = true
                    expectedPending = false
                    expectedBoundary = false
                    expectedKey = null
                    expectedInput = null
                  }
                }
              }
            } else if (action === 'discard') {
              if (expectedPending) {
                sawDiscard = true
              }
              act(() => {
                result.current.discard()
              })
              expectedPending = false
              expectedBoundary = false
              expectedKey = null
              expectedInput = null
            } else if (action === 'latch_history') {
              gateBlocked = 'history_changed'
            } else if (action === 'latch_update') {
              gateBlocked = 'update_required'
            } else {
              gateBlocked = null
            }
          }

          if (!inflight) {
            expect(result.current.hasPendingIntent()).toBe(expectedPending)
            expect(result.current.pending).toBe(expectedPending)
            expect(result.current.boundary).toBe(expectedBoundary)
          }
        }
      }
    } finally {
      executed.report()
    }
    // The quick profile runs too few seeds to reach every case.
    if (!fullCorpus()) {
      return
    }
    expect({
      sawDispatchedBoundary,
      sawBlockedRetry,
      sawPreDispatchFirstReject,
      sawUncertainRetrySuccess,
      sawDiscard,
      sawRefusedBeforeLookup,
    }).toEqual({
      sawDispatchedBoundary: true,
      sawBlockedRetry: true,
      sawPreDispatchFirstReject: true,
      sawUncertainRetrySuccess: true,
      sawDiscard: true,
      sawRefusedBeforeLookup: true,
    })
  })
})
