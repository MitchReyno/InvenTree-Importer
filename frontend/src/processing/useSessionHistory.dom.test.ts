import type { QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { serverState } from '#/test/server-state'
import { chat, H, history } from '#/test/session-history'
import { createServerQueryClient } from '#/queries/client'
import type { ProcessingClient } from './types'
import { readNewestHistory, useNewestHistory, useSessionPageHistory } from './useSessionHistory'

type Read = NonNullable<ProcessingClient['history']>
const [one, two, three] = [chat(1, 10, 'One'), chat(2, 20, 'Two'), chat(3, 30, 'Three')]

describe('a session’s history', () => {
  let cache: QueryClient
  beforeEach(() => {
    cache = createServerQueryClient()
  })
  afterEach(() => cache.clear())

  it('is read for one session or all, each read placed after the last', async () => {
    const read = vi.fn<Read>().mockResolvedValue(history([one]))
    const first = await readNewestHistory(read, H.batch, H.job)
    const second = await readNewestHistory(read, H.batch, H.job, H.attempt)

    expect(read.mock.calls).toEqual([
      [H.batch, H.job],
      [H.batch, H.job, undefined, H.attempt],
    ])
    expect(second.readOrder).toBeGreaterThan(first.readOrder)
  })

  it('shows only the newest page in the drawer', async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(history([one]))
      .mockResolvedValueOnce(history([three]))
    const { result } = renderHook(() => useNewestHistory(read, H.batch, H.job), {
      wrapper: serverState(cache),
    })
    await waitFor(() => expect(result.current.data?.entries).toHaveLength(1))
    await act(async () => void (await result.current.refetch()))

    await waitFor(() =>
      expect(result.current.data?.entries.map(({ id }) => id)).toEqual([three.id]),
    )
  })

  it('keeps the pages a session page has loaded as newer ones arrive', async () => {
    const older = deferred<Awaited<ReturnType<Read>>>()
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(history([two], { before: 'cursor' }))
      .mockReturnValueOnce(older.promise)
      .mockResolvedValueOnce(history([three, two], { before: 'cursor' }))
    const { result } = renderHook(() => useSessionPageHistory(read, H.batch, H.job, H.attempt), {
      wrapper: serverState(cache),
    })

    const ids = () => result.current.query.data?.entries.map(({ id }) => id)

    await waitFor(() => expect(ids()).toEqual([two.id]))

    let loading: Promise<void> | undefined
    act(() => {
      loading = result.current.loadOlder()
    })
    expect(result.current.older).toBe('loading')
    await act(() => result.current.loadOlder())
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenLastCalledWith(H.batch, H.job, 'cursor', H.attempt)
    older.resolve(history([one]))
    await act(async () => loading)
    expect([ids(), result.current.older]).toEqual([[two.id, one.id], 'idle'])

    await act(async () => void (await result.current.query.refetch()))
    await waitFor(() => expect(ids()).toEqual([three.id, two.id, one.id]))
    // The last page has been read, so there is nothing older to ask for.
    await act(() => result.current.loadOlder())
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('says when an older page could not be read, and tries it again', async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce(history([two], { before: 'cursor' }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(history([one]))
    const { result } = renderHook(() => useSessionPageHistory(read, H.batch, H.job), {
      wrapper: serverState(cache),
    })
    await waitFor(() => expect(result.current.query.data).toBeDefined())
    await act(() => result.current.loadOlder())
    expect(result.current.older).toBe('failed')
    await act(() => result.current.loadOlder())

    expect(result.current.older).toBe('idle')
    expect(read).toHaveBeenLastCalledWith(H.batch, H.job, 'cursor')
    expect(result.current.query.data?.entries).toHaveLength(2)
  })
})
