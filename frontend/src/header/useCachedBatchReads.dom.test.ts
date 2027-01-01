import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import type { QueryFamily } from '#/queries/live-relevance'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { useCachedBatchReads, useKnownBatchTitle } from './useCachedBatchReads'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useCachedBatchReads gives the counts of the revision the batch is at, and reads nothing', async () => {
  const key = (family: QueryFamily, ...parts: string[]) =>
    serverQueryKey(fixtureScope, family, ...parts)

  const { result } = renderHook(() => useCachedBatchReads('b'), { wrapper: serverState(cache) })
  const none = renderHook(() => useCachedBatchReads(undefined), { wrapper: serverState(cache) })

  expect(result.current).toEqual({ title: undefined, revision: undefined, attention: undefined })
  const counts = [{ revision: '1' }, { revision: '2' }]
  act(() => {
    cache.setQueryData(key('attention', 'b', '1'), counts[0])
    cache.setQueryData(key('attention', 'b', '2'), counts[1])
    cache.setQueryData(key('capture', 'b'), { title: 'Drawer 3', revision: '2' })
  })
  await waitFor(() =>
    expect(result.current).toEqual({ title: 'Drawer 3', revision: '2', attention: counts[1] }),
  )
  expect(none.result.current.title).toBeUndefined()
  expect(cache.isFetching()).toBe(0)
})

it('useKnownBatchTitle keeps the title once a refresh invalidates it with the batch closed', async () => {
  const key = serverQueryKey(fixtureScope, 'capture', 'b')
  cache.setQueryData(key, { title: 'Bench bag', revision: '1' })
  const wrapper = serverState(cache)
  const known = renderHook(() => useKnownBatchTitle('b'), { wrapper })
  const current = renderHook(() => useCachedBatchReads('b'), { wrapper })
  expect(known.result.current).toBe('Bench bag')

  await act(() => cache.invalidateQueries({ queryKey: key }))

  await waitFor(() => expect(current.result.current.title).toBeUndefined())
  expect(known.result.current).toBe('Bench bag')
  expect(renderHook(() => useKnownBatchTitle('other'), { wrapper }).result.current).toBeUndefined()
})
