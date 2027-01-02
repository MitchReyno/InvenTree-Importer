import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { REPLACED_READ_WAIT_MS } from '#/queries/replaced-reads'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { H } from '#/test/session-history'
import type { ProcessingClient } from './types'
import { useBatchActivity } from './useBatchActivity'

const cache = createServerQueryClient()
afterEach(() => {
  vi.useRealTimers()
  cache.clear()
})

it('useBatchActivity reads under the batch’s Processing key, so its hints refresh it too', async () => {
  const read = vi
    .fn<NonNullable<ProcessingClient['batchActivity']>>()
    .mockRejectedValue(new Error('offline'))
  const wrapper = serverState(cache)
  const { result } = renderHook(() => useBatchActivity(read, 'b'), { wrapper })
  await waitFor(() => expect(result.current.query.isError).toBe(true))

  expect(read.mock.calls).toEqual([['b']])
  await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'processing', 'b') })
  expect(read).toHaveBeenCalledTimes(2)
  const off = renderHook(() => useBatchActivity(undefined, 'c'), { wrapper })
  expect(off.result.current.query.fetchStatus).toBe('idle')
})

it('useBatchActivity fails once the read a hint asked for runs out of time', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const read = vi
    .fn<NonNullable<ProcessingClient['batchActivity']>>()
    .mockResolvedValueOnce({ entries: [], stream_cursor: { stream_id: H.stream, sequence: '1' } })
    .mockReturnValue(new Promise(() => {}))
  const { result } = renderHook(() => useBatchActivity(read, 'd'), { wrapper: serverState(cache) })
  await waitFor(() => expect(result.current.current).toBe(true))

  act(() => {
    freshReads(cache).noteHint()
    void cache.invalidateQueries()
  })
  expect(result.current).toMatchObject({ current: false, failed: false })
  await act(() => vi.advanceTimersByTimeAsync(REPLACED_READ_WAIT_MS))
  expect(result.current.failed).toBe(true)
})
