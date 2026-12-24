import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { useCachedBatchReads } from './useCachedBatchReads'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useCachedBatchReads gives the counts of the revision the batch is at, and reads nothing', async () => {
  const key = (...parts: string[]) => serverQueryKey(fixtureScope, ...parts)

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
