import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BatchAttentionDto } from '@invimport/contracts'
import { createServerQueryClient } from '#/queries/client'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { serverState } from '#/test/server-state'
import { useBatchAttention } from './useBatchAttention'

const cache = createServerQueryClient()
afterEach(() => cache.clear())

it('useBatchAttention reads each revision’s counts, showing the last until they land', async () => {
  // Only which read it was matters here.
  const counts = (revision: string) => ({ revision }) as BatchAttentionDto

  const read = vi
    .fn<(batchId: string) => Promise<BatchAttentionDto>>()
    .mockResolvedValueOnce(counts('1'))
    .mockResolvedValueOnce(counts('2'))
  const { rerender, result } = renderHook(({ at }) => useBatchAttention({ read }, 'b', at), {
    initialProps: { at: '1' },
    wrapper: serverState(cache),
  })
  await waitFor(() => expect(result.current.data?.revision).toBe('1'))
  rerender({ at: '2' })

  expect([result.current.data?.revision, result.current.isPlaceholderData]).toEqual(['1', true])
  await waitFor(() => expect(result.current.data?.revision).toBe('2'))
  expect(read.mock.calls).toEqual([['b'], ['b']])
  const key = serverQueryKey(fixtureScope, 'attention', 'b', '2')
  expect(freshReads(cache).adoptedOrder(key)).toBeDefined()

  const off = renderHook(() => useBatchAttention(undefined, 'c', undefined), {
    wrapper: serverState(cache),
  })
  expect(off.result.current.fetchStatus).toBe('idle')
})
