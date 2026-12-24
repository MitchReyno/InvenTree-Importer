import { useQuery } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { useDebugReads } from './useDebugReads'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useDebugReads lists the reads on screen by name, without the scope', async () => {
  cache.setQueryData(['unmounted'], 'read')
  const { result } = renderHook(
    () => {
      useQuery({ queryKey: serverQueryKey(fixtureScope, 'records', 'b'), queryFn: async () => 1 })
      useQuery({ queryKey: ['local'], queryFn: () => Promise.reject(new Error('offline')) })

      return useDebugReads()
    },
    { wrapper: serverState(cache) },
  )

  await waitFor(() => expect(result.current.every((read) => !read.fetching)).toBe(true))
  await waitFor(() =>
    expect(result.current).toEqual([
      { name: 'local', status: 'error', fetching: false, paused: false, dataUpdatedAt: null },
      {
        name: 'records/b',
        status: 'success',
        fetching: false,
        paused: false,
        dataUpdatedAt: expect.any(Number),
      },
    ]),
  )
  const before = result.current
  cache.setQueryData(['unmounted'], 'read again')
  expect(result.current).toBe(before)
})
