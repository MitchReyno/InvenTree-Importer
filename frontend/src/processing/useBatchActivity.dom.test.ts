import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import type { ProcessingClient } from './types'
import { useBatchActivity } from './useBatchActivity'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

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
