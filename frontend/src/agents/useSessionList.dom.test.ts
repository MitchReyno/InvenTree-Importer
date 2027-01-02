import type { QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AgentSessionFilter } from '@invimport/contracts'
import { createServerQueryClient } from '#/queries/client'
import { S, sessionList, sessionRow } from '#/test/agent-sessions'
import { deferred } from '#/test/deferred'
import { pushLine } from '#/test/pushed-line'
import { serverState } from '#/test/server-state'
import type { SessionListRead } from './session-list'
import { useSessionList } from './useSessionList'

const row = (n: number) =>
  sessionRow({ attempt_id: S.attempt(n), job_id: S.job(n), subject_id: S.lot(n) })

/** A page of these rows, with a cursor when more follow. */
const page = (rows: number[], next_before: string | null = null) =>
  sessionList({ sessions: rows.map(row), next_before })

describe('useSessionList', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => cache.clear())

  const list = (read: SessionListRead, batchId?: string) =>
    renderHook(
      ({ filter }: { filter: AgentSessionFilter }) => useSessionList(read, { filter, batchId }),
      { initialProps: { filter: 'all' as AgentSessionFilter }, wrapper: serverState(cache) },
    )

  it('adds a page each time, reading from where the last one ended', async () => {
    const read = vi
      .fn<SessionListRead>()
      .mockResolvedValueOnce(page([1, 2], 'after-2'))
      .mockResolvedValueOnce(page([3], 'after-3'))
      .mockResolvedValueOnce(page([4]))
    const { result } = list(read, S.batch(1))

    const jobs = () => result.current.rows.map(({ job_id }) => job_id)

    await waitFor(() => expect(result.current.canLoadMore).toBe(true))
    expect(read.mock.calls[0][0]).toMatchObject({ filter: 'all', batch_id: S.batch(1) })
    expect(result.current.loadedMore).toBe(false)

    act(() => result.current.loadMore())
    expect(result.current.loadingMore).toBe(true)
    await waitFor(() => expect(jobs()).toEqual([S.job(1), S.job(2), S.job(3)]))
    act(() => result.current.loadMore())
    await waitFor(() => expect(jobs()).toHaveLength(4))
    expect(read.mock.calls.map(([query]) => query?.before)).toEqual([
      undefined,
      'after-2',
      'after-3',
    ])
    expect([result.current.canLoadMore, result.current.loadedMore]).toEqual([false, true])
    act(() => result.current.loadMore())
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('starts another filter from its newest page, showing the last counts meanwhile', async () => {
    const next = deferred<Awaited<ReturnType<SessionListRead>>>()
    const read = vi
      .fn<SessionListRead>()
      .mockResolvedValueOnce(page([1], 'after-1'))
      .mockResolvedValueOnce(page([2]))
      .mockReturnValueOnce(next.promise)
    const { rerender, result } = list(read)
    await waitFor(() => expect(result.current.canLoadMore).toBe(true))
    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    rerender({ filter: 'working' })

    expect(read.mock.lastCall?.[0]).toMatchObject({ filter: 'working' })
    expect(read.mock.lastCall?.[0]).not.toHaveProperty('before', 'after-1')
    expect(result.current.list).toBeUndefined()
    expect(result.current.previous?.sessions).toHaveLength(1)
    expect(result.current.rows).toEqual([])
    next.resolve(page([5]))
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.loadedMore).toBe(false)
  })

  it('tries an added page that failed again within 15 s with routine polling off, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const read = vi
      .fn<SessionListRead>()
      .mockResolvedValueOnce(page([1], 'after-1'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([2]))
    const { result } = list(read)
    await waitFor(() => expect(result.current.canLoadMore).toBe(true))
    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.moreFailed).toBe(true))

    await act(() => vi.advanceTimersByTimeAsync(15_100))
    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    await act(() => vi.advanceTimersByTimeAsync(31_000))
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('says when an added page could not be read, and reads that one again', async () => {
    const read = vi
      .fn<SessionListRead>()
      .mockResolvedValueOnce(page([1], 'after-1'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([2]))
    const { result } = list(read)
    await waitFor(() => expect(result.current.canLoadMore).toBe(true))
    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.moreFailed).toBe(true))
    expect([result.current.loadingMore, result.current.rows.length]).toEqual([false, 1])
    act(() => result.current.retryMore())

    await waitFor(() => expect(result.current.rows).toHaveLength(2))
    expect(result.current.moreFailed).toBe(false)
    expect(read.mock.calls[2][0]?.before).toBe('after-1')
  })

  it('shows a pushed line on a row of any page, but not on one whose page can’t be read', async () => {
    const live = (n: number) => ({ ...row(n), state: 'running', session_state: 'running' }) as const

    const read = vi
      .fn<SessionListRead>()
      .mockResolvedValueOnce({ ...page([1], 'after-1'), sessions: [live(1)] })
      .mockResolvedValueOnce({ ...page([2]), sessions: [live(2)] })
    const { result } = list(read)
    await waitFor(() => expect(result.current.canLoadMore).toBe(true))
    act(() => result.current.loadMore())
    await waitFor(() => expect(result.current.rows).toHaveLength(2))

    pushLine(cache, S.attempt(1), '3', 'Reading the label')
    pushLine(cache, S.attempt(2), '4', 'Checking the datasheet')

    const lines = () => result.current.rows.map(({ latest_status }) => latest_status?.text)

    expect(lines()).toEqual(['Reading the label', 'Checking the datasheet'])

    read.mockImplementation(async (query) => {
      if (query?.before) {
        throw new Error('offline')
      }
      return { ...page([1], 'after-1'), sessions: [live(1)] }
    })
    await act(() => cache.refetchQueries())
    await waitFor(() => expect(lines()).toEqual(['Reading the label', undefined]))
  })
})
